'use strict';

const { getWheatDb, getResultsDb } = require('../db');
const {
  getInterologBlastModel,
  getPpiReferenceModel,
  getDomainModel,
  getJobResultModel,
} = require('../models');
const {
  normalizeSpecies,
  speciesLabel,
  parseGeneList,
  expandGeneCandidates,
  parseInterologDbs,
  parseDomainDbs,
  normalizeDomainRow,
  chunkArray,
  runWithConcurrency,
  expandSseqCandidates,
} = require('../utils/normalize');

const INTDB_CONCURRENCY = 4;
const PPI_CHUNK_SIZE = 2500;
const PPI_CHUNK_CONCURRENCY = 6;
const BRIDGE_WHOLE_MAX_SSEQS = 1200;
const BRIDGE_ACCESSION_MAX_SSEQS = 5000;
const BRIDGE_MAX_PARTNER_SSEQS = 20000;
const INSERT_BATCH_SIZE = 5000;
const INDEX_THRESHOLD_ROWS = 500;
const MAX_DOMAIN_JOB_ROWS = Number(process.env.MAX_DOMAIN_JOB_ROWS) || 50000;
const MAX_DOMAIN_COMPARE_SCAN = Number(process.env.MAX_DOMAIN_COMPARE_SCAN) || 100000;

let lastResultTimestamp = 0;

function generateResultId() {
  const now = Date.now();
  lastResultTimestamp = now > lastResultTimestamp ? now : lastResultTimestamp + 1;
  return `kbunt${lastResultTimestamp}results`;
}

