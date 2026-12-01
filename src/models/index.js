'use strict';

const { getWheatDb, getResultsDb, getOrCreateModel } = require('../db');
const { INTEROLOG_DB_SET, DOMAIN_DB_SET, toSpeciesPlural } = require('../utils/normalize');
const schemas = require('./schemas');
const GO = require('./GO');
const KEGG = require('./KEGG');
const Interpro = require('./Interpro');
const Local = require('./Local');
const TF = require('./TF');
const Effector = require('./Effector');

const BASE_RESULT_FILTER = Object.freeze({
  result: { $ne: 'no results' },
  Host_Protein: { $exists: true, $nin: [null, ''] },
});

function getAnnotationModel(annotationType, canonicalSpecies, wheatDb = getWheatDb()) {
  switch (annotationType) {
    case 'go':
      return GO.getGOModel(canonicalSpecies, wheatDb);
    case 'kegg':
      return KEGG.getKEGGModel(canonicalSpecies, wheatDb);
    case 'interpro':
      return Interpro.getInterproModel(canonicalSpecies, wheatDb);
    case 'local':
      return Local.getLocalModel(canonicalSpecies, wheatDb);
    case 'tf':
      return TF.getTFModel(canonicalSpecies, wheatDb);
    case 'effector':
      return Effector.getEffectorModel(canonicalSpecies, wheatDb);
    default:
      return null;
  }
}

function getInterologBlastModel(species, wheatDb = getWheatDb()) {
  const plural = toSpeciesPlural(species);
  if (!plural) return null;
  const collectionName = `interolog_${plural}`;
  return getOrCreateModel(wheatDb, collectionName, schemas.InterologBlastSchema);
}

function getPpiReferenceModel(intdb, wheatDb = getWheatDb()) {
  const cleaned = String(intdb || '').toLowerCase().trim();
  const base = cleaned.endsWith('s') && INTEROLOG_DB_SET.has(cleaned.slice(0, -1))
    ? cleaned.slice(0, -1)
    : cleaned;
  if (!INTEROLOG_DB_SET.has(base)) return null;
  const collectionName = `${base}s`;
  return getOrCreateModel(wheatDb, collectionName, schemas.PpiReferenceSchema);
}

function getDomainModel(domdb, species, wheatDb = getWheatDb()) {
  const dbKey = String(domdb || '').toLowerCase().trim();
  const plural = toSpeciesPlural(species);
  if (!DOMAIN_DB_SET.has(dbKey)) return null;
  if (plural !== 'aestivums' && plural !== 'turgidums') return null;
  const collectionName = `domain_${dbKey}_${plural}`;
  return getOrCreateModel(wheatDb, collectionName, schemas.DomainInteractionSchema);
}

function getDomainSummaryModel(wheatDb = getWheatDb()) {
  return getOrCreateModel(wheatDb, 'domain_summaries', schemas.DomainSummarySchema);
}

function getJobResultModel(resultId, resultsDb = getResultsDb()) {
  return getOrCreateModel(resultsDb, resultId, schemas.JobResultSchema);
}

module.exports = {
  ...schemas,
  BASE_RESULT_FILTER,
  GO,
  KEGG,
  Interpro,
  Local,
  TF,
  Effector,
  getAnnotationModel,
  getInterologBlastModel,
  getPpiReferenceModel,
  getDomainModel,
  getDomainSummaryModel,
  getJobResultModel,
};
