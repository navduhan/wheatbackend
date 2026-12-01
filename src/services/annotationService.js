'use strict';

const { getWheatDb } = require('../db');
const { getAnnotationModel, Interpro, Effector } = require('../models');
const { LruCache } = require('../utils/lruCache');
const {
  escapeRegex,
  normalizeSpecies,
  resolveEffectorFilter,
  normalizeGeneId,
  tokenizeGeneInput,
  expandGeneCandidates,
  parsePagination,
} = require('../utils/normalize');

const FIVE_MINUTES_MS = 5 * 60 * 1000;

const lengthGeneCache = new LruCache({ maxSize: 200, ttlMs: FIVE_MINUTES_MS });
const annotationCountCache = new LruCache({ maxSize: 500, ttlMs: FIVE_MINUTES_MS });

const ANNOTATION_SEARCH_FIELDS = Object.freeze({
  go: ['gene', 'term', 'description', 'definition', 'evidence', 'ontology'],
  kegg: ['gene', 'pathway', 'description'],
  interpro: ['gene', 'interpro_id', 'sourcedb', 'domain', 'domain_description'],
  local: ['gene', 'location'],
  tf: ['gene', 'tf_family'],
  effector: ['gene', 'description', 'type'],
});

const ANNOTATION_CSV_COLUMNS = Object.freeze({
  go: [
    { header: 'gene', key: 'gene' },
    { header: 'term', key: 'term' },
    { header: 'description', key: 'description' },
    { header: 'definition', key: 'definition' },
    { header: 'evidence', key: 'evidence' },
    { header: 'ontology', key: 'ontology' },
  ],
  kegg: [
    { header: 'gene', key: 'gene' },
    { header: 'pathway', key: 'pathway' },
    { header: 'description', key: 'description' },
  ],
  interpro: [
    { header: 'gene', key: 'gene' },
    { header: 'length', key: 'length' },
    { header: 'interpro_id', key: 'interpro_id' },
    { header: 'sourcedb', key: 'sourcedb' },
    { header: 'domain', key: 'domain' },
    { header: 'domain_description', key: 'domain_description' },
    { header: 'score', key: 'score' },
  ],
  local: [
    { header: 'gene', key: 'gene' },
    { header: 'location', key: 'location' },
  ],
  tf: [
    { header: 'gene', key: 'gene' },
    { header: 'tf_family', key: 'tf_family' },
  ],
  effector: [
    { header: 'gene', key: 'gene' },
    { header: 'length', key: 'length' },
    { header: 'description', key: 'description' },
    { header: 'type', key: 'type' },
  ],
});

