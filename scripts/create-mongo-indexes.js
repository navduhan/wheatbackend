'use strict';

require('dotenv').config();
const mongoose = require('mongoose');
const { connectDB, getWheatDb } = require('../src/db');
const { INTEROLOG_DBS, DOMAIN_DBS } = require('../src/utils/normalize');

const INDEX_SPECS = Object.freeze([
  // GO annotations
  ...['go_aestivums', 'go_turgidums', 'go_tindicas'].map((collection) => ({
    collection,
    indexes: [{ gene: 1 }, { term: 1 }, { ontology: 1 }],
  })),

  // KEGG annotations
  ...['kegg_aestivums', 'kegg_turgidums', 'kegg_tindicas'].map((collection) => ({
    collection,
    indexes: [{ gene: 1 }, { pathway: 1 }],
  })),

  // InterPro annotations (includes length + gene compound index for fast length range lookup)
  ...['interpro_aestivums', 'interpro_turgidums', 'interpro_tindicas'].map((collection) => ({
    collection,
    indexes: [{ gene: 1 }, { length: 1, gene: 1 }, { interpro_id: 1 }],
  })),

  // Subcellular localization annotations
  ...['local_aestivums', 'local_turgidums', 'local_tindicas'].map((collection) => ({
    collection,
    indexes: [{ gene: 1 }, { location: 1 }],
  })),

  // Transcription factor annotations
  ...['tf_aestivums', 'tf_turgidums'].map((collection) => ({
    collection,
    indexes: [{ gene: 1 }, { tf_family: 1 }],
  })),

  // Effector / secretory annotations
  {
    collection: 'effector_tindicas',
    indexes: [{ gene: 1 }, { type: 1 }, { length: 1, gene: 1 }],
  },

  // 7 Reference PPI collections (forward & reverse compound B-tree indexes)
  ...INTEROLOG_DBS.map((dbName) => ({
    collection: `${dbName}s`,
    indexes: [
      { ProteinA: 1, ProteinB: 1 },
      { ProteinB: 1, ProteinA: 1 },
    ],
  })),

  // 3 Interolog BLAST collections
  ...['interolog_aestivums', 'interolog_turgidums', 'interolog_tindicas'].map((collection) => ({
    collection,
    indexes: [
      { intdb: 1, qseqid: 1 },
      { intdb: 1, sseqid: 1 },
      { intdb: 1, pident: -1, qcovs: -1, evalue: 1 },
    ],
  })),

  // 6 Domain interaction collections (compound Host+Pathogen serves Host prefix & Consensus intersection; single Pathogen keeps RAM lean)
  ...DOMAIN_DBS.flatMap((domName) =>
    ['aestivums', 'turgidums'].map((sp) => ({
      collection: `domain_${domName}_${sp}`,
      indexes: [
        { Host_Protein: 1, Pathogen_Protein: 1 },
        { Pathogen_Protein: 1 },
      ],
    }))
  ),
]);

async function ensureIndexes(wheatDb = getWheatDb(), { createMissingCollections = false, logger = console } = {}) {
  const nativeDb = wheatDb.db || wheatDb;
  let existingNames = null;

  if (!createMissingCollections && typeof nativeDb.listCollections === 'function') {
    const cols = await nativeDb.listCollections({}, { nameOnly: true }).toArray();
    existingNames = new Set(cols.map((c) => c.name));
  }

  const summary = {
    created: 0,
    skippedMissing: 0,
    collectionsProcessed: 0,
  };

  for (const spec of INDEX_SPECS) {
    if (existingNames && !existingNames.has(spec.collection)) {
      summary.skippedMissing += 1;
      logger.log(`[db:indexes] Skipping absent collection: ${spec.collection}`);
      continue;
    }

    const col = nativeDb.collection(spec.collection);
    for (const keySpec of spec.indexes) {
      await col.createIndex(keySpec);
      summary.created += 1;
    }
    summary.collectionsProcessed += 1;
    logger.log(`[db:indexes] Verified ${spec.indexes.length} index(es) on ${spec.collection}`);
  }

  return summary;
}

async function main() {
  const forceAll = process.argv.includes('--all');
  try {
    await connectDB();
    const wheatDb = getWheatDb();
    const result = await ensureIndexes(wheatDb, { createMissingCollections: forceAll });
    console.log(
      `[db:indexes] Done: ${result.created} indexes verified across ${result.collectionsProcessed} collections (${result.skippedMissing} absent collections skipped).`
    );
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[db:indexes] Error:', err);
    process.exit(1);
  });
}

module.exports = {
  INDEX_SPECS,
  ensureIndexes,
};
