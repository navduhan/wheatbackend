'use strict';

const { getWheatDb, getOrCreateModel } = require('../db');
const { EffectorSchema } = require('./schemas');

function getEffectorModel(species = 'tindica', db = getWheatDb()) {
  if (species !== 'tindica') return null;
  return getOrCreateModel(db, 'effector_tindicas', EffectorSchema);
}

module.exports = {
  get tindica() {
    return getEffectorModel('tindica');
  },
  getEffectorModel,
  EffectorSchema,
};
