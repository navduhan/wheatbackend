'use strict';

const { getResultsDb, isSafeCollectionName } = require('../db');
const { BASE_RESULT_FILTER, getJobResultModel } = require('../models');
const { LruCache } = require('../utils/lruCache');
const {
  escapeRegex,
  parsePagination,
  normalizeDomainRow,
} = require('../utils/normalize');

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const resultSummaryCache = new LruCache({ maxSize: 300, ttlMs: FIVE_MINUTES_MS });

const RESULT_SEARCH_FIELDS = Object.freeze([
  'Host_Protein',
  'Pathogen_Protein',
  'Host_Species',
  'ProteinA',
  'ProteinB',
  'intdb_x',
  'intdb',
  'Method',
  'Type',
  'Confidence',
  'PMID',
  'DomainA_name',
  'DomainA_interpro',
  'DomainB_name',
  'DomainB_interpro',
]);

function isBlankResultId(resultId) {
  if (resultId === undefined || resultId === null) return true;
  const s = String(resultId).trim();
  return !s || s === 'null' || s === 'undefined';
}

function validateResultId(resultId) {
  const cleaned = String(resultId || '').trim();
  if (!isSafeCollectionName(cleaned)) {
    const err = new Error('Invalid results identifier');
    err.statusCode = 400;
    throw err;
  }
  return cleaned;
}

function buildResultFilter(q) {
  const trimmedQ = String(q || '').trim();
  if (!trimmedQ) {
    return { ...BASE_RESULT_FILTER };
  }
  const escaped = escapeRegex(trimmedQ);
  return {
    $and: [
      BASE_RESULT_FILTER,
      {
        $or: RESULT_SEARCH_FIELDS.map((field) => ({
          [field]: { $regex: escaped, $options: 'i' },
        })),
      },
    ],
  };
}

function inferRowCategory(sampleRow) {
  if (!sampleRow) return 'interolog';
  const hasInterolog = Boolean(sampleRow.intdb_x || sampleRow.Method || sampleRow.PMID);
  const hasDomain = Boolean(
    sampleRow.DomainA_interpro ||
      sampleRow.DomianA_interpro ||
      sampleRow.DomainA_name ||
      sampleRow.DomianA_name
  );
  if (hasInterolog && hasDomain) return 'consensus';
  if (hasDomain || (sampleRow.intdb && !sampleRow.intdb_x)) return 'domain';
  return 'interolog';
}

function normalizeResultRow(row) {
  if (!row || typeof row !== 'object') return row;
  if (
    row.DomainA_name !== undefined ||
    row.DomianA_name !== undefined ||
    row.DomainA_interpro !== undefined ||
    row.DomianA_interpro !== undefined ||
    row.Score !== undefined ||
    row.score !== undefined
  ) {
    return normalizeDomainRow(row);
  }
  return row;
}

async function getResultSummary(Model, collectionName, q) {
  const trimmedQ = String(q || '').trim();
  const cacheKey = `${collectionName}|${trimmedQ}`;

  return resultSummaryCache.getOrCompute(cacheKey, async () => {
    const filter = buildResultFilter(trimmedQ);
    const [total, hosts, pathogens, sample] = await Promise.all([
      Model.countDocuments(filter),
      Model.distinct('Host_Protein', filter),
      Model.distinct('Pathogen_Protein', filter),
      Model.findOne(BASE_RESULT_FILTER).lean(),
    ]);

    return {
      total,
      hostcount: (hosts || []).filter(Boolean).length,
      pathogencount: (pathogens || []).filter(Boolean).length,
      category: inferRowCategory(sample),
      hasHostSpecies: Boolean(sample && sample.Host_Species),
    };
  });
}

/**
 * `GET /api/results/` handler logic.
 */
async function queryJobResults(query = {}, { resultsDb = getResultsDb() } = {}) {
  if (isBlankResultId(query.results)) {
    return {
      results: [],
      total: 0,
      hostcount: 0,
      pathogencount: 0,
      category: 'interolog',
    };
  }

  const collectionName = validateResultId(query.results);
  const Model = getJobResultModel(collectionName, resultsDb);
  const q = String(query.q ?? query.keyword ?? '').trim();
  const filter = buildResultFilter(q);
  const { limit, skip } = parsePagination(query, { defaultSize: 25, maxSize: 5000 });

  const summary = await getResultSummary(Model, collectionName, q);

  if (summary.total === 0 || skip >= summary.total) {
    return {
      results: [],
      total: summary.total,
      hostcount: summary.hostcount,
      pathogencount: summary.pathogencount,
      category: summary.category,
    };
  }

  let rawRows;
  const baseQuery = Model.find(filter);
  if (
    !q &&
    skip > 10000 &&
    skip > summary.total / 2 &&
    typeof baseQuery.sort === 'function'
  ) {
    const revSkip = Math.max(0, summary.total - skip - limit);
    const take = Math.min(limit, summary.total - skip);
    const revRows = await baseQuery.sort({ _id: -1 }).skip(revSkip).limit(take).lean();
    rawRows = Array.isArray(revRows) ? [...revRows].reverse() : [];
  } else {
    rawRows = await baseQuery.skip(skip).limit(limit).lean();
  }

  return {
    results: (rawRows || []).map(normalizeResultRow),
    total: summary.total,
    hostcount: summary.hostcount,
    pathogencount: summary.pathogencount,
    category: summary.category,
  };
}

/**
 * `GET /api/network/` job-mode handler logic.
 */
