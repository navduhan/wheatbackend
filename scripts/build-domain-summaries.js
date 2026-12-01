'use strict';

require('dotenv').config();
const mongoose = require('mongoose');
const { connectDB, getWheatDb } = require('../src/db');
const { getDomainModel, getDomainSummaryModel } = require('../src/models');
const { DOMAIN_DBS } = require('../src/utils/normalize');

const WHEAT_SPECIES_PLURALS = Object.freeze(['aestivums', 'turgidums']);

function buildNonEmptySubsets(items) {
  const sorted = [...items].sort();
  const subsets = [];
  const totalMasks = 1 << sorted.length;
  for (let mask = 1; mask < totalMasks; mask += 1) {
    const subset = [];
    for (let i = 0; i < sorted.length; i += 1) {
      if (mask & (1 << i)) {
        subset.push(sorted[i]);
      }
    }
    subsets.push(subset);
  }
  return subsets;
}

const ALL_DB_SUBSETS = Object.freeze(buildNonEmptySubsets(DOMAIN_DBS));

async function collectDistinctFieldSet(model, fieldName) {
  const set = new Set();

  // Prefer streaming aggregate cursor with allowDiskUse so >16MB distinct sets never fail
  if (model.collection && typeof model.collection.aggregate === 'function') {
    const cursor = model.collection.aggregate(
      [
        { $match: { [fieldName]: { $nin: [null, ''] } } },
        { $group: { _id: `$${fieldName}` } },
      ],
      { allowDiskUse: true }
    );
    for await (const doc of cursor) {
      if (doc && doc._id != null && doc._id !== '') {
        set.add(String(doc._id));
      }
    }
    return set;
  }

  const values = await model.distinct(fieldName);
  for (const val of values || []) {
    if (val != null && val !== '') {
      set.add(String(val));
    }
  }
  return set;
}

async function countCollectionTotal(model) {
  if (typeof model.estimatedDocumentCount === 'function') {
    const est = await model.estimatedDocumentCount();
    if (est > 0) return est;
  }
  return model.countDocuments({});
}

/**
 * Scan each base domain collection ONCE per species, then compute all 7 subset summaries
 * in memory and upsert into `wheatbackend.domain_summaries`.
 */
async function buildDomainSummaries(wheatDb = getWheatDb(), { logger = console } = {}) {
  const SummaryModel = getDomainSummaryModel(wheatDb);
  const upsertedDocs = [];

  for (const speciesPlural of WHEAT_SPECIES_PLURALS) {
    const baseStats = {};

    for (const dbName of [...DOMAIN_DBS].sort()) {
      const model = getDomainModel(dbName, speciesPlural, wheatDb);
      if (!model) {
        baseStats[dbName] = { total: 0, hosts: new Set(), pathogens: new Set() };
        continue;
      }

      logger.log(`[db:summaries] Scanning domain_${dbName}_${speciesPlural}...`);
      const [total, hosts, pathogens] = await Promise.all([
        countCollectionTotal(model),
        collectDistinctFieldSet(model, 'Host_Protein'),
        collectDistinctFieldSet(model, 'Pathogen_Protein'),
      ]);

      baseStats[dbName] = { total, hosts, pathogens };
      logger.log(
        `[db:summaries]   domain_${dbName}_${speciesPlural}: total=${total}, hosts=${hosts.size}, pathogens=${pathogens.size}`
      );
    }

    for (const dbs of ALL_DB_SUBSETS) {
      const sortedDbs = [...dbs].sort();
      const summaryId = `${speciesPlural}|${sortedDbs.join(',')}`;
      const perDbTotals = {};
      let total = 0;
      const hostUnion = new Set();
      const pathUnion = new Set();

      for (const dbName of sortedDbs) {
        const stat = baseStats[dbName] || { total: 0, hosts: new Set(), pathogens: new Set() };
        perDbTotals[dbName] = stat.total;
        total += stat.total;
        for (const h of stat.hosts) hostUnion.add(h);
        for (const p of stat.pathogens) pathUnion.add(p);
      }

      const summaryDoc = {
        _id: summaryId,
        species: speciesPlural,
        dbs: sortedDbs,
        total,
        hostcount: hostUnion.size,
        pathogencount: pathUnion.size,
        perDbTotals,
        updatedAt: new Date(),
      };

      await SummaryModel.findOneAndUpdate({ _id: summaryId }, summaryDoc, {
        upsert: true,
        new: true,
      });
      upsertedDocs.push(summaryDoc);
    }
  }

  return upsertedDocs;
}

async function main() {
  try {
    await connectDB();
    const wheatDb = getWheatDb();
    const docs = await buildDomainSummaries(wheatDb);
    console.log(`[db:summaries] Upserted ${docs.length} summary documents in domain_summaries.`);
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[db:summaries] Error:', err);
    process.exit(1);
  });
}

module.exports = {
  WHEAT_SPECIES_PLURALS,
  ALL_DB_SUBSETS,
  buildNonEmptySubsets,
  buildDomainSummaries,
};