function parseNum(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * Determine whether gene filtering is active per spec:
 * ONLY filter by `genes` if `stype !== "proteome"` and `parseGeneList(genes).length > 0`,
 * OR if `stype` is omitted and `parseGeneList(genes).length > 0`.
 */
function resolveGeneFilter(body = {}) {
  const stype = body.stype == null ? '' : String(body.stype).toLowerCase().trim();
  if (stype === 'proteome') {
    return { hostCandidates: null, pathogenCandidates: null };
  }

  const parsedGenes = parseGeneList(body.genes);
  if (parsedGenes.length === 0) {
    return { hostCandidates: null, pathogenCandidates: null };
  }

  const candidates = expandGeneCandidates(body.genes);
  const side = String(body.ids || body.idt || 'host').toLowerCase().trim();
  if (side === 'pathogen') {
    return { hostCandidates: null, pathogenCandidates: candidates };
  }
  return { hostCandidates: candidates, pathogenCandidates: null };
}

/**
 * Build Map<String(sseqid), Set<String(qseqid)>> from lean BLAST projection rows.
 */
function buildBlastSseqMap(blastRows) {
  const map = new Map();
  for (const row of blastRows || []) {
    if (!row || row.sseqid == null || row.qseqid == null) continue;
    const sKey = String(row.sseqid).trim();
    const qVal = String(row.qseqid).trim();
    if (!sKey || !qVal) continue;
    let qSet = map.get(sKey);
    if (!qSet) {
      qSet = new Set();
      map.set(sKey, qSet);
    }
    qSet.add(qVal);
  }
  return map;
}

/**
 * Fast pure-Node.js Interolog join for one host wheat species against pathogen (`tindica`).
 * Uses decoupled forward & reverse B-tree index queries (NEVER `$or`) chunked by 2,500.
 */
async function runInterologForSpecies({
  hostSpecies,
  pathogenSpecies = 'tindica',
  intdbs,
  hi,
  hc,
  he,
  pi,
  pc,
  pe,
  hostCandidates,
  pathogenCandidates,
  wheatDb,
}) {
  if (!intdbs || intdbs.length === 0) return [];

  const hostBlastModel = getInterologBlastModel(hostSpecies, wheatDb);
  const pathBlastModel = getInterologBlastModel(pathogenSpecies, wheatDb);
  if (!hostBlastModel || !pathBlastModel) return [];

  const perDbResults = await runWithConcurrency(intdbs, INTDB_CONCURRENCY, async (dbName) => {
    const ppiModel = getPpiReferenceModel(dbName, wheatDb);
    if (!ppiModel) return [];

    const hostFilter = {
      intdb: dbName,
      pident: { $gte: hi },
      qcovs: { $gte: hc },
      evalue: { $lte: he },
    };
    if (hostCandidates && hostCandidates.length > 0) {
      hostFilter.qseqid = { $in: hostCandidates };
    }

    const pathFilter = {
      intdb: dbName,
      pident: { $gte: pi },
      qcovs: { $gte: pc },
      evalue: { $lte: pe },
    };
    if (pathogenCandidates && pathogenCandidates.length > 0) {
      pathFilter.qseqid = { $in: pathogenCandidates };
    }

    const projection = { _id: 0, qseqid: 1, sseqid: 1 };
    const ppiProjection = {
      _id: 0,
      ProteinA: 1,
      ProteinB: 1,
      Method: 1,
      Type: 1,
      Confidence: 1,
      PMID: 1,
    };

    const hasHostAcc = Boolean(hostCandidates && hostCandidates.length > 0);
    const hasPathAcc = Boolean(pathogenCandidates && pathogenCandidates.length > 0);
    // Query the smaller / accession-filtered BLAST side first (interolog_tindicas is 22x smaller when unfiltered)
    const firstSide = hasHostAcc && !hasPathAcc ? 'host' : 'pathogen';
    const firstBlastModel = firstSide === 'host' ? hostBlastModel : pathBlastModel;
    const secondBlastModel = firstSide === 'host' ? pathBlastModel : hostBlastModel;
    const firstFilter = firstSide === 'host' ? hostFilter : pathFilter;
    const secondFilter = firstSide === 'host' ? pathFilter : hostFilter;

    const firstBlastRows = await firstBlastModel.find(firstFilter, projection).lean();
    const firstMap = buildBlastSseqMap(firstBlastRows);
    if (firstMap.size === 0) {
      return [];
    }

    const bridgeThreshold =
      hasHostAcc || hasPathAcc ? BRIDGE_ACCESSION_MAX_SSEQS : BRIDGE_WHOLE_MAX_SSEQS;

    const dbRows = [];
    const seenKeys = new Set();

    const appendMatchedRow = (doc, hostMapRef, pathMapRef, hostRole) => {
      const protAStr = String(doc.ProteinA ?? '');
      const protBStr = String(doc.ProteinB ?? '');
      const hostGenes = hostRole === 'A' ? hostMapRef.get(protAStr) : hostMapRef.get(protBStr);
      const pathGenes = hostRole === 'A' ? pathMapRef.get(protBStr) : pathMapRef.get(protAStr);
      if (!hostGenes || !pathGenes) return;

      const method = doc.Method == null ? '' : String(doc.Method);
      const type = doc.Type == null ? '' : String(doc.Type);
      const confidence = doc.Confidence == null ? '' : String(doc.Confidence);
      const pmid = doc.PMID == null ? '' : String(doc.PMID);

      for (const hGene of hostGenes) {
        for (const pGene of pathGenes) {
          const dedupKey = `${hGene}\0${pGene}\0${protAStr}\0${protBStr}\0${dbName}\0${method}\0${type}\0${confidence}\0${pmid}`;
          if (seenKeys.has(dedupKey)) continue;
          seenKeys.add(dedupKey);
          dbRows.push({
            Host_Protein: hGene,
            Pathogen_Protein: pGene,
            ProteinA: doc.ProteinA,
            ProteinB: doc.ProteinB,
            intdb_x: dbName,
            Method: method,
            Type: type,
            Confidence: confidence,
            PMID: pmid,
          });
        }
      }
    };

    // Fast Two-Stage PPI-Bridged Join: avoids scanning 67M wheat BLAST rows when first side is selective
    if (firstMap.size <= bridgeThreshold) {
      const firstSseqAll = expandSseqCandidates(firstMap.keys());
      const firstChunks = chunkArray(firstSseqAll, PPI_CHUNK_SIZE);
      const bridgeTasks = [];
      for (const fChunk of firstChunks) {
        bridgeTasks.push({ hostRole: 'A', fChunk });
        bridgeTasks.push({ hostRole: 'B', fChunk });
      }

      const bridgedEdges = [];
      const partnerSseqSet = new Set();

      await runWithConcurrency(bridgeTasks, PPI_CHUNK_CONCURRENCY, async ({ hostRole, fChunk }) => {
        // Decoupled forward & reverse B-tree index queries (NEVER $or!)
        const ppiFilter =
          firstSide === 'host'
            ? hostRole === 'A'
              ? { ProteinA: { $in: fChunk } }
              : { ProteinB: { $in: fChunk } }
            : hostRole === 'A'
            ? { ProteinB: { $in: fChunk } }
            : { ProteinA: { $in: fChunk } };

        const ppiDocs = await ppiModel.find(ppiFilter, ppiProjection).lean();
        for (const doc of ppiDocs || []) {
          const firstVal =
            firstSide === 'host'
              ? hostRole === 'A'
                ? String(doc.ProteinA ?? '')
                : String(doc.ProteinB ?? '')
              : hostRole === 'A'
              ? String(doc.ProteinB ?? '')
              : String(doc.ProteinA ?? '');
          if (!firstMap.has(firstVal)) continue;

          const partnerVal =
            firstSide === 'host'
              ? hostRole === 'A'
                ? String(doc.ProteinB ?? '')
                : String(doc.ProteinA ?? '')
              : hostRole === 'A'
              ? String(doc.ProteinA ?? '')
              : String(doc.ProteinB ?? '');
          if (!partnerVal) continue;

          partnerSseqSet.add(partnerVal);
          bridgedEdges.push({ doc, hostRole });
        }
      });

      if (partnerSseqSet.size === 0) {
        return [];
      }

      let secondBlastRows;
      const partnerCandidates = expandSseqCandidates(partnerSseqSet);
      if (secondFilter.qseqid || partnerCandidates.length > BRIDGE_MAX_PARTNER_SSEQS) {
        secondBlastRows = await secondBlastModel.find(secondFilter, projection).lean();
      } else {
        const partnerChunks = chunkArray(partnerCandidates, PPI_CHUNK_SIZE);
        const blastChunks = await runWithConcurrency(
          partnerChunks,
          PPI_CHUNK_CONCURRENCY,
          async (pChunk) =>
            secondBlastModel.find({ ...secondFilter, sseqid: { $in: pChunk } }, projection).lean()
        );
        secondBlastRows = blastChunks.flat();
      }

      const secondMap = buildBlastSseqMap(secondBlastRows);
      if (secondMap.size === 0) {
        return [];
      }

      const hostMap = firstSide === 'host' ? firstMap : secondMap;
      const pathMap = firstSide === 'host' ? secondMap : firstMap;
      for (const { doc, hostRole } of bridgedEdges) {
        appendMatchedRow(doc, hostMap, pathMap, hostRole);
      }

      return dbRows;
    }

    // Fallback for ultra-relaxed whole-proteome scans (>1,200 unique pathogen sseqids)
    const secondBlastRows = await secondBlastModel.find(secondFilter, projection).lean();
    const secondMap = buildBlastSseqMap(secondBlastRows);
    if (secondMap.size === 0) {
      return [];
    }

    const hostMap = firstSide === 'host' ? firstMap : secondMap;
    const pathMap = firstSide === 'host' ? secondMap : firstMap;
    const hostSseqAll = expandSseqCandidates(hostMap.keys());
    const pathSseqAll = expandSseqCandidates(pathMap.keys());

    // Chunk the larger sseqid side into chunks of 2,500 (and cap smaller side at 5,000 if huge)
    const chunkPairs = [];
    if (hostSseqAll.length >= pathSseqAll.length) {
      const hostChunks = chunkArray(hostSseqAll, PPI_CHUNK_SIZE);
      const pathChunks =
        pathSseqAll.length > PPI_CHUNK_SIZE * 2
          ? chunkArray(pathSseqAll, PPI_CHUNK_SIZE * 2)
          : [pathSseqAll];
      for (const hChunk of hostChunks) {
        for (const pChunk of pathChunks) {
          chunkPairs.push({ hChunk, pChunk });
        }
      }
    } else {
      const pathChunks = chunkArray(pathSseqAll, PPI_CHUNK_SIZE);
      const hostChunks =
        hostSseqAll.length > PPI_CHUNK_SIZE * 2
          ? chunkArray(hostSseqAll, PPI_CHUNK_SIZE * 2)
          : [hostSseqAll];
      for (const pChunk of pathChunks) {
        for (const hChunk of hostChunks) {
          chunkPairs.push({ hChunk, pChunk });
        }
      }
    }

    // Build decoupled forward and reverse query tasks (NEVER $or!)
    const queryTasks = [];
    for (const { hChunk, pChunk } of chunkPairs) {
      queryTasks.push({ hostRole: 'A', hChunk, pChunk });
      queryTasks.push({ hostRole: 'B', hChunk, pChunk });
    }

    await runWithConcurrency(queryTasks, PPI_CHUNK_CONCURRENCY, async (task) => {
      const ppiFilter =
        task.hostRole === 'A'
          ? { ProteinA: { $in: task.hChunk }, ProteinB: { $in: task.pChunk } }
          : { ProteinB: { $in: task.hChunk }, ProteinA: { $in: task.pChunk } };

      const ppiDocs = await ppiModel.find(ppiFilter, ppiProjection).lean();
      for (const doc of ppiDocs || []) {
        appendMatchedRow(doc, hostMap, pathMap, task.hostRole);
      }
    });

    return dbRows;
  });

  return perDbResults.flat();
}

/**
 * Fast Consensus (`Interolog ∩ Domain`) for one host wheat species:
 * Runs Interolog first, then queries selected `domain_<domdb>_<host>` collections ONLY
 * for `{ Host_Protein: { $in: uniqueHosts }, Pathogen_Protein: { $in: uniquePathogens } }`.
 */
async function runConsensusForSpecies({
  hostSpecies,
  pathogenSpecies = 'tindica',
  intdbs,
  domdbs,
  hi,
  hc,
  he,
  pi,
  pc,
  pe,
  hostCandidates,
  pathogenCandidates,
  wheatDb,
}) {
  if (!domdbs || domdbs.length === 0) return [];

  const interologRows = await runInterologForSpecies({
    hostSpecies,
    pathogenSpecies,
    intdbs,
    hi,
    hc,
    he,
    pi,
    pc,
    pe,
    hostCandidates,
    pathogenCandidates,
    wheatDb,
  });

  if (interologRows.length === 0) {
    return [];
  }

  const hostSet = new Set();
  const pathSet = new Set();
  const activePairSet = new Set();

  for (const row of interologRows) {
    hostSet.add(row.Host_Protein);
    pathSet.add(row.Pathogen_Protein);
    activePairSet.add(`${row.Host_Protein}|${row.Pathogen_Protein}`);
  }

  const uniqueHosts = Array.from(hostSet);
  const uniquePathogens = Array.from(pathSet);
  const hostChunks = chunkArray(uniqueHosts, PPI_CHUNK_SIZE);
  const pathChunks =
    uniquePathogens.length > PPI_CHUNK_SIZE * 2
      ? chunkArray(uniquePathogens, PPI_CHUNK_SIZE * 2)
      : [uniquePathogens];

  // Map `${Host_Protein}|${Pathogen_Protein}` -> Array<normalizedDomainRow>
  const domainPairMap = new Map();
  const domainDedup = new Set();

  await Promise.all(
    domdbs.map(async (domName) => {
      const domModel = getDomainModel(domName, hostSpecies, wheatDb);
      if (!domModel) return;

      const sliceTasks = [];
      for (const hChunk of hostChunks) {
        for (const pChunk of pathChunks) {
          sliceTasks.push({ hChunk, pChunk });
        }
      }

      await runWithConcurrency(sliceTasks, PPI_CHUNK_CONCURRENCY, async ({ hChunk, pChunk }) => {
        const docs = await domModel
          .find(
            {
              Host_Protein: { $in: hChunk },
              Pathogen_Protein: { $in: pChunk },
            },
            { _id: 0 }
          )
          .lean();

        for (const rawDoc of docs || []) {
          const pairKey = `${rawDoc.Host_Protein}|${rawDoc.Pathogen_Protein}`;
          if (!activePairSet.has(pairKey)) continue;

          const norm = normalizeDomainRow({ intdb: domName, ...rawDoc });
          const domSig = `${pairKey}\0${norm.intdb}\0${norm.DomainA_interpro}\0${norm.DomainB_interpro}\0${norm.DomainA_name}\0${norm.DomainB_name}\0${norm.Score ?? ''}`;
          if (domainDedup.has(domSig)) continue;
          domainDedup.add(domSig);

          let list = domainPairMap.get(pairKey);
          if (!list) {
            list = [];
            domainPairMap.set(pairKey, list);
          }
          list.push(norm);
        }
      });
    })
  );

  if (domainPairMap.size === 0) {
    return [];
  }

  const consensusRows = [];
  const consensusDedup = new Set();

  for (const intRow of interologRows) {
    const pairKey = `${intRow.Host_Protein}|${intRow.Pathogen_Protein}`;
    const domMatches = domainPairMap.get(pairKey);
    if (!domMatches) continue;

    for (const domRow of domMatches) {
      const sig = `${pairKey}\0${intRow.ProteinA}\0${intRow.ProteinB}\0${intRow.intdb_x}\0${intRow.Method}\0${intRow.Type}\0${domRow.intdb}\0${domRow.DomainA_interpro}\0${domRow.DomainB_interpro}`;
      if (consensusDedup.has(sig)) continue;
      consensusDedup.add(sig);

      consensusRows.push(
        normalizeDomainRow({
          Host_Protein: intRow.Host_Protein,
          Pathogen_Protein: intRow.Pathogen_Protein,
          ProteinA: intRow.ProteinA,
          ProteinB: intRow.ProteinB,
          intdb_x: intRow.intdb_x,
          Method: intRow.Method,
          Type: intRow.Type,
          Confidence: intRow.Confidence,
          PMID: intRow.PMID,
          intdb: domRow.intdb,
          DomainA_name: domRow.DomainA_name,
          DomainA_interpro: domRow.DomainA_interpro,
          DomainB_name: domRow.DomainB_name,
          DomainB_interpro: domRow.DomainB_interpro,
          Score: domRow.Score,
        })
      );
    }
  }

  return consensusRows;
}

/**
 * Collect distinct orthologous domain keys `${Pathogen_Protein}|${DomainA_interpro}|${DomainB_interpro}|${domName}`
 * via streaming MongoDB `$group` (`allowDiskUse: true`) so 30M-row IDDI collections never OOM Node.js.
 */
async function collectDomainKeySetStreaming(domModel, domName) {
  const keys = new Set();
  if (domModel.collection && typeof domModel.collection.aggregate === 'function') {
    const cursor = domModel.collection.aggregate(
      [
        {
          $project: {
            p: '$Pathogen_Protein',
            da: { $ifNull: ['$DomainA_interpro', '$DomianA_interpro'] },
            db: { $ifNull: ['$DomainB_interpro', '$DomianB_interpro'] },
          },
        },
        {
          $group: {
            _id: { p: '$p', da: '$da', db: '$db' },
          },
        },
      ],
      { allowDiskUse: true, maxTimeMS: 25000 }
    );
    for await (const doc of cursor) {
      if (doc && doc._id && doc._id.p) {
        keys.add(`${doc._id.p}|${doc._id.da || ''}|${doc._id.db || ''}|${domName}`);
      }
    }
    return keys;
  }

  const docs = await domModel.find({}, { _id: 0 }).limit(MAX_DOMAIN_COMPARE_SCAN).lean();
  for (const raw of docs || []) {
    keys.add(computeOrthologousKey({ intdb: domName, ...raw }, 'domain'));
  }
  return keys;
}

/**
 * Stream matching domain rows up to `maxRows` whose orthologous key passes `predicate(key)`.
 */
async function collectMatchingDomainRowsStreaming(domModel, domName, speciesTag, predicate, maxRows) {
  const matched = [];
  if (maxRows <= 0) return matched;

  const queryBuilder = domModel.find({}, { _id: 0 }).lean();
  const iterable =
    typeof queryBuilder.cursor === 'function'
      ? queryBuilder.cursor()
      : await queryBuilder.limit(MAX_DOMAIN_COMPARE_SCAN);

  for await (const raw of iterable) {
    const norm = normalizeDomainRow({ intdb: domName, ...raw, Host_Species: speciesTag });
    const key = computeOrthologousKey(norm, 'domain');
    if (predicate(key)) {
      matched.push(norm);
      if (matched.length >= maxRows) break;
    }
  }
  return matched;
}

/**
 * Memory-safe 2-host whole-proteome Domain comparison (`cinteractome` + `category === "domain"`).
 * Uses `$group` key-set aggregation when a collection exceeds `largeThreshold` rows.
 */
async function runTwoHostDomainComparison({
  domdbs,
  ostype,
  hostCandidates,
  pathogenCandidates,
  wheatDb,
  largeThreshold = MAX_DOMAIN_COMPARE_SCAN,
  maxOutputRows = MAX_DOMAIN_JOB_ROWS,
}) {
  if (!domdbs || domdbs.length === 0) return [];
  const mode = String(ostype || 'common').toLowerCase().trim() === 'unique' ? 'unique' : 'common';

  // When filtered by accessions, result sets are small and indexed
  if (hostCandidates || pathogenCandidates) {
    const [aestivumRows, turgidumRows] = await Promise.all([
      runDomainForSpecies({
        hostSpecies: 'aestivum',
        domdbs,
        hostCandidates,
        pathogenCandidates,
        maxRows: maxOutputRows,
        wheatDb,
      }),
      runDomainForSpecies({
        hostSpecies: 'turgidum',
        domdbs,
        hostCandidates,
        pathogenCandidates,
        maxRows: maxOutputRows,
        wheatDb,
      }),
    ]);
    return compareTwoHostRows(aestivumRows, turgidumRows, 'domain', mode).slice(0, maxOutputRows);
  }

  const perSpeciesCap = Math.max(1, Math.ceil(maxOutputRows / 2));
  let aestivumCollected = [];
  let turgidumCollected = [];

  for (const domName of domdbs) {
    const remA = perSpeciesCap - aestivumCollected.length;
    const remT = perSpeciesCap - turgidumCollected.length;
    if (remA <= 0 && remT <= 0) break;

    const aestModel = getDomainModel(domName, 'aestivum', wheatDb);
    const turgModel = getDomainModel(domName, 'turgidum', wheatDb);
    if (!aestModel || !turgModel) continue;

    const [countA, countT] = await Promise.all([
      typeof aestModel.estimatedDocumentCount === 'function'
        ? aestModel.estimatedDocumentCount()
        : aestModel.countDocuments({}),
      typeof turgModel.estimatedDocumentCount === 'function'
        ? turgModel.estimatedDocumentCount()
        : turgModel.countDocuments({}),
    ]);

    if (countA <= largeThreshold && countT <= largeThreshold) {
      const [rowsA, rowsT] = await Promise.all([
        runDomainForSpecies({ hostSpecies: 'aestivum', domdbs: [domName], maxRows: largeThreshold, wheatDb }),
        runDomainForSpecies({ hostSpecies: 'turgidum', domdbs: [domName], maxRows: largeThreshold, wheatDb }),
      ]);
      const compared = compareTwoHostRows(rowsA, rowsT, 'domain', mode);
      for (const r of compared) {
        if (r.Host_Species === speciesLabel('aestivum') && aestivumCollected.length < perSpeciesCap) {
          aestivumCollected.push(r);
        } else if (r.Host_Species === speciesLabel('turgidum') && turgidumCollected.length < perSpeciesCap) {
          turgidumCollected.push(r);
        }
      }
      continue;
    }

    // Large collection (e.g., 30M IDDI rows): stream distinct keys via MongoDB $group first
    try {
      const [keysA, keysT] = await Promise.all([
        collectDomainKeySetStreaming(aestModel, domName),
        collectDomainKeySetStreaming(turgModel, domName),
      ]);

      const predA = mode === 'common' ? (k) => keysT.has(k) : (k) => !keysT.has(k);
      const predT = mode === 'common' ? (k) => keysA.has(k) : (k) => !keysA.has(k);

      const [matchedA, matchedT] = await Promise.all([
        collectMatchingDomainRowsStreaming(aestModel, domName, speciesLabel('aestivum'), predA, remA),
        collectMatchingDomainRowsStreaming(turgModel, domName, speciesLabel('turgidum'), predT, remT),
      ]);

      aestivumCollected.push(...matchedA);
      turgidumCollected.push(...matchedT);
    } catch {
      // Fallback to bounded scan if aggregation times out
      const [rowsA, rowsT] = await Promise.all([
        runDomainForSpecies({ hostSpecies: 'aestivum', domdbs: [domName], maxRows: largeThreshold, wheatDb }),
        runDomainForSpecies({ hostSpecies: 'turgidum', domdbs: [domName], maxRows: largeThreshold, wheatDb }),
      ]);
      const compared = compareTwoHostRows(rowsA, rowsT, 'domain', mode);
      aestivumCollected.push(
        ...compared.filter((r) => r.Host_Species === speciesLabel('aestivum')).slice(0, remA)
      );
      turgidumCollected.push(
        ...compared.filter((r) => r.Host_Species === speciesLabel('turgidum')).slice(0, remT)
      );
    }
  }

  return [...aestivumCollected, ...turgidumCollected].slice(0, maxOutputRows);
}

/**
 * Bounded Domain query for `POST /api/ppi` (`category === "domain"`),
 * capped safely so 30M-row IDDI collections never cause OOM.
 */
async function runDomainForSpecies({
  hostSpecies,
  domdbs,
  hostCandidates,
  pathogenCandidates,
  maxRows = MAX_DOMAIN_JOB_ROWS,
  wheatDb,
}) {
  if (!domdbs || domdbs.length === 0) return [];

  const filter = {};
  if (hostCandidates && hostCandidates.length > 0) {
    filter.Host_Protein = { $in: hostCandidates };
  } else if (pathogenCandidates && pathogenCandidates.length > 0) {
    filter.Pathogen_Protein = { $in: pathogenCandidates };
  }

  const perDbCap = Math.max(1, Math.ceil(maxRows / domdbs.length));
  const chunks = await Promise.all(
    domdbs.map(async (domName) => {
      const domModel = getDomainModel(domName, hostSpecies, wheatDb);
      if (!domModel) return [];
      const docs = await domModel.find(filter, { _id: 0 }).limit(perDbCap).lean();
      return (docs || []).map((doc) => normalizeDomainRow({ intdb: domName, ...doc }));
    })
  );

  return chunks.flat().slice(0, maxRows);
}

/**
 * Orthologous interaction key for comparing T. aestivum vs T. turgidum against T. indica.
 */
function computeOrthologousKey(row, category) {
  if (category === 'domain') {
    const domA = row.DomainA_interpro ?? row.DomianA_interpro ?? '';
    const domB = row.DomainB_interpro ?? row.DomianB_interpro ?? '';
    const src = String(row.intdb || '').toLowerCase();
    return `${row.Pathogen_Protein}|${domA}|${domB}|${src}`;
  }
  const src = String(row.intdb_x || row.intdb || '').toLowerCase();
  return `${row.Pathogen_Protein}|${row.ProteinA}|${row.ProteinB}|${src}`;
}

/**
 * Filter rows from both wheat species by `ostype` ("common" vs "unique").
 */
function compareTwoHostRows(aestivumRows, turgidumRows, category, ostype) {
  const mode = String(ostype || 'common').toLowerCase().trim() === 'unique' ? 'unique' : 'common';

  const taggedAestivum = aestivumRows.map((row) => ({
    ...row,
    Host_Species: speciesLabel('aestivum'),
  }));
  const taggedTurgidum = turgidumRows.map((row) => ({
    ...row,
    Host_Species: speciesLabel('turgidum'),
  }));

  const aestivumKeys = new Set(taggedAestivum.map((r) => computeOrthologousKey(r, category)));
  const turgidumKeys = new Set(taggedTurgidum.map((r) => computeOrthologousKey(r, category)));

  if (mode === 'common') {
    return [
      ...taggedAestivum.filter((r) => turgidumKeys.has(computeOrthologousKey(r, category))),
      ...taggedTurgidum.filter((r) => aestivumKeys.has(computeOrthologousKey(r, category))),
    ];
  }

  return [
    ...taggedAestivum.filter((r) => !turgidumKeys.has(computeOrthologousKey(r, category))),
    ...taggedTurgidum.filter((r) => !aestivumKeys.has(computeOrthologousKey(r, category))),
  ];
}

async function executeCategoryForSpecies(category, hostSpecies, opts) {
  if (category === 'interolog') {
    return runInterologForSpecies({ hostSpecies, ...opts });
  }
  if (category === 'consensus') {
    return runConsensusForSpecies({ hostSpecies, ...opts });
  }
  if (category === 'domain') {
    return runDomainForSpecies({
      hostSpecies,
      domdbs: opts.domdbs,
      hostCandidates: opts.hostCandidates,
      pathogenCandidates: opts.pathogenCandidates,
      maxRows: opts.maxDomainRows,
      wheatDb: opts.wheatDb,
    });
  }
  const err = new Error(`Unsupported PPI category: "${category}"`);
  err.statusCode = 400;
  throw err;
}

/**
 * Persist job rows into `kbunt_results.kbunt<timestamp>results` in 5,000-row batches.
 * Inserts `{ result: "no results" }` sentinel when 0 rows match.
 */
async function persistJobResults(rows, resultsDb = getResultsDb()) {
  const resultId = generateResultId();
  const ResultModel = getJobResultModel(resultId, resultsDb);

  if (!rows || rows.length === 0) {
    await ResultModel.insertMany([{ result: 'no results' }], { ordered: false });
    return resultId;
  }

  const batches = chunkArray(rows, INSERT_BATCH_SIZE);
  for (const batch of batches) {
    await ResultModel.insertMany(batch, { ordered: false });
  }

  if (rows.length >= INDEX_THRESHOLD_ROWS && ResultModel.collection && typeof ResultModel.collection.createIndex === 'function') {
    try {
      await Promise.all([
        ResultModel.collection.createIndex({ Host_Protein: 1 }, { background: true }),
        ResultModel.collection.createIndex({ Pathogen_Protein: 1 }, { background: true }),
      ]);
    } catch {
      // Non-fatal if background index creation fails on read-only/mocked drivers
    }
  }

  return resultId;
}

/**
 * Main `POST /api/ppi` orchestrator.
 * Returns `{ resultId, rowsCount }`.
 */
async function runPpiJob(body = {}, { wheatDb = getWheatDb(), resultsDb = getResultsDb() } = {}) {
  const category = String(body.category || body.method || 'interolog').toLowerCase().trim();
  if (!['interolog', 'consensus', 'domain'].includes(category)) {
    const err = new Error(`Invalid category "${category}". Expected interolog, consensus, or domain.`);
    err.statusCode = 400;
    throw err;
  }

  const interactomeType = String(body.interactomeType || 'interactome').toLowerCase().trim();
  const ostype = String(body.ostype || 'common').toLowerCase().trim();

  const hi = parseNum(body.hi ?? body.identity, 80);
  const hc = parseNum(body.hc ?? body.coverage, 80);
  const he = parseNum(body.he ?? body.evalue, 1e-5);
  const pi = parseNum(body.pi ?? body.pidentity, hi);
  const pc = parseNum(body.pc ?? body.pcoverage, hc);
  const pe = parseNum(body.pe ?? body.pevalue, he);

  const intdbs = parseInterologDbs(body.intdb, ['hpidb']);
  const domdbs = parseDomainDbs(body.domdb, ['3did', 'iddi']);
  const { hostCandidates, pathogenCandidates } = resolveGeneFilter(body);

  const rawPathogen = body.pspecies ? normalizeSpecies(body.pspecies) : 'tindica';
  const pathogenSpecies = rawPathogen || 'tindica';

  const sharedOpts = {
    pathogenSpecies,
    intdbs,
    domdbs,
    hi,
    hc,
    he,
    pi,
    pc,
    pe,
    hostCandidates,
    pathogenCandidates,
    wheatDb,
  };

  let finalRows = [];

  if (interactomeType === 'cinteractome') {
    if (category === 'domain') {
      finalRows = await runTwoHostDomainComparison({
        domdbs,
        ostype,
        hostCandidates,
        pathogenCandidates,
        wheatDb,
      });
    } else {
      const [aestivumRows, turgidumRows] = await Promise.all([
        executeCategoryForSpecies(category, 'aestivum', sharedOpts),
        executeCategoryForSpecies(category, 'turgidum', sharedOpts),
      ]);

      finalRows = compareTwoHostRows(aestivumRows, turgidumRows, category, ostype);
    }
  } else {
    const rawHost = body.hspecies ?? body.species ?? 'aestivum';
    const hostSpecies = normalizeSpecies(rawHost);
    if (hostSpecies !== 'aestivum' && hostSpecies !== 'turgidum') {
      const err = new Error('Invalid host species parameter');
      err.statusCode = 400;
      throw err;
    }

    finalRows = await executeCategoryForSpecies(category, hostSpecies, {
      ...sharedOpts,
      maxDomainRows: MAX_DOMAIN_JOB_ROWS,
    });
  }

  const resultId = await persistJobResults(finalRows, resultsDb);
  return { resultId, count: finalRows.length };
}

module.exports = {
  runInterologForSpecies,
  runConsensusForSpecies,
  runDomainForSpecies,
  runTwoHostDomainComparison,
  computeOrthologousKey,
  compareTwoHostRows,
  persistJobResults,
  resolveGeneFilter,
  runPpiJob,
};
