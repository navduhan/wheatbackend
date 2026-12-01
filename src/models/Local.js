'use strict';

const { getWheatDb, getOrCreateModel } = require('../db');
const { LocalSchema } = require('./schemas');

function getLocalModel(species, db = getWheatDb()) {
  const map = {
    aestivum: 'local_aestivums',
    turgidum: 'local_turgidums',
    tindica: 'local_tindicas',
  };
  const collection = map[species];
  return collection ? getOrCreateModel(db, collection, LocalSchema) : null;
}

module.exports = {
  get aestivum() {
    return getLocalModel('aestivum');
  },
  get turgidum() {
    return getLocalModel('turgidum');
  },
  get tindica() {
    return getLocalModel('tindica');
  },
  getLocalModel,
  LocalSchema,
};
