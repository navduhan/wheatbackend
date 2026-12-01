'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeSpecies,
  toSpeciesPlural,
  speciesLabel,
  resolveEffectorFilter,
  normalizeGeneId,
  parseGeneList,
  expandGeneCandidates,
  parsePagination,
  parseInterologDbs,
  parseDomainDbs,
  normalizeDomainRow,
} = require('../src/utils/normalize');
const { escapeCsvField, formatCsvRow } = require('../src/utils/csv');
const { LruCache } = require('../src/utils/lruCache');

test('normalizeSpecies handles singular, plural, typo, scientific, and interolog table names', () => {
  assert.equal(normalizeSpecies('aestivum'), 'aestivum');
  assert.equal(normalizeSpecies('aestivums'), 'aestivum');
  assert.equal(normalizeSpecies('aestivumns'), 'aestivum');
  assert.equal(normalizeSpecies('interolog_aestivums'), 'aestivum');
  assert.equal(normalizeSpecies('T. aestivum'), 'aestivum');
  assert.equal(normalizeSpecies('Triticum aestivum'), 'aestivum');

  assert.equal(normalizeSpecies('turgidum'), 'turgidum');
  assert.equal(normalizeSpecies('turgidums'), 'turgidum');
  assert.equal(normalizeSpecies('interolog_turgidums'), 'turgidum');
  assert.equal(normalizeSpecies('Triticum turgidum'), 'turgidum');

  assert.equal(normalizeSpecies('tindica'), 'tindica');
  assert.equal(normalizeSpecies('tindicas'), 'tindica');
  assert.equal(normalizeSpecies('interolog_tindicas'), 'tindica');
  assert.equal(normalizeSpecies('Tilletia indica'), 'tindica');

  assert.equal(normalizeSpecies('unknown_species'), '');
  assert.equal(toSpeciesPlural('aestivum'), 'aestivums');
  assert.equal(toSpeciesPlural('turgidums'), 'turgidums');
  assert.equal(toSpeciesPlural('tindica'), 'tindicas');
  assert.equal(speciesLabel('aestivums'), 'Triticum aestivum');
  assert.equal(speciesLabel('turgidum'), 'Triticum turgidum');
});

test('normalizeGeneId strips isoform and CDS suffixes while keeping raw IDs in expandGeneCandidates', () => {
  assert.equal(normalizeGeneId(' TraesCS3A02G154800.1 '), 'TraesCS3A02G154800');
  assert.equal(normalizeGeneId('TraesCS3A02G154800.2'), 'TraesCS3A02G154800');
  assert.equal(normalizeGeneId('TraesCS3A02G154800.cds1'), 'TraesCS3A02G154800');
  assert.equal(normalizeGeneId('TraesCS3A02G154800.CDS1'), 'TraesCS3A02G154800');
  assert.equal(normalizeGeneId('TraesCS3A02G154800.CDS.1'), 'TraesCS3A02G154800');
  assert.equal(normalizeGeneId('TRITD3Bv1G046620.1'), 'TRITD3Bv1G046620');
  assert.equal(normalizeGeneId('OAJ06429.1'), 'OAJ06429');
  assert.equal(normalizeGeneId('OAJ06429'), 'OAJ06429');

  const parsed = parseGeneList('TraesCS3A02G154800.1, TraesCS3A02G154800.2; OAJ06429\nTRITD3Bv1G046620.CDS1');
  assert.deepEqual(parsed, ['TraesCS3A02G154800', 'OAJ06429', 'TRITD3Bv1G046620']);

  const candidates = expandGeneCandidates(['TraesCS3A02G154800.1', 'OAJ06429']);
  assert.deepEqual(candidates, ['TraesCS3A02G154800', 'TraesCS3A02G154800.1', 'OAJ06429']);
});

