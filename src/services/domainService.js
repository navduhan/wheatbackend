'use strict';

const { getWheatDb } = require('../db');
const { getDomainModel, getDomainSummaryModel } = require('../models');
const { LruCache } = require('../utils/lruCache');
const {
  escapeRegex,
  normalizeSpecies,
  toSpeciesPlural,
  expandGeneCandidates,
  parsePagination,
  parseDomainDbs,
  normalizeDomainRow,
} = require('../utils/normalize');

const FIVE_MINUTES_MS = 5 * 60 * 1000;

const domainSummaryCache = new LruCache({ maxSize: 300, ttlMs: FIVE_MINUTES_MS });

const DOMAIN_SEARCH_FIELDS = Object.freeze([
  'Host_Protein',
  'Pathogen_Protein',
  'ProteinA',
  'ProteinB',
  'DomainA_name',
  'DomainA_interpro',
  'DomainB_name',
  'DomainB_interpro',
  'DomianA_name',
  'DomianA_interpro',
  'DomianB_name',
  'DomianB_interpro',
  'intdb',
]);

const DOMAIN_CSV_COLUMNS = Object.freeze([
  { header: 'Host_Protein', key: 'Host_Protein' },
  { header: 'Pathogen_Protein', key: 'Pathogen_Protein' },
  { header: 'ProteinA', key: 'ProteinA' },
  { header: 'ProteinB', key: 'ProteinB' },
  { header: 'intdb', key: 'intdb' },
  { header: 'DomainA_name', key: (r) => r.DomainA_name ?? r.DomianA_name ?? '' },
  { header: 'DomainA_interpro', key: (r) => r.DomainA_interpro ?? r.DomianA_interpro ?? '' },
  { header: 'DomainB_name', key: (r) => r.DomainB_name ?? r.DomianB_name ?? '' },
  { header: 'DomainB_interpro', key: (r) => r.DomainB_interpro ?? r.DomianB_interpro ?? '' },
  { header: 'Score', key: (r) => r.Score ?? r.score ?? '' },
]);

function buildDomainFilter({ geneCandidates, idt, q }) {
  const clauses = [];

  if (geneCandidates && geneCandidates.length > 0) {
    const side = String(idt || 'host').toLowerCase().trim();
    if (side === 'pathogen') {
      clauses.push({ Pathogen_Protein: { $in: geneCandidates } });
    } else if (side === 'both') {
      clauses.push({
        $or: [
          { Host_Protein: { $in: geneCandidates } },
          { Pathogen_Protein: { $in: geneCandidates } },
        ],
      });
    } else {
      clauses.push({ Host_Protein: { $in: geneCandidates } });
    }
  }

  if (q) {
    const escaped = escapeRegex(q);
    clauses.push({
      $or: DOMAIN_SEARCH_FIELDS.map((field) => ({
        [field]: { $regex: escaped, $options: 'i' },
      })),
    });
  }

  if (clauses.length === 0) return {};
  if (clauses.length === 1) return clauses[0];
  return { $and: clauses };
}

/**
 * Plan slice offsets `(localSkip, localLimit)` across ordered collections using `perDbTotals`.
 * Pure O(D) math that avoids querying skipped or trailing collections.
 */
function planCollectionSlices(sortedDbs, perDbTotals, skip, limit) {
  const slices = [];
  let remainingSkip = Math.max(0, Number(skip) || 0);
  let remainingLimit = Math.max(0, Number(limit) || 0);

  for (const dbName of sortedDbs) {
    if (remainingLimit <= 0) break;
    const dbTotal = Math.max(0, Number(perDbTotals?.[dbName]) || 0);
    if (dbTotal === 0) continue;

    if (remainingSkip >= dbTotal) {
      remainingSkip -= dbTotal;
      continue;
    }

    const take = Math.min(remainingLimit, dbTotal - remainingSkip);
    slices.push({
      dbName,
      localSkip: remainingSkip,
      localLimit: take,
    });
    remainingSkip = 0;
    remainingLimit -= take;
  }

  return slices;
}

