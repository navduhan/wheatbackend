'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const { getOrCreateModel } = require('../src/db');
const schemas = require('../src/models/schemas');
const { BASE_RESULT_FILTER } = require('../src/models');
const { queryJobResults, clearResultCaches } = require('../src/services/resultService');
const { InMemoryDb } = require('./helpers/inMemoryDb');

test('all Mongoose 8 schemas enforce strict:false, strictQuery:false, versionKey:false', () => {
  const schemaEntries = Object.entries(schemas).filter(([, val]) => val instanceof mongoose.Schema);
  assert.ok(schemaEntries.length >= 10, 'Expected all model schemas to be exported');

  for (const [name, schema] of schemaEntries) {
    assert.equal(schema.options.strict, false, `${name} must have strict: false`);
    assert.equal(schema.options.strictQuery, false, `${name} must have strictQuery: false`);
    assert.equal(schema.options.versionKey, false, `${name} must have versionKey: false`);
  }
});

test('getOrCreateModel reuses models safely and preserves BASE_RESULT_FILTER in Mongoose 8 query casting', () => {
  const offlineConn = mongoose.createConnection();
  const m1 = getOrCreateModel(offlineConn, 'kbunt1700000000001results', schemas.JobResultSchema);
  const m2 = getOrCreateModel(offlineConn, 'kbunt1700000000001results', schemas.JobResultSchema);
  assert.equal(m1, m2);
  assert.equal(m1.collection.name, 'kbunt1700000000001results');

  const summaryModel = getOrCreateModel(offlineConn, 'domain_summaries', schemas.DomainSummarySchema);
  assert.equal(summaryModel.collection.name, 'domain_summaries');

  // Verify Mongoose 8 Query.cast preserves `{ result: { $ne: "no results" } }`
  const query = m1.find(BASE_RESULT_FILTER);
  const casted = query.cast(m1);
  assert.deepEqual(casted.result, { $ne: 'no results' });
  assert.deepEqual(casted.Host_Protein, { $exists: true, $nin: [null, ''] });
});

test('0-hit sentinel collection `{ result: "no results" }` returns total: 0 and empty results', async () => {
  clearResultCaches();
  const resultsDb = new InMemoryDb({
    kbunt9999999999999results: [{ result: 'no results' }],
  });

  const res = await queryJobResults({ results: 'kbunt9999999999999results', page: 0, size: 25 }, { resultsDb });
  assert.deepEqual(res, {
    results: [],
    total: 0,
    hostcount: 0,
    pathogencount: 0,
    category: 'interolog',
  });
});
