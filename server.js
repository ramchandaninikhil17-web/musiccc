'use strict';

const express = require('express');
const fs = require('fs');
const http = require('http');
const path = require('path');

const {
  ROOT_DIR,
  VERSION_INFO,
  INITIAL_PORT,
  HOST,
  RUNNING_ON_CLOUD,
  ensureDir,
  RUNTIME_FILE,
} = require('./lib/config');
const {
  hostGuardMiddleware,
  corsMiddleware,
  pinAuthMiddleware,
} = require('./lib/middleware/security');
const {
  whenYtDlpReady,
  getYtDlpVersion,
  setYtDlpVersion,
  maybeAutoUpdateYtDlp,
} = require('./lib/services/ytdlp');
const { createSystemRouter } = require('./lib/routes/system');
const { createSearchRouter } = require('./lib/routes/search');
const { createMediaRouter } = require('./lib/routes/media');
const { createAiRouter } = require('./lib/routes/ai');

process.on('uncaughtException', (err) => {
  if (err && (err.code === 'EPIPE' || err.code === 'ECONNRESET')) {
    return;
  }
  console.error('[Uncaught Exception]', err && err.stack ? err.stack : err);
  if (process.env.NODE_ENV === 'production') {
    process.exit(1);
  }
});

process.on('unhandledRejection', (reason) => {
  console.error('[Unhandled Rejection]', reason);
});

let activePort = INITIAL_PORT;

function publishRuntimeInfo(port) {
  try {
    ensureDir(path.dirname(RUNTIME_FILE));
    fs.writeFileSync(
      RUNTIME_FILE,
      JSON.stringify(
        {
          app: 'musicflow',
          port,
          pid: process.pid,
          url: `http://localhost:${port}`,
          startedAt: new Date().toISOString(),
        },
        null,
        2
      )
    );
  } catch (e) {
    console.warn('[MusicFlow] ⚠️ Could not write runtime info:', e.message);
  }
}

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (RUNNING_ON_CLOUD) {
    app.set('trust proxy', 1);
  }
  app.use('/health', hostGuardMiddleware);
  app.use('/api', hostGuardMiddleware);
  app.use('/MusicFlow.apk', hostGuardMiddleware);
  app.use(corsMiddleware);
  app.use('/api', pinAuthMiddleware);
  app.use(express.json({ limit: '2mb' }));
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request payload too large' });
    }
    if (err && (err instanceof SyntaxError || err.type === 'entity.parse.failed') && err.status === 400) {
      return res.status(400).json({ error: 'Invalid JSON request body' });
    }
    next(err);
  });

  // Mount system router before static middleware so /MusicFlow.apk always serves
  // the canonical root APK with explicit headers and hostGuardMiddleware protection.
  app.use(createSystemRouter({ getActivePort: () => activePort }));
  app.use(express.static(path.join(ROOT_DIR, 'public'), { etag: false, maxAge: 0 }));

  app.use(createSearchRouter());
  app.use(createMediaRouter());
  app.use(createAiRouter());

  app.use('/api', (req, res) => {
    res.status(404).json({ error: `Unknown API endpoint: ${req.method} /api${req.path}` });
  });

  app.get('*', (req, res) => {
    if (/\.[a-z0-9]{1,8}$/i.test(req.path) && !/\.html?$/i.test(req.path)) {
      return res.status(404).type('text/plain').send('Not found');
    }
    res.sendFile(path.join(ROOT_DIR, 'public', 'index.html'));
  });

  return app;
}

const app = createApp();

function startServer(port = INITIAL_PORT, maxTries = 10, bindHost = HOST) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE' && maxTries > 0) {
        console.warn(`[MusicFlow] ⚠️ Port ${port} in use. Trying fallback port ${port + 1}...`);
        return startServer(port + 1, maxTries - 1, bindHost).then(resolve, reject);
      }
      console.error('[MusicFlow Server Error]', err.message);
      reject(err);
    });

    server.listen(port, bindHost, () => {
      const addr = server.address();
      activePort = typeof addr === 'object' && addr ? addr.port : port;
      publishRuntimeInfo(activePort);
      const cleanupRuntime = () => {
        try {
          if (fs.existsSync(RUNTIME_FILE)) {
            const cur = JSON.parse(fs.readFileSync(RUNTIME_FILE, 'utf8'));
            if (cur && cur.pid === process.pid) fs.unlinkSync(RUNTIME_FILE);
          }
        } catch {}
      };
      const shutdown = () => {
        cleanupRuntime();
        server.close(() => process.exit(0));
        const force = setTimeout(() => process.exit(0), 3000);
        if (force.unref) force.unref();
      };
      process.once('SIGTERM', shutdown);
      process.once('SIGINT', shutdown);
      console.log('\n============================================================');
      console.log(`  🎵  MusicFlow v${VERSION_INFO.version} — High-Performance Music Engine`);
      console.log('============================================================');
      console.log(`  💻  Local Desktop App:       http://localhost:${activePort}`);
      console.log(`  🌐  Network Host:            http://${bindHost}:${activePort}`);
      console.log('============================================================\n');

      whenYtDlpReady()
        .then(() => {
          getYtDlpVersion().then((v) => { if (v) setYtDlpVersion(v); }).catch(() => {});
          const t = setTimeout(maybeAutoUpdateYtDlp, 8000);
          if (t.unref) t.unref();
        })
        .catch(() => {});

      resolve({ server, port: activePort });
    });
  });
}

if (require.main === module) {
  startServer().catch(() => process.exit(1));
}

module.exports = { app, createApp, startServer, getActivePort: () => activePort };
