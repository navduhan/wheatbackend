'use strict';

const { getWheatDb, getOrCreateModel } = require('../db');
const { InterproSchema } = require('./schemas');

function getInterproModel(species, db = getWheatDb()) {
  const map = {
    aestivum: 'interpro_aestivums',
    turgidum: 'interpro_turgidums',
    tindica: 'interpro_tindicas',
  };
  const collection = map[species];
  return collection ? getOrCreateModel(db, collection, InterproSchema) : null;
}

module.exports = {
  get aestivum() {
    return getInterproModel('aestivum');
  },
  get turgidum() {
    return getInterproModel('turgidum');
  },
  get tindica() {
    return getInterproModel('tindica');
  },
  getInterproModel,
  InterproSchema,
};
