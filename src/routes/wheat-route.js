'use strict';

const express = require('express');
const { getWheatDb, getResultsDb } = require('../db');
const { streamCsvAttachment } = require('../utils/csv');
const {
  queryAnnotation,
  getAnnotationExportSource,
} = require('../services/annotationService');
const {
  queryDomainResults,
  queryDomainNetwork,
  prepareDomainDownload,
} = require('../services/domainService');
const { runPpiJob } = require('../services/ppiService');
const {
  queryJobResults,
  queryJobNetwork,
  prepareJobDownload,
} = require('../services/resultService');

function asyncHandler(fn) {
  return function wrappedRouteHandler(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function isCsvFormat(query = {}) {
  return String(query.format || '').toLowerCase().trim() === 'csv';
}

function createWheatRouter(deps = {}) {
  const router = express.Router();
  const resolveWheatDb = () => deps.wheatDb || getWheatDb();
  const resolveResultsDb = () => deps.resultsDb || getResultsDb();

  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'wheatbackend' });
  });

  // Annotation endpoints
  const annotationRouteMap = [
    { path: '/go', type: 'go' },
    { path: '/kegg', type: 'kegg' },
    { path: '/pathway', type: 'kegg' },
    { path: '/interpro', type: 'interpro' },
    { path: '/local', type: 'local' },
    { path: '/tf', type: 'tf' },
    { path: '/effector', type: 'effector' },
    { path: '/virulence', type: 'effector' },
  ];

  for (const { path, type } of annotationRouteMap) {
    router.get(
      path,
      asyncHandler(async (req, res) => {
        const wheatDb = resolveWheatDb();
        if (isCsvFormat(req.query)) {
          const { columns, source, filename } = await getAnnotationExportSource(type, req.query, {
            wheatDb,
            maxRows: 50000,
          });
          await streamCsvAttachment({
            req,
            res,
            filename,
            columns,
            source,
            maxRows: 50000,
          });
          return;
        }

        const result = await queryAnnotation(type, req.query, { wheatDb });
        res.json(result);
      })
    );
  }

  // Pure Node.js Interolog, Consensus, Domain & 2-Host Comparison PPI endpoint
  router.post(
    '/ppi',
    asyncHandler(async (req, res) => {
      const { resultId } = await runPpiJob(req.body || {}, {
        wheatDb: resolveWheatDb(),
        resultsDb: resolveResultsDb(),
      });
      res.json(resultId);
    })
  );

  // Paginated multi-DB Domain results
  const handleDomainResults = asyncHandler(async (req, res) => {
    const params = req.method === 'POST' ? { ...req.query, ...(req.body || {}) } : req.query;
    const response = await queryDomainResults(params, {
      wheatDb: resolveWheatDb(),
    });
    res.json(response);
  });

  router.post('/domain_results', handleDomainResults);
  router.get('/domain_results', handleDomainResults);

  // Paginated Job results (kbunt_results)
  router.get(
    '/results',
    asyncHandler(async (req, res) => {
      const response = await queryJobResults(req.query, {
        resultsDb: resolveResultsDb(),
      });
      res.json(response);
    })
  );

  // Cytoscape Network endpoint (supports both job results and domain mode)
  router.get(
    '/network',
    asyncHandler(async (req, res) => {
      const category = String(req.query.category || '').toLowerCase().trim();
      const isDomainMode =
        category === 'domain' ||
        (!req.query.results && Boolean(req.query.species || req.query.intdb || req.query.domdb));

      if (isDomainMode) {
        const response = await queryDomainNetwork(req.query, {
          wheatDb: resolveWheatDb(),
        });
        res.json(response);
        return;
      }

      const response = await queryJobNetwork(req.query, {
        resultsDb: resolveResultsDb(),
      });
      res.json(response);
    })
  );

  // Job results download (JSON or streaming CSV)
  router.get(
    '/download',
    asyncHandler(async (req, res) => {
      const prepared = await prepareJobDownload(req.query, {
        resultsDb: resolveResultsDb(),
      });

      if (isCsvFormat(req.query)) {
        await streamCsvAttachment({
          req,
          res,
          filename: prepared.filename,
          columns: prepared.columns,
          source: prepared.source,
          maxRows: Number.MAX_SAFE_INTEGER,
        });
        return;
      }

      const results = await prepared.fetchAll();
      res.json({ results });
    })
  );

  // Domain interactions download (JSON or streaming CSV, capped at 100,000 rows)
  router.get(
    '/domain_download',
    asyncHandler(async (req, res) => {
      const prepared = await prepareDomainDownload(req.query, {
        wheatDb: resolveWheatDb(),
        maxRows: 100000,
      });

      if (isCsvFormat(req.query)) {
        await streamCsvAttachment({
          req,
          res,
          filename: prepared.filename,
          columns: prepared.columns,
          source: prepared.source,
          maxRows: 100000,
        });
        return;
      }

      const results = [];
      for await (const row of prepared.source) {
        results.push(row);
      }
      res.json({ results });
    })
  );

  return router;
}

const defaultRouter = createWheatRouter();
defaultRouter.createWheatRouter = createWheatRouter;

module.exports = defaultRouter;
