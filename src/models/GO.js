'use strict';

const { getWheatDb, getOrCreateModel } = require('../db');
const { GOSchema } = require('./schemas');

function getGOModel(species, db = getWheatDb()) {
  const map = {
    aestivum: 'go_aestivums',
    turgidum: 'go_turgidums',
    tindica: 'go_tindicas',
  };
  const collection = map[species];
  return collection ? getOrCreateModel(db, collection, GOSchema) : null;
}

module.exports = {
  get aestivum() {
    return getGOModel('aestivum');
  },
  get turgidum() {
    return getGOModel('turgidum');
  },
  get tindica() {
    return getGOModel('tindica');
  },
  getGOModel,
  GOSchema,
};
