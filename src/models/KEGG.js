'use strict';

const { getWheatDb, getOrCreateModel } = require('../db');
const { KEGGSchema } = require('./schemas');

function getKEGGModel(species, db = getWheatDb()) {
  const map = {
    aestivum: 'kegg_aestivums',
    turgidum: 'kegg_turgidums',
    tindica: 'kegg_tindicas',
  };
  const collection = map[species];
  return collection ? getOrCreateModel(db, collection, KEGGSchema) : null;
}

module.exports = {
  get aestivum() {
    return getKEGGModel('aestivum');
  },
  get turgidum() {
    return getKEGGModel('turgidum');
  },
  get tindica() {
    return getKEGGModel('tindica');
  },
  getKEGGModel,
  KEGGSchema,
};