test('parsePagination uses 0-based page indexing (page=0 -> skip=0) and clamps size', () => {
  assert.deepEqual(parsePagination({}), { page: 0, size: 25, limit: 25, skip: 0 });
  assert.deepEqual(parsePagination({ page: 0, size: 25 }), { page: 0, size: 25, limit: 25, skip: 0 });
  assert.deepEqual(parsePagination({ page: '0', size: '10' }), { page: 0, size: 10, limit: 10, skip: 0 });
  assert.deepEqual(parsePagination({ page: '2', size: '25' }), { page: 2, size: 25, limit: 25, skip: 50 });
  assert.deepEqual(parsePagination({ page: -3, size: 999999 }, { defaultSize: 25, maxSize: 5000 }), {
    page: 0,
    size: 5000,
    limit: 5000,
    skip: 0,
  });
});

test('resolveEffectorFilter supports legacy species strings and graceful wheat exclusion', () => {
  assert.deepEqual(resolveEffectorFilter('effector protein'), {
    validSpecies: true,
    effectorType: 'effector protein',
  });
  assert.deepEqual(resolveEffectorFilter('secretory'), {
    validSpecies: true,
    effectorType: 'secretory protein',
  });
  assert.deepEqual(resolveEffectorFilter('effector_and_secretory'), {
    validSpecies: true,
    effectorType: 'effector and secretory protein',
  });
  assert.deepEqual(resolveEffectorFilter('tindica', 'effector'), {
    validSpecies: true,
    effectorType: 'effector protein',
  });
  assert.deepEqual(resolveEffectorFilter('all'), {
    validSpecies: true,
    effectorType: null,
  });
  assert.deepEqual(resolveEffectorFilter('aestivum'), {
    validSpecies: false,
    effectorType: null,
  });
});

test('parseInterologDbs, parseDomainDbs, and normalizeDomainRow handle mixed formats and legacy typos', () => {
  assert.deepEqual(parseInterologDbs('HPIDB, MINT'), ['hpidb', 'mint']);
  assert.deepEqual(parseInterologDbs(['IntAct', 'BioGRID', 'hpidbs']), ['intact', 'biogrid', 'hpidb']);
  assert.deepEqual(parseDomainDbs('3DID,IDDI'), ['3did', 'iddi']);
  assert.deepEqual(parseDomainDbs(undefined), ['3did']);

  const normalized = normalizeDomainRow({
    Host_Protein: 'TraesCS1A02G000100',
    Pathogen_Protein: 'OAJ01838',
    DomianA_name: 'Kinase',
    DomianA_interpro: 'IPR000719',
    DomianB_name: 'WD40',
    DomianB_interpro: 'IPR001680',
    score: 0.92,
  });

  assert.equal(normalized.DomainA_name, 'Kinase');
  assert.equal(normalized.DomianA_name, 'Kinase');
  assert.equal(normalized.DomainA_interpro, 'IPR000719');
  assert.equal(normalized.DomianA_interpro, 'IPR000719');
  assert.equal(normalized.DomainB_name, 'WD40');
  assert.equal(normalized.DomianB_name, 'WD40');
  assert.equal(normalized.DomainB_interpro, 'IPR001680');
  assert.equal(normalized.DomianB_interpro, 'IPR001680');
  assert.equal(normalized.Score, 0.92);
  assert.equal(normalized.score, 0.92);
});

test('RFC-4180 CSV escaping and LRU cache eviction + singleflight work properly', async () => {
  assert.equal(escapeCsvField('-'), '-');
  assert.equal(escapeCsvField('a,b'), '"a,b"');
  assert.equal(escapeCsvField('say "hi"'), '"say ""hi"""');
  assert.equal(formatCsvRow(['TraesCS1A', 'GO:0001', 'binding, "ATP"']), 'TraesCS1A,GO:0001,"binding, ""ATP"""');

  const cache = new LruCache({ maxSize: 2, ttlMs: 5000 });
  cache.set('a', 1);
  cache.set('b', 2);
  assert.equal(cache.get('a'), 1); // refreshes 'a'
  cache.set('c', 3); // evicts 'b'
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.get('c'), 3);

  let computeCalls = 0;
  const [r1, r2] = await Promise.all([
    cache.getOrCompute('inflight', async () => {
      computeCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return 42;
    }),
    cache.getOrCompute('inflight', async () => {
      computeCalls += 1;
      return 99;
    }),
  ]);
  assert.equal(r1, 42);
  assert.equal(r2, 42);
  assert.equal(computeCalls, 1);
});
