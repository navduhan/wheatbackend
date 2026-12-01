'use strict';

const mongoose = require('mongoose');

const { Mixed } = mongoose.Schema.Types;

const SCHEMA_OPTIONS = Object.freeze({
  strict: false,
  strictQuery: false,
  versionKey: false,
});

const GOSchema = new mongoose.Schema(
  {
    gene: { type: String },
    term: { type: String },
    description: { type: String },
    definition: { type: String },
    evidence: { type: String },
    ontology: { type: String },
  },
  SCHEMA_OPTIONS
);

const KEGGSchema = new mongoose.Schema(
  {
    gene: { type: String },
    pathway: { type: String },
    description: { type: String },
  },
  SCHEMA_OPTIONS
);

const InterproSchema = new mongoose.Schema(
  {
    gene: { type: String },
    length: { type: Number },
    interpro_id: { type: String },
    sourcedb: { type: String },
    domain: { type: String },
    domain_description: { type: String },
    score: { type: Number },
  },
  SCHEMA_OPTIONS
);

const LocalSchema = new mongoose.Schema(
  {
    gene: { type: String },
    location: { type: String },
  },
  SCHEMA_OPTIONS
);

const TFSchema = new mongoose.Schema(
  {
    gene: { type: String },
    tf_family: { type: String },
  },
  SCHEMA_OPTIONS
);

const EffectorSchema = new mongoose.Schema(
  {
    gene: { type: String },
    length: { type: Number },
    description: { type: String },
    type: { type: String },
  },
  SCHEMA_OPTIONS
);

const PpiReferenceSchema = new mongoose.Schema(
  {
    ProteinA: { type: Mixed },
    ProteinB: { type: Mixed },
    Method: { type: String },
    Type: { type: String },
    Confidence: { type: Mixed },
    PMID: { type: Mixed },
  },
  SCHEMA_OPTIONS
);

const InterologBlastSchema = new mongoose.Schema(
  {
    qseqid: { type: String },
    sseqid: { type: Mixed },
    pident: { type: Number },
    evalue: { type: Number },
    qcovs: { type: Number },
    intdb: { type: String },
  },
  SCHEMA_OPTIONS
);

const DomainInteractionSchema = new mongoose.Schema(
  {
    Host_Protein: { type: String },
    Pathogen_Protein: { type: String },
    ProteinA: { type: Mixed },
    ProteinB: { type: Mixed },
    DomainA_name: { type: String },
    DomainA_interpro: { type: String },
    DomainB_name: { type: String },
    DomainB_interpro: { type: String },
    DomianA_name: { type: String },
    DomianA_interpro: { type: String },
    DomianB_name: { type: String },
    DomianB_interpro: { type: String },
    intdb: { type: String },
    Score: { type: Number },
    score: { type: Number },
  },
  SCHEMA_OPTIONS
);

const DomainSummarySchema = new mongoose.Schema(
  {
    _id: { type: String },
    species: { type: String },
    dbs: [{ type: String }],
    total: { type: Number },
    hostcount: { type: Number },
    pathogencount: { type: Number },
    perDbTotals: { type: Mixed },
    updatedAt: { type: Date },
  },
  SCHEMA_OPTIONS
);

const JobResultSchema = new mongoose.Schema(
  {
    Host_Protein: { type: String },
    Pathogen_Protein: { type: String },
    Host_Species: { type: String },
    ProteinA: { type: Mixed },
    ProteinB: { type: Mixed },
    intdb_x: { type: String },
    intdb: { type: String },
    Method: { type: String },
    Type: { type: String },
    Confidence: { type: String },
    PMID: { type: String },
    DomainA_name: { type: String },
    DomainA_interpro: { type: String },
    DomainB_name: { type: String },
    DomainB_interpro: { type: String },
    Score: { type: Number },
    score: { type: Number },
    result: { type: Mixed },
  },
  SCHEMA_OPTIONS
);

module.exports = {
  SCHEMA_OPTIONS,
  GOSchema,
  KEGGSchema,
  InterproSchema,
  LocalSchema,
  TFSchema,
  EffectorSchema,
  PpiReferenceSchema,
  InterologBlastSchema,
  DomainInteractionSchema,
  DomainSummarySchema,
  JobResultSchema,
};
