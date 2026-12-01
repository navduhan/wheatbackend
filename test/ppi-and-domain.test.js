'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { InMemoryDb } = require('./helpers/inMemoryDb');
const {
  runInterologForSpecies,
  runConsensusForSpecies,
  runTwoHostDomainComparison,
  runPpiJob,
} = require('../src/services/ppiService');
const {
  planCollectionSlices,
  queryDomainResults,
  clearDomainCaches,
} = require('../src/services/domainService');
const { queryJobResults, clearResultCaches } = require('../src/services/resultService');
const { buildDomainSummaries } = require('../scripts/build-domain-summaries');
const { ensureIndexes } = require('../scripts/create-mongo-indexes');

function createSeededWheatDb() {
  return new InMemoryDb({
    interolog_aestivums: [
      { qseqid: 'TraesCS6A02G059000', sseqid: 'P84040', pident: 92, qcovs: 95, evalue: 1e-40, intdb: 'hpidb' },
      { qseqid: 'TraesCS3A02G154800', sseqid: 'Q9XYZ1', pident: 88, qcovs: 90, evalue: 1e-30, intdb: 'hpidb' },
      { qseqid: 'TraesCS1B02G001100', sseqid: 7322, pident: 85, qcovs: 85, evalue: 1e-25, intdb: 'mint' },
    ],
    interolog_turgidums: [
      // Shares P84040 ortholog with aestivum, plus unique Q7TURG1
      { qseqid: 'TRITD6Av1G010200', sseqid: 'P84040', pident: 91, qcovs: 94, evalue: 1e-38, intdb: 'hpidb' },
      { qseqid: 'TRITD2Bv1G099900', sseqid: 'Q7TURG1', pident: 89, qcovs: 92, evalue: 1e-35, intdb: 'hpidb' },
    ],
    interolog_tindicas: [
      { qseqid: 'OAJ01838', sseqid: 'P60010', pident: 90, qcovs: 93, evalue: 1e-45, intdb: 'hpidb' },
      { qseqid: 'OAJ06429', sseqid: 'P99999', pident: 86, qcovs: 88, evalue: 1e-28, intdb: 'hpidb' },
      { qseqid: 'OAJ02622', sseqid: '850620', pident: 84, qcovs: 86, evalue: 1e-24, intdb: 'mint' },
    ],
    hpidbs: [
      // Forward match: Host=ProteinA (P84040), Pathogen=ProteinB (P60010)
      {
        ProteinA: 'P84040',
        ProteinB: 'P60010',
        Method: 'cross-linking study',
        Type: 'physical association',
        Confidence: 0.4,
        PMID: 24034245,
      },
      // Reverse match: Pathogen=ProteinA (P99999), Host=ProteinB (Q9XYZ1)
      {
        ProteinA: 'P99999',
        ProteinB: 'Q9XYZ1',
        Method: 'two hybrid',
        Type: 'direct interaction',
        Confidence: 0.75,
        PMID: 27107014,
      },
      // Turgidum-only forward match: Host=Q7TURG1, Pathogen=P60010
      {
        ProteinA: 'Q7TURG1',
        ProteinB: 'P60010',
        Method: 'pull down',
        Type: 'direct interaction',
        Confidence: 0.62,
        PMID: 28000001,
      },
    ],
    mints: [
      // Numeric Entrez ID stored as number on ProteinA and string/number on ProteinB
      {
        ProteinA: 7322,
        ProteinB: 850620,
        Method: 'pull down',
        Type: 'direct interaction',
        Confidence: '-',
        PMID: 23936628,
      },
    ],
    domain_3did_aestivums: [
      {
        Host_Protein: 'TraesCS6A02G059000',
        Pathogen_Protein: 'OAJ01838',
        ProteinA: 'PF00069',
        ProteinB: 'PF00400',
        DomianA_name: 'Pkinase',
        DomianA_interpro: 'IPR000719',
        DomianB_name: 'WD40',
        DomianB_interpro: 'IPR001680',
        score: 6.4,
      },
      {
        Host_Protein: 'TraesCS1A02G999900',
        Pathogen_Protein: 'OAJ09999',
        ProteinA: 'PF00100',
        ProteinB: 'PF00200',
        DomainA_name: 'LRR',
        DomainA_interpro: 'IPR001611',
        DomainB_name: 'Effector_dom',
        DomainB_interpro: 'IPR099999',
        Score: 4.1,
      },
    ],
    domain_iddi_aestivums: [
      {
        Host_Protein: 'TraesCS2A02G000200',
        Pathogen_Protein: 'OAJ01838',
        ProteinA: 'PF00010',
        ProteinB: 'PF00020',
        DomainA_name: 'HLH',
        DomainA_interpro: 'IPR011598',
        DomainB_name: 'bZIP',
        DomainB_interpro: 'IPR004827',
        Score: 8.2,
      },
      {
        Host_Protein: 'TraesCS2A02G000300',
        Pathogen_Protein: 'OAJ02622',
        ProteinA: 'PF00011',
        ProteinB: 'PF00021',
        DomainA_name: 'NAC',
        DomainA_interpro: 'IPR003441',
        DomainB_name: 'WRKY',
        DomainB_interpro: 'IPR003657',
        Score: 7.5,
      },
    ],
    domain_domine_aestivums: [
      {
        Host_Protein: 'TraesCS6A02G059000',
        Pathogen_Protein: 'OAJ02622',
        ProteinA: 'PF00500',
        ProteinB: 'PF00600',
        DomainA_name: 'NB-ARC',
        DomainA_interpro: 'IPR002182',
        DomainB_name: 'Chitin_bind',
        DomainB_interpro: 'IPR001002',
        Score: 0.99,
      },
    ],
    domain_3did_turgidums: [
      {
        Host_Protein: 'TRITD6Av1G010200',
        Pathogen_Protein: 'OAJ01838',
        ProteinA: 'PF00069',
        ProteinB: 'PF00400',
        DomainA_name: 'Pkinase',
        DomainA_interpro: 'IPR000719',
        DomainB_name: 'WD40',
        DomainB_interpro: 'IPR001680',
        Score: 6.4,
      },
    ],
  });
}

