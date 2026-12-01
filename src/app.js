'use strict';

const express = require('express');
const cors = require('cors');
const { createWheatRouter } = require('./routes/wheat-route');

function createApp(deps = {}) {
  const app = express();
  app.disable('x-powered-by');

  app.use(cors());
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));
  app.use(express.json({ limit: '10mb' }));

  const apiRouter = createWheatRouter(deps);

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'wheatbackend' });
  });

  // Mount at both /api and /wheatbackend/api for direct and reverse-proxied callers
  app.use('/api', apiRouter);
  app.use('/wheatbackend/api', apiRouter);

  // Express 4 error middleware
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = Number(err.statusCode || err.status) || 500;
    if (status >= 500 && process.env.NODE_ENV !== 'test') {
      console.error('[wheatbackend] Unhandled error:', err);
    }
    if (res.headersSent) {
      res.end();
      return;
    }
    res.status(status).json({
      error: err.message || 'Internal server error',
    });
  });

  return app;
}

module.exports = {
  createApp,
};
