'use strict';

require('dotenv').config();
const { connectDB, connection } = require('./src/db');
const { createApp } = require('./src/app');

const app = createApp();
const apiPort = Number(process.env.PORT) || 3715;

if (require.main === module) {
  connection.on('error', (err) => {
    console.error('[wheatbackend] MongoDB connection error:', err.message);
  });

  connectDB()
    .then(() => {
      console.log('[wheatbackend] MongoDB connected');
      app.listen(apiPort, () => {
        console.log(`[wheatbackend] Server running on port ${apiPort}`);
      });
    })
    .catch((err) => {
      console.error('[wheatbackend] Failed to connect to MongoDB:', err.message);
      process.exit(1);
    });
}

module.exports = {
  app,
  createApp,
  connectDB,
};