test('Interolog join executes decoupled forward & reverse queries (never $or) and matches numeric/string IDs', async () => {
  const wheatDb = createSeededWheatDb();
  const rows = await runInterologForSpecies({
    hostSpecies: 'aestivum',
    intdbs: ['hpidb', 'mint'],
    hi: 80,
    hc: 80,
    he: 1e-20,
    pi: 80,
    pc: 80,
    pe: 1e-20,
    wheatDb,
  });

  assert.equal(rows.length, 3);
  const byHost = new Map(rows.map((r) => [r.Host_Protein, r]));
  assert.equal(byHost.get('TraesCS6A02G059000').Pathogen_Protein, 'OAJ01838');
  assert.equal(byHost.get('TraesCS6A02G059000').Confidence, '0.4');
  assert.equal(byHost.get('TraesCS6A02G059000').PMID, '24034245');

  // Reverse PPI match (Host matched ProteinB=Q9XYZ1, Pathogen matched ProteinA=P99999)
  assert.equal(byHost.get('TraesCS3A02G154800').Pathogen_Protein, 'OAJ06429');
  assert.equal(byHost.get('TraesCS3A02G154800').ProteinA, 'P99999');
  assert.equal(byHost.get('TraesCS3A02G154800').ProteinB, 'Q9XYZ1');

  // Numeric sseqid/ProteinA match
  assert.equal(byHost.get('TraesCS1B02G001100').Pathogen_Protein, 'OAJ02622');
  assert.equal(byHost.get('TraesCS1B02G001100').intdb_x, 'mint');

  // Verify NO query on hpidbs or mints ever used `$or`
  const ppiQueries = wheatDb.queryLog.filter(
    (q) => q.collection === 'hpidbs' || q.collection === 'mints'
  );
  assert.ok(ppiQueries.length >= 4);
  for (const q of ppiQueries) {
    assert.equal(q.filter.$or, undefined, 'PPI lookup must never use $or');
  }
});

test('Consensus intersects Interolog candidates with Domain collections and merges both field sets', async () => {
  const wheatDb = createSeededWheatDb();
  const rows = await runConsensusForSpecies({
    hostSpecies: 'aestivum',
    intdbs: ['hpidb', 'mint'],
    domdbs: ['3did', 'iddi'],
    hi: 80,
    hc: 80,
    he: 1e-20,
    pi: 80,
    pc: 80,
    pe: 1e-20,
    wheatDb,
  });

  assert.equal(rows.length, 1);
  const hit = rows[0];
  assert.equal(hit.Host_Protein, 'TraesCS6A02G059000');
  assert.equal(hit.Pathogen_Protein, 'OAJ01838');
  assert.equal(hit.ProteinA, 'P84040');
  assert.equal(hit.ProteinB, 'P60010');
  assert.equal(hit.intdb_x, 'hpidb');
  assert.equal(hit.intdb, '3did');
  assert.equal(hit.DomainA_name, 'Pkinase');
  assert.equal(hit.DomianA_name, 'Pkinase');
  assert.equal(hit.DomainA_interpro, 'IPR000719');
  assert.equal(hit.Score, 6.4);
  assert.equal(hit.score, 6.4);
});