async function estimateFastCount(model) {
  if (typeof model.estimatedDocumentCount === 'function') {
    return model.estimatedDocumentCount();
  }
  return model.countDocuments({});
}

/**
 * Resolve unfiltered summary `{ total, hostcount, pathogencount, perDbTotals }`
 * from `wheatbackend.domain_summaries` (`_id = "${speciesPlural}|${sortedDbs.join(',')}"`)
 * with 5-minute LRU cache and live fallback.
 */
async function getUnfilteredDomainSummary(speciesPlural, sortedDbs, wheatDb) {
  const summaryId = `${speciesPlural}|${sortedDbs.join(',')}`;
  const cacheKey = `unfiltered:${summaryId}`;

  return domainSummaryCache.getOrCompute(cacheKey, async () => {
    const SummaryModel = getDomainSummaryModel(wheatDb);
    const precomputed = await SummaryModel.findOne({ _id: summaryId }).lean();

    if (
      precomputed &&
      typeof precomputed.total === 'number' &&
      precomputed.perDbTotals &&
      typeof precomputed.perDbTotals === 'object'
    ) {
      return {
        total: precomputed.total,
        hostcount: precomputed.hostcount || 0,
        pathogencount: precomputed.pathogencount || 0,
        perDbTotals: precomputed.perDbTotals,
      };
    }

    // Live fallback when domain_summaries has not been built yet
    const perDbTotals = {};
    let total = 0;
    await Promise.all(
      sortedDbs.map(async (dbName) => {
        const model = getDomainModel(dbName, speciesPlural, wheatDb);
        const count = model ? await estimateFastCount(model) : 0;
        perDbTotals[dbName] = count;
        total += count;
      })
    );

    let hostcount = 0;
    let pathogencount = 0;

    if (total > 0 && total <= 500000) {
      const hostSet = new Set();
      const pathSet = new Set();
      await Promise.all(
        sortedDbs.map(async (dbName) => {
          const model = getDomainModel(dbName, speciesPlural, wheatDb);
          if (!model || !perDbTotals[dbName]) return;
          const [hosts, pathogens] = await Promise.all([
            model.distinct('Host_Protein'),
            model.distinct('Pathogen_Protein'),
          ]);
          for (const h of hosts || []) if (h) hostSet.add(String(h));
          for (const p of pathogens || []) if (p) pathSet.add(String(p));
        })
      );
      hostcount = hostSet.size;
      pathogencount = pathSet.size;
    } else if (total > 500000) {
      // Check if single-DB domain_summaries exist to provide an instant bound without scanning 30M rows
      const singleIds = sortedDbs.map((db) => `${speciesPlural}|${db}`);
      const singleDocs = await SummaryModel.find({ _id: { $in: singleIds } }).lean();
      if (singleDocs && singleDocs.length > 0) {
        hostcount = Math.max(...singleDocs.map((d) => d.hostcount || 0));
        pathogencount = Math.max(...singleDocs.map((d) => d.pathogencount || 0));
      }
    }

    return { total, hostcount, pathogencount, perDbTotals };
  });
}

/**
 * Resolve filtered summary (`genes` or `q` present) across selected collections, cached in 5-min LRU.
 */
async function getFilteredDomainSummary(speciesPlural, sortedDbs, filter, cacheSig, wheatDb) {
  const cacheKey = `filtered:${speciesPlural}|${sortedDbs.join(',')}|${cacheSig}`;
  return domainSummaryCache.getOrCompute(cacheKey, async () => {
    const perDbTotals = {};
    const hostSet = new Set();
    const pathSet = new Set();
    let total = 0;

    await Promise.all(
      sortedDbs.map(async (dbName) => {
        const model = getDomainModel(dbName, speciesPlural, wheatDb);
        if (!model) {
          perDbTotals[dbName] = 0;
          return;
        }
        const [count, hosts, pathogens] = await Promise.all([
          model.countDocuments(filter),
          model.distinct('Host_Protein', filter),
          model.distinct('Pathogen_Protein', filter),
        ]);
        perDbTotals[dbName] = count;
        total += count;
        for (const h of hosts || []) if (h) hostSet.add(String(h));
        for (const p of pathogens || []) if (p) pathSet.add(String(p));
      })
    );

    return {
      total,
      hostcount: hostSet.size,
      pathogencount: pathSet.size,
      perDbTotals,
    };
  });
}

