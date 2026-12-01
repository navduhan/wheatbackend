'use strict';

require('dotenv').config();
const mongoose = require('mongoose');

const DEFAULT_MONGODB_URI = 'mongodb://127.0.0.1:27017/wheatbackend';
const WHEAT_DB_NAME = process.env.WHEAT_DB_NAME || 'wheatbackend';
const RESULTS_DB_NAME = process.env.RESULTS_DB_NAME || 'kbunt_results';
const MAX_DYNAMIC_RESULT_MODELS = 500;

const SAFE_COLLECTION_RE = /^[A-Za-z0-9_]+$/;
const RESULT_COLLECTION_RE = /^kbunt[A-Za-z0-9_]*results$/;

function getMongoUri() {
  return process.env.MONGODB_URI || process.env.MONGO_URI || DEFAULT_MONGODB_URI;
}

let connectPromise = null;

/**
 * Connect to MongoDB idempotently using Mongoose 8.
 */
async function connectDB(uri = getMongoUri()) {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }
  if (connectPromise) {
    return connectPromise;
  }
  mongoose.set('strictQuery', false);
  connectPromise = mongoose
    .connect(uri, {
      maxPoolSize: Number(process.env.MONGO_MAX_POOL_SIZE) || 25,
      serverSelectionTimeoutMS: Number(process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS) || 10000,
    })
    .then(() => mongoose.connection)
    .finally(() => {
      connectPromise = null;
    });
  return connectPromise;
}

function getWheatDb(conn = mongoose.connection) {
  if (typeof conn.useDb === 'function') {
    return conn.useDb(WHEAT_DB_NAME, { useCache: true });
  }
  return conn;
}

function getResultsDb(conn = mongoose.connection) {
  if (typeof conn.useDb === 'function') {
    return conn.useDb(RESULTS_DB_NAME, { useCache: true });
  }
  return conn;
}

function isSafeCollectionName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 120 && SAFE_COLLECTION_RE.test(name);
}

function isValidResultId(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 120 && RESULT_COLLECTION_RE.test(name);
}

/**
 * Safe, idempotent Mongoose 8 model getter/creator.
 * Always binds exact `collectionName` as 3rd arg to prevent pluralization mangling,
 * and evicts old temporary `kbunt*results` models if cache exceeds MAX_DYNAMIC_RESULT_MODELS.
 */
function getOrCreateModel(db, collectionName, schema) {
  if (!isSafeCollectionName(collectionName)) {
    throw new Error(`Invalid collection name: "${String(collectionName)}"`);
  }
  if (db.models && db.models[collectionName]) {
    return db.models[collectionName];
  }

  // Bound dynamic kbunt*results model cache size over multi-month uptimes
  if (db.models && RESULT_COLLECTION_RE.test(collectionName)) {
    const existingKeys = Object.keys(db.models).filter((k) => RESULT_COLLECTION_RE.test(k));
    if (existingKeys.length >= MAX_DYNAMIC_RESULT_MODELS && typeof db.deleteModel === 'function') {
      const evictCount = existingKeys.length - MAX_DYNAMIC_RESULT_MODELS + 1;
      for (let i = 0; i < evictCount; i += 1) {
        try {
          db.deleteModel(existingKeys[i]);
        } catch {
          // Ignore if already deleted
        }
      }
    }
  }

  return db.model(collectionName, schema, collectionName);
}

module.exports = {
  DEFAULT_MONGODB_URI,
  WHEAT_DB_NAME,
  RESULTS_DB_NAME,
  getMongoUri,
  connectDB,
  getWheatDb,
  getResultsDb,
  isSafeCollectionName,
  isValidResultId,
  getOrCreateModel,
  connection: mongoose.connection,
};