test('cinteractome compares both T. aestivum and T. turgidum for common vs unique orthologous interactions', async () => {
  clearResultCaches();
  const wheatDb = createSeededWheatDb();
  const resultsDb = new InMemoryDb();

  // Common: orthologous key OAJ01838|P84040|P60010|hpidb is in BOTH aestivum and turgidum
  const commonJob = await runPpiJob(
    {
      category: 'interolog',
      interactomeType: 'cinteractome',
      ostype: 'common',
      intdb: 'hpidb,mint',
      hi: 80,
      hc: 80,
      he: 1e-20,
      pi: 80,
      pc: 80,
      pe: 1e-20,
    },
    { wheatDb, resultsDb }
  );
  assert.equal(commonJob.count, 2);
  const commonFetched = await queryJobResults({ results: commonJob.resultId }, { resultsDb });
  assert.equal(commonFetched.total, 2);
  const commonSpecies = new Set(commonFetched.results.map((r) => r.Host_Species));
  assert.deepEqual(commonSpecies, new Set(['Triticum aestivum', 'Triticum turgidum']));

  // Unique: aestivum has Q9XYZ1 + 7322 (2 rows), turgidum has Q7TURG1 (1 row) -> 3 unique rows
  const uniqueJob = await runPpiJob(
    {
      category: 'interolog',
      interactomeType: 'cinteractome',
      ostype: 'unique',
      intdb: ['HPIDB', 'MINT'],
      hi: 80,
      hc: 80,
      he: 1e-20,
      pi: 80,
      pc: 80,
      pe: 1e-20,
    },
    { wheatDb, resultsDb }
  );
  assert.equal(uniqueJob.count, 3);
  const uniqueFetched = await queryJobResults({ results: uniqueJob.resultId }, { resultsDb });
  assert.equal(uniqueFetched.total, 3);
  assert.ok(uniqueFetched.results.every((r) => r.ProteinA !== 'P84040'));
});

test('multi-DB domain_results offset pagination and domain_summaries precomputation work accurately', async () => {
  clearDomainCaches();
  const wheatDb = createSeededWheatDb();

  // Verify pure slice math across 3 collections (totals: 3did=40, domine=30, iddi=100)
  const slicesPage1 = planCollectionSlices(
    ['3did', 'domine', 'iddi'],
    { '3did': 40, domine: 30, iddi: 100 },
    25,
    25
  );
  assert.deepEqual(slicesPage1, [
    { dbName: '3did', localSkip: 25, localLimit: 15 },
    { dbName: 'domine', localSkip: 0, localLimit: 10 },
  ]);

  const slicesPage2 = planCollectionSlices(
    ['3did', 'domine', 'iddi'],
    { '3did': 40, domine: 30, iddi: 100 },
    50,
    25
  );
  assert.deepEqual(slicesPage2, [
    { dbName: 'domine', localSkip: 10, localLimit: 20 },
    { dbName: 'iddi', localSkip: 0, localLimit: 5 },
  ]);

  // Build all 14 domain_summaries documents (7 subsets * 2 wheat species)
  const silentLogger = { log() {} };
  const summaries = await buildDomainSummaries(wheatDb, { logger: silentLogger });
  assert.equal(summaries.length, 14);

  // Total across aestivums [3did(2), domine(1), iddi(2)] = 5 rows, 4 unique hosts, 3 unique pathogens
  const p0 = await queryDomainResults(
    { species: 'aestivums', intdb: ['3DID', 'IDDI', 'DOMINE'], page: 0, size: 2 },
    { wheatDb }
  );
  assert.equal(p0.total, 5);
  assert.equal(p0.hostcount, 4);
  assert.equal(p0.pathogencount, 3);
  assert.equal(p0.results.length, 2);

  const p1 = await queryDomainResults(
    { species: 'aestivums', intdb: '3did,iddi,domine', page: 1, size: 2 },
    { wheatDb }
  );
  assert.equal(p1.results.length, 2);
  // Page 1 spans domine (index 2) and iddi (index 3)
  assert.equal(p1.results[0].intdb, 'domine');
  assert.equal(p1.results[1].intdb, 'iddi');

  const p2 = await queryDomainResults(
    { species: 'aestivums', intdb: '3did,iddi,domine', page: 2, size: 2 },
    { wheatDb }
  );
  assert.equal(p2.results.length, 1);
  assert.equal(p2.results[0].intdb, 'iddi');

  // Verify streaming $group key-set path on largeThreshold=0 for 2-host domain comparison
  const domCommon = await runTwoHostDomainComparison({
    domdbs: ['3did'],
    ostype: 'common',
    wheatDb,
    largeThreshold: 0,
  });
  assert.equal(domCommon.length, 2); // OAJ01838|IPR000719|IPR001680|3did in both species

  const domUnique = await runTwoHostDomainComparison({
    domdbs: ['3did'],
    ostype: 'unique',
    wheatDb,
    largeThreshold: 0,
  });
  assert.equal(domUnique.length, 1); // OAJ09999|IPR001611|IPR099999|3did only in aestivum
  assert.equal(domUnique[0].Host_Protein, 'TraesCS1A02G999900');

  // Verify idempotent index maintenance script over seeded collections
  const indexSummary = await ensureIndexes(wheatDb, { logger: silentLogger });
  assert.ok(indexSummary.created >= 10);
});