async function fetchDomainSliceRows(speciesPlural, slices, filter, wheatDb, perDbTotals = {}) {
  if (slices.length === 0) return [];
  const isUnfiltered = !filter || Object.keys(filter).length === 0;

  const chunks = await Promise.all(
    slices.map(async ({ dbName, localSkip, localLimit }) => {
      const model = getDomainModel(dbName, speciesPlural, wheatDb);
      if (!model) return [];
      const dbTotal = Number(perDbTotals?.[dbName]) || 0;

      let rows;
      const baseQuery = model.find(filter);
      if (
        isUnfiltered &&
        dbTotal > 0 &&
        localSkip > 10000 &&
        localSkip > dbTotal / 2 &&
        typeof baseQuery.sort === 'function'
      ) {
        const revSkip = Math.max(0, dbTotal - localSkip - localLimit);
        const revRows = await baseQuery.sort({ _id: -1 }).skip(revSkip).limit(localLimit).lean();
        rows = Array.isArray(revRows) ? [...revRows].reverse() : [];
      } else {
        rows = await baseQuery.skip(localSkip).limit(localLimit).lean();
      }
      return rows.map((row) => normalizeDomainRow({ intdb: dbName, ...row }));
    })
  );

  return chunks.flat();
}

/**
 * Query paginated domain interactions across 1..3 domain collections (`3did`, `iddi`, `domine`).
 */
async function queryDomainResults(params = {}, { wheatDb = getWheatDb(), maxPageSize = 5000 } = {}) {
  const rawSpecies = params.species === undefined || params.species === '' ? 'aestivum' : params.species;
  const canonicalSpecies = normalizeSpecies(rawSpecies);

  if (canonicalSpecies === 'tindica') {
    return { results: [], total: 0, hostcount: 0, pathogencount: 0 };
  }
  if (!canonicalSpecies) {
    const err = new Error('Invalid species parameter');
    err.statusCode = 400;
    throw err;
  }

  const speciesPlural = toSpeciesPlural(canonicalSpecies);
  const dbs = parseDomainDbs(params.intdb ?? params.domdb, ['3did']);
  if (dbs.length === 0) {
    return { results: [], total: 0, hostcount: 0, pathogencount: 0 };
  }
  const sortedDbs = [...dbs].sort();

  const { limit, skip } = parsePagination(params, { defaultSize: 25, maxSize: maxPageSize });
  const geneCandidates = expandGeneCandidates(params.genes);
  const idt = String(params.idt || params.ids || 'host').toLowerCase().trim();
  const q = String(params.q ?? params.keyword ?? '').trim();

  const isUnfiltered = geneCandidates.length === 0 && !q;
  const filter = isUnfiltered ? {} : buildDomainFilter({ geneCandidates, idt, q });

  const summary = isUnfiltered
    ? await getUnfilteredDomainSummary(speciesPlural, sortedDbs, wheatDb)
    : await getFilteredDomainSummary(
        speciesPlural,
        sortedDbs,
        filter,
        `${idt}|${geneCandidates.join(',')}|${q}`,
        wheatDb
      );

  if (summary.total === 0 || skip >= summary.total) {
    return {
      results: [],
      total: summary.total,
      hostcount: summary.hostcount,
      pathogencount: summary.pathogencount,
    };
  }

  const slices = planCollectionSlices(sortedDbs, summary.perDbTotals, skip, limit);
  const results = await fetchDomainSliceRows(
    speciesPlural,
    slices,
    filter,
    wheatDb,
    summary.perDbTotals
  );

  return {
    results,
    total: summary.total,
    hostcount: summary.hostcount,
    pathogencount: summary.pathogencount,
  };
}