function parseOptionalNumber(val) {
  if (val === undefined || val === null || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

/**
 * Resolve distinct `gene` IDs matching `{ length: { $gte, $lte } }` for collections
 * (`go`, `kegg`, `local`, `tf`) that do not store protein length directly.
 */
async function resolveGenesByLength(canonicalSpecies, minLength, maxLength, wheatDb) {
  const cacheKey = `${canonicalSpecies}|${minLength ?? ''}|${maxLength ?? ''}`;
  return lengthGeneCache.getOrCompute(cacheKey, async () => {
    const lengthCond = {};
    if (minLength !== null) lengthCond.$gte = minLength;
    if (maxLength !== null) lengthCond.$lte = maxLength;

    const filter = { length: lengthCond };
    const geneSet = new Set();

    const interproModel = Interpro.getInterproModel(canonicalSpecies, wheatDb);
    const tasks = [];
    if (interproModel) {
      tasks.push(
        interproModel.distinct('gene', filter).then((genes) => {
          for (const g of genes || []) {
            if (g) geneSet.add(String(g));
          }
        })
      );
    }

    if (canonicalSpecies === 'tindica') {
      const effectorModel = Effector.getEffectorModel('tindica', wheatDb);
      if (effectorModel) {
        tasks.push(
          effectorModel.distinct('gene', filter).then((genes) => {
            for (const g of genes || []) {
              if (g) geneSet.add(String(g));
            }
          })
        );
      }
    }

    await Promise.all(tasks);
    const list = Array.from(geneSet);
    return { list, set: geneSet };
  });
}

function buildAdditionalPredicates(annotationType, { q, effectorType, minLength, maxLength }) {
  const clauses = [];

  if (annotationType === 'effector' && effectorType) {
    clauses.push({ type: effectorType });
  }

  if ((annotationType === 'interpro' || annotationType === 'effector') && (minLength !== null || maxLength !== null)) {
    const lengthCond = {};
    if (minLength !== null) lengthCond.$gte = minLength;
    if (maxLength !== null) lengthCond.$lte = maxLength;
    clauses.push({ length: lengthCond });
  }

  if (q) {
    const escaped = escapeRegex(q);
    const fields = ANNOTATION_SEARCH_FIELDS[annotationType] || ['gene'];
    clauses.push({
      $or: fields.map((field) => ({ [field]: { $regex: escaped, $options: 'i' } })),
    });
  }

  return clauses;
}

function combineClauses(clauses) {
  if (clauses.length === 0) return {};
  if (clauses.length === 1) return clauses[0];
  return { $and: clauses };
}

/**
 * Resolve target model and resolved filter for an annotation query.
 * Returns `{ empty: true }` when gracefully empty, `{ error: string }` on invalid species,
 * or `{ model, filter, fallbackFilter }`.
 */
async function prepareAnnotationQuery(annotationType, query = {}, wheatDb = getWheatDb()) {
  const minLength = parseOptionalNumber(query.minLength);
  const maxLength = parseOptionalNumber(query.maxLength);
  if (minLength !== null && maxLength !== null && minLength > maxLength) {
    return { empty: true };
  }

  let canonicalSpecies = '';
  let effectorType = null;

  if (annotationType === 'effector') {
    const resolved = resolveEffectorFilter(query.species, query.vtype ?? query.type);
    if (!resolved.validSpecies) {
      const spNorm = normalizeSpecies(query.species);
      if (spNorm === 'aestivum' || spNorm === 'turgidum') {
        return { empty: true };
      }
      return { error: 'Invalid species or effector type parameter' };
    }
    canonicalSpecies = 'tindica';
    effectorType = resolved.effectorType;
  } else {
    const rawSpecies = query.species === undefined || query.species === '' ? 'aestivum' : query.species;
    canonicalSpecies = normalizeSpecies(rawSpecies);
    if (!canonicalSpecies) {
      return { error: 'Invalid species parameter' };
    }
    // TF does not exist for Tilletia indica -> return empty gracefully instead of 500/400
    if (annotationType === 'tf' && canonicalSpecies === 'tindica') {
      return { empty: true };
    }
  }

  const model = getAnnotationModel(annotationType, canonicalSpecies, wheatDb);
  if (!model) {
    return { empty: true };
  }

  const q = String(query.q ?? query.keyword ?? '').trim();
  const baseClauses = buildAdditionalPredicates(annotationType, {
    q,
    effectorType,
    minLength,
    maxLength,
  });

  const rawGeneInput = query.gene ?? query.accession ?? query.genes ?? '';
  const geneTokens = tokenizeGeneInput(rawGeneInput);
  const needsIndirectLength =
    annotationType !== 'interpro' &&
    annotationType !== 'effector' &&
    (minLength !== null || maxLength !== null);

  let lengthData = null;
  if (needsIndirectLength) {
    lengthData = await resolveGenesByLength(canonicalSpecies, minLength, maxLength, wheatDb);
    if (lengthData.list.length === 0) {
      return { empty: true };
    }
  }

  if (geneTokens.length === 0) {
    const clauses = [...baseClauses];
    if (lengthData) {
      clauses.push({ gene: { $in: lengthData.list } });
    }
    return {
      model,
      canonicalSpecies,
      filter: combineClauses(clauses),
      fallbackFilter: null,
    };
  }

  if (geneTokens.length > 1) {
    let candidates = expandGeneCandidates(geneTokens);
    if (lengthData) {
      candidates = candidates.filter((id) => lengthData.set.has(id));
      if (candidates.length === 0) {
        return { empty: true };
      }
    }
    return {
      model,
      canonicalSpecies,
      filter: combineClauses([...baseClauses, { gene: { $in: candidates } }]),
      fallbackFilter: null,
    };
  }

  // Single gene/accession token: try fast indexed `$in` first, then prefix regex fallback
  const singleRaw = geneTokens[0];
  const singleNorm = normalizeGeneId(singleRaw);
  let candidates = expandGeneCandidates([singleRaw]);

  if (lengthData) {
    const exactMatches = candidates.filter((id) => lengthData.set.has(id));
    if (exactMatches.length > 0) {
      return {
        model,
        canonicalSpecies,
        filter: combineClauses([...baseClauses, { gene: { $in: exactMatches } }]),
        fallbackFilter: null,
      };
    }
    const prefixRe = new RegExp(`^${escapeRegex(singleNorm)}`, 'i');
    const prefixMatches = lengthData.list.filter((id) => prefixRe.test(id));
    if (prefixMatches.length === 0) {
      return { empty: true };
    }
    return {
      model,
      canonicalSpecies,
      filter: combineClauses([...baseClauses, { gene: { $in: prefixMatches } }]),
      fallbackFilter: null,
    };
  }

  const exactFilter = combineClauses([...baseClauses, { gene: { $in: candidates } }]);
  const prefixFilter = combineClauses([
    ...baseClauses,
    { gene: { $regex: `^${escapeRegex(singleNorm)}`, $options: 'i' } },
  ]);

  return {
    model,
    canonicalSpecies,
    filter: exactFilter,
    fallbackFilter: prefixFilter,
  };
}

async function countWithCache(model, filter) {
  const isUnfiltered = !filter || Object.keys(filter).length === 0;
  const key = `${model.modelName}:${isUnfiltered ? '{}' : JSON.stringify(filter)}`;
  return annotationCountCache.getOrCompute(key, () => {
    if (isUnfiltered && typeof model.estimatedDocumentCount === 'function') {
      return model.estimatedDocumentCount();
    }
    return model.countDocuments(filter);
  });
}

async function fetchPaginatedRows(model, filter, skip, limit, total) {
  const isUnfiltered = !filter || Object.keys(filter).length === 0;
  const q = model.find(filter);
  if (
    isUnfiltered &&
    total > 0 &&
    skip > 10000 &&
    skip > total / 2 &&
    typeof q.sort === 'function'
  ) {
    const revSkip = Math.max(0, total - skip - limit);
    const revRows = await q.sort({ _id: -1 }).skip(revSkip).limit(limit).lean();
    return Array.isArray(revRows) ? [...revRows].reverse() : [];
  }
  return q.skip(skip).limit(limit).lean();
}

async function queryAnnotation(annotationType, query = {}, { wheatDb = getWheatDb() } = {}) {
  const prepared = await prepareAnnotationQuery(annotationType, query, wheatDb);
  if (prepared.error) {
    const err = new Error(prepared.error);
    err.statusCode = 400;
    throw err;
  }
  if (prepared.empty) {
    return { data: [], total: 0 };
  }

  const { limit, skip } = parsePagination(query, { defaultSize: 25, maxSize: 5000 });
  const { model, filter, fallbackFilter } = prepared;

  let total = await countWithCache(model, filter);
  let data = total > 0 ? await fetchPaginatedRows(model, filter, skip, limit, total) : [];

  if (total === 0 && fallbackFilter) {
    total = await countWithCache(model, fallbackFilter);
    data =
      total > 0 ? await fetchPaginatedRows(model, fallbackFilter, skip, limit, total) : [];
  }

  return { data, total };
}

/**
 * Obtain an iterable/cursor of up to `maxRows` rows for CSV export on annotation endpoints.
 */
async function getAnnotationExportSource(
  annotationType,
  query = {},
  { wheatDb = getWheatDb(), maxRows = 50000 } = {}
) {
  const columns = ANNOTATION_CSV_COLUMNS[annotationType];
  if (!columns) {
    const err = new Error(`Unknown annotation type: ${annotationType}`);
    err.statusCode = 400;
    throw err;
  }

  const prepared = await prepareAnnotationQuery(annotationType, query, wheatDb);
  if (prepared.error) {
    const err = new Error(prepared.error);
    err.statusCode = 400;
    throw err;
  }
  if (prepared.empty) {
    return { columns, source: [], filename: `${annotationType}_export.csv` };
  }

  const { model, canonicalSpecies, filter, fallbackFilter } = prepared;
  let activeFilter = filter;

  if (fallbackFilter) {
    const exactTotal = await countWithCache(model, filter);
    if (exactTotal === 0) {
      activeFilter = fallbackFilter;
    }
  }

  const queryBuilder = model.find(activeFilter).limit(maxRows).lean();
  const source = typeof queryBuilder.cursor === 'function' ? queryBuilder.cursor() : await queryBuilder;

  return {
    columns,
    source,
    filename: `${annotationType}_${canonicalSpecies || 'all'}.csv`,
  };
}

function clearAnnotationCaches() {
  lengthGeneCache.clear();
  annotationCountCache.clear();
}

module.exports = {
  ANNOTATION_SEARCH_FIELDS,
  ANNOTATION_CSV_COLUMNS,
  queryAnnotation,
  getAnnotationExportSource,
  clearAnnotationCaches,
};
