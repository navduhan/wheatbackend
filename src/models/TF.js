'use strict';

const { getWheatDb, getOrCreateModel } = require('../db');
const { TFSchema } = require('./schemas');

function getTFModel(species, db = getWheatDb()) {
  const map = {
    aestivum: 'tf_aestivums',
    turgidum: 'tf_turgidums',
  };
  const collection = map[species];
  return collection ? getOrCreateModel(db, collection, TFSchema) : null;
}

module.exports = {
  get aestivum() {
    return getTFModel('aestivum');
  },
  get turgidum() {
    return getTFModel('turgidum');
  },
  getTFModel,
  TFSchema,
};