/**
 * Domain network helper (`GET /api/network?category=domain&...`).
 */
async function queryDomainNetwork(params = {}, { wheatDb = getWheatDb() } = {}) {
  const rawLimit = Number.parseInt(String(params.limit ?? 2500), 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 25000) : 2500;

  const { results, total, hostcount, pathogencount } = await queryDomainResults(
    { ...params, page: 0, size: limit },
    { wheatDb, maxPageSize: 25000 }
  );

  return {
    results,
    total,
    returned: results.length,
    truncated: total > results.length,
    hostcount,
    pathogencount,
  };
}

/**
 * Async generator streaming up to `maxRows` normalized domain rows across selected DBs.
 */
async function* iterateDomainDownloadRows({
  speciesPlural,
  sortedDbs,
  filter,
  maxRows,
  wheatDb,
}) {
  let yielded = 0;
  for (const dbName of sortedDbs) {
    if (yielded >= maxRows) break;
    const model = getDomainModel(dbName, speciesPlural, wheatDb);
    if (!model) continue;

    const remaining = maxRows - yielded;
    const queryBuilder = model.find(filter).limit(remaining).lean();
    const iterable =
      typeof queryBuilder.cursor === 'function' ? queryBuilder.cursor() : await queryBuilder;

    for await (const rawRow of iterable) {
      yield normalizeDomainRow({ intdb: dbName, ...rawRow });
      yielded += 1;
      if (yielded >= maxRows) break;
    }
  }
}

/**
 * Prepare download source (for JSON or streaming CSV) across domain collections.
 * Unfiltered huge tables are safely capped at 100,000 rows to prevent OOM.
 */
async function prepareDomainDownload(params = {}, { wheatDb = getWheatDb(), maxRows = 100000 } = {}) {
  const rawSpecies = params.species === undefined || params.species === '' ? 'aestivum' : params.species;
  const canonicalSpecies = normalizeSpecies(rawSpecies);

  if (canonicalSpecies === 'tindica') {
    return {
      columns: DOMAIN_CSV_COLUMNS,
      filename: 'domain_tindicas.csv',
      source: [],
    };
  }
  if (!canonicalSpecies) {
    const err = new Error('Invalid species parameter');
    err.statusCode = 400;
    throw err;
  }

  const speciesPlural = toSpeciesPlural(canonicalSpecies);
  const dbs = parseDomainDbs(params.intdb ?? params.domdb, ['3did']);
  const sortedDbs = [...dbs].sort();

  const geneCandidates = expandGeneCandidates(params.genes);
  const idt = String(params.idt || params.ids || 'host').toLowerCase().trim();
  const q = String(params.q ?? params.keyword ?? '').trim();
  const filter = geneCandidates.length === 0 && !q ? {} : buildDomainFilter({ geneCandidates, idt, q });

  const requestedMax = Number.parseInt(String(params.limit ?? maxRows), 10);
  const effectiveMax =
    Number.isFinite(requestedMax) && requestedMax > 0 ? Math.min(requestedMax, maxRows) : maxRows;

  return {
    columns: DOMAIN_CSV_COLUMNS,
    filename: `domain_${sortedDbs.join('_') || 'none'}_${speciesPlural}.csv`,
    source: iterateDomainDownloadRows({
      speciesPlural,
      sortedDbs,
      filter,
      maxRows: effectiveMax,
      wheatDb,
    }),
  };
}

function clearDomainCaches() {
  domainSummaryCache.clear();
}

module.exports = {
  DOMAIN_CSV_COLUMNS,
  planCollectionSlices,
  queryDomainResults,
  queryDomainNetwork,
  prepareDomainDownload,
  clearDomainCaches,
};