async function queryJobNetwork(query = {}, { resultsDb = getResultsDb() } = {}) {
  if (isBlankResultId(query.results)) {
    return {
      results: [],
      total: 0,
      returned: 0,
      truncated: false,
      hostcount: 0,
      pathogencount: 0,
    };
  }

  const collectionName = validateResultId(query.results);
  const Model = getJobResultModel(collectionName, resultsDb);
  const q = String(query.q ?? query.keyword ?? '').trim();
  const filter = buildResultFilter(q);

  const rawLimit = Number.parseInt(String(query.limit ?? 2500), 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 25000) : 2500;

  const [summary, rawRows] = await Promise.all([
    getResultSummary(Model, collectionName, q),
    Model.find(filter).limit(limit).lean(),
  ]);

  if (summary.total === 0) {
    return {
      results: [],
      total: 0,
      returned: 0,
      truncated: false,
      hostcount: 0,
      pathogencount: 0,
    };
  }

  const results = (rawRows || []).map((row) => {
    const normalized = normalizeResultRow(row);
    if (!normalized.intdb_x && normalized.intdb) {
      return { ...normalized, intdb_x: String(normalized.intdb).toLowerCase() };
    }
    if (normalized.intdb_x) {
      return { ...normalized, intdb_x: String(normalized.intdb_x).toLowerCase() };
    }
    return normalized;
  });

  return {
    results,
    total: summary.total,
    returned: results.length,
    truncated: summary.total > results.length,
    hostcount: summary.hostcount,
    pathogencount: summary.pathogencount,
  };
}

function buildResultCsvColumns(category, hasHostSpecies) {
  const cols = [];
  if (hasHostSpecies) {
    cols.push({ header: 'Host_Species', key: 'Host_Species' });
  }
  cols.push(
    { header: 'Host_Protein', key: 'Host_Protein' },
    { header: 'Pathogen_Protein', key: 'Pathogen_Protein' },
    { header: 'ProteinA', key: 'ProteinA' },
    { header: 'ProteinB', key: 'ProteinB' }
  );

  if (category === 'interolog') {
    cols.push(
      { header: 'intdb_x', key: 'intdb_x' },
      { header: 'Method', key: 'Method' },
      { header: 'Type', key: 'Type' },
      { header: 'Confidence', key: 'Confidence' },
      { header: 'PMID', key: 'PMID' }
    );
  } else if (category === 'domain') {
    cols.push(
      { header: 'intdb', key: 'intdb' },
      { header: 'DomainA_name', key: (r) => r.DomainA_name ?? r.DomianA_name ?? '' },
      { header: 'DomainA_interpro', key: (r) => r.DomainA_interpro ?? r.DomianA_interpro ?? '' },
      { header: 'DomainB_name', key: (r) => r.DomainB_name ?? r.DomianB_name ?? '' },
      { header: 'DomainB_interpro', key: (r) => r.DomainB_interpro ?? r.DomianB_interpro ?? '' },
      { header: 'Score', key: (r) => r.Score ?? r.score ?? '' }
    );
  } else {
    // consensus: both Interolog + Domain columns
    cols.push(
      { header: 'intdb_x', key: 'intdb_x' },
      { header: 'Method', key: 'Method' },
      { header: 'Type', key: 'Type' },
      { header: 'Confidence', key: 'Confidence' },
      { header: 'PMID', key: 'PMID' },
      { header: 'intdb', key: 'intdb' },
      { header: 'DomainA_name', key: (r) => r.DomainA_name ?? r.DomianA_name ?? '' },
      { header: 'DomainA_interpro', key: (r) => r.DomainA_interpro ?? r.DomianA_interpro ?? '' },
      { header: 'DomainB_name', key: (r) => r.DomainB_name ?? r.DomianB_name ?? '' },
      { header: 'DomainB_interpro', key: (r) => r.DomainB_interpro ?? r.DomianB_interpro ?? '' },
      { header: 'Score', key: (r) => r.Score ?? r.score ?? '' }
    );
  }
  return cols;
}

/**
 * Prepare download (`GET /api/download/`) for JSON or streaming CSV.
 */
async function prepareJobDownload(query = {}, { resultsDb = getResultsDb() } = {}) {
  if (isBlankResultId(query.results)) {
    return {
      columns: buildResultCsvColumns('interolog', false),
      filename: 'results.csv',
      source: [],
      fetchAll: async () => [],
    };
  }

  const collectionName = validateResultId(query.results);
  const Model = getJobResultModel(collectionName, resultsDb);
  const q = String(query.q ?? query.keyword ?? '').trim();
  const filter = buildResultFilter(q);

  const summary = await getResultSummary(Model, collectionName, q);
  const columns = buildResultCsvColumns(summary.category, summary.hasHostSpecies);

  if (summary.total === 0) {
    return {
      columns,
      filename: `${collectionName}.csv`,
      source: [],
      fetchAll: async () => [],
    };
  }

  const createStream = async function* () {
    const queryBuilder = Model.find(filter).lean();
    const iterable =
      typeof queryBuilder.cursor === 'function' ? queryBuilder.cursor() : await queryBuilder;
    for await (const row of iterable) {
      yield normalizeResultRow(row);
    }
  };

  return {
    columns,
    filename: `${collectionName}.csv`,
    source: createStream(),
    fetchAll: async () => {
      const rows = await Model.find(filter).lean();
      return (rows || []).map(normalizeResultRow);
    },
  };
}

function clearResultCaches() {
  resultSummaryCache.clear();
}

module.exports = {
  BASE_RESULT_FILTER,
  buildResultFilter,
  inferRowCategory,
  queryJobResults,
  queryJobNetwork,
  prepareJobDownload,
  clearResultCaches,
};