test('PPI-bridged Interolog join filters partner BLAST by sseqid.$in and short-circuits 0-hit pathogen queries', async () => {
  // 1. Pathogen accession filter: interolog_aestivums must NEVER be queried without sseqid.$in
  const wheatDb1 = createSeededWheatDb();
  const resultsDb1 = new InMemoryDb();
  const pathJob = await runPpiJob(
    {
      category: 'interolog',
      hspecies: 'interolog_aestivums',
      ids: 'pathogen',
      stype: 'accession',
      genes: 'OAJ02622, OAJ01838',
      intdb: 'hpidb,mint',
      hi: 50,
      hc: 50,
      he: 1e-5,
      pi: 50,
      pc: 50,
      pe: 1e-5,
    },
    { wheatDb: wheatDb1, resultsDb: resultsDb1 }
  );
  assert.equal(pathJob.count, 2);

  const aestivumQueries = wheatDb1.queryLog.filter((q) => q.collection === 'interolog_aestivums');
  assert.ok(aestivumQueries.length >= 2);
  for (const q of aestivumQueries) {
    assert.ok(
      q.filter.sseqid && Array.isArray(q.filter.sseqid.$in),
      'Unfiltered host BLAST side must be constrained by partner sseqid.$in'
    );
  }

  // 2. Host accession filter: interolog_tindicas must be constrained by partner sseqid.$in
  const wheatDb2 = createSeededWheatDb();
  const hostJob = await runPpiJob(
    {
      category: 'interolog',
      hspecies: 'interolog_aestivums',
      ids: 'host',
      stype: 'accession',
      genes: 'TraesCS3A02G154800.1',
      intdb: 'hpidb',
      hi: 80,
      hc: 80,
      he: 1e-20,
      pi: 80,
      pc: 80,
      pe: 1e-20,
    },
    { wheatDb: wheatDb2, resultsDb: resultsDb1 }
  );
  assert.equal(hostJob.count, 1);
  const tindicaQueries = wheatDb2.queryLog.filter((q) => q.collection === 'interolog_tindicas');
  assert.equal(tindicaQueries.length, 1);
  assert.ok(tindicaQueries[0].filter.sseqid && Array.isArray(tindicaQueries[0].filter.sseqid.$in));

  // 3. 0-hit pathogen short-circuit: interolog_aestivums must receive 0 queries
  const wheatDb3 = createSeededWheatDb();
  const zeroJob = await runPpiJob(
    {
      category: 'interolog',
      hspecies: 'interolog_aestivums',
      ids: 'pathogen',
      stype: 'accession',
      genes: 'NONEXISTENT_PATHOGEN_999',
      intdb: 'hpidb,mint',
    },
    { wheatDb: wheatDb3, resultsDb: resultsDb1 }
  );
  assert.equal(zeroJob.count, 0);
  assert.equal(
    wheatDb3.queryLog.filter((q) => q.collection === 'interolog_aestivums').length,
    0,
    '0-hit pathogen query must skip host BLAST table completely'
  );
});
