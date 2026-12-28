'use strict';

const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ROOT_DIR, VERSION_INFO, RUNNING_ON_CLOUD } = require('../config');
const { createRateLimiter } = require('../middleware/security');
const { getCacheStats } = require('../services/cache');
const { streamMetrics, checkDiskSpaceBytes } = require('../services/streamHealth');
const { TEMP_DOWNLOADS_DIR } = require('../config');
const { getActiveDownloadCount } = require('../services/playlistJobs');
const {
  getState,
  updateYtDlp,
  canRunManualUpdate,
  markManualUpdateSucceeded,
} = require('../services/ytdlp');
const { readUserData, saveUserData, archiveSession } = require('../store/userData');

function versionParts(v) {
  const m = String(v || '').match(/^\s*v?(\d+(?:\.\d+)*)/);
  return m ? m[1].split('.').map(Number) : null;
}

function isOlderVersion(client, server) {
  const a = versionParts(client);
  const b = versionParts(server);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x < y;
  }
  return false;
}

function getLocalNetworkAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        addresses.push(iface.address);
      }
    }
  }
  return addresses;
}

const RELEASES_URL = 'https://github.com/ramchandaninikhil17-web/musiccc/releases';

function createSystemRouter({ getActivePort }) {
  const router = express.Router();
  const updateLimiter = createRateLimiter({ windowMs: 60000, max: 10, name: 'update-ytdlp' });

  router.get('/health', (req, res) => {
    res.status(200).json({
      status: 'ok',
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      service: 'musicflow-api',
    });
  });

  router.get('/api/health', (req, res) => {
    const ytdlp = getState();
    const mem = process.memoryUsage();
    res.status(200).json({
      app: 'musicflow',
      status: 'ok',
      version: VERSION_INFO.version,
      port: getActivePort(),
      pid: process.pid,
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      ytDlpReady: ytdlp.ytDlpResolved,
      videoDownload: true,
      ytDlpVersion: ytdlp.ytDlpVersion,
      ytDlpUpdating: ytdlp.ytDlpUpdating,
      memoryRssMb: Math.round((mem.rss / 1048576) * 10) / 10,
      activeDownloads: getActiveDownloadCount(),
      freeDiskBytes: checkDiskSpaceBytes(TEMP_DOWNLOADS_DIR),
      cache: getCacheStats(),
      streams: streamMetrics.snapshot(),
    });
  });

  router.get('/api/stream-health', (req, res) => {
    res.status(200).json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      cache: getCacheStats(),
      streams: streamMetrics.snapshot(),
    });
  });

  router.get('/api/version', (req, res) => {
    res.json({
      version: VERSION_INFO.version,
      semver: VERSION_INFO.semver,
      versionCode: VERSION_INFO.versionCode,
      buildDate: VERSION_INFO.buildDate,
    });
  });

  router.get('/api/app-version', (req, res) => {
    const hasApk = fs.existsSync(path.join(ROOT_DIR, 'MusicFlow.apk'));
    res.json({
      version: VERSION_INFO.version,
      versionCode: VERSION_INFO.versionCode,
      buildDate: VERSION_INFO.buildDate,
      apkAvailable: hasApk,
      apkUrl: hasApk ? '/MusicFlow.apk' : null,
      releasesUrl: RELEASES_URL,
      engine: 'Dual-Buffer Web & Local API',
    });
  });

  router.get('/api/check-update', (req, res) => {
    const clientVersion = String(req.query.v || '').slice(0, 64);
    const apkPath = path.join(ROOT_DIR, 'MusicFlow.apk');
    let hasApk = false;
    let apkSize = 0;
    try {
      const stat = fs.statSync(apkPath);
      hasApk = true;
      apkSize = stat.size;
    } catch {}

    res.json({
      version: VERSION_INFO.version,
      versionCode: VERSION_INFO.versionCode,
      buildDate: VERSION_INFO.buildDate,
      hasUpdate: !!clientVersion && isOlderVersion(clientVersion, VERSION_INFO.version),
      apkAvailable: hasApk,
      apkSize,
      apkUrl: hasApk ? '/MusicFlow.apk' : null,
      releasesUrl: RELEASES_URL,
      releaseNotes: [
        'Dual-buffer preloading and configurable 0-10s crossfade',
        '10-band Web Audio equalizer with stereo balance & mono accessibility toggle',
        'Synced LRC lyrics via LRCLIB with tap-to-seek',
        'Single-track audio/video downloads & async playlist ZIP archives',
        'Hardened Host-header guard, CORS allow-list, SSRF checks & optional PIN auth',
        'Corrupt userData.json auto-quarantine and backup recovery',
      ],
    });
  });

  router.get('/MusicFlow.apk', (req, res) => {
    const apkPath = path.join(ROOT_DIR, 'MusicFlow.apk');
    if (fs.existsSync(apkPath)) {
      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', 'attachment; filename="MusicFlow.apk"');
      return res.sendFile(apkPath);
    }
    res.status(404).json({
      error: 'MusicFlow.apk is not hosted on this server. Download releases from GitHub Releases.',
      releasesUrl: RELEASES_URL,
    });
  });

  router.get('/api/download-apk', (req, res) => {
    if (fs.existsSync(path.join(ROOT_DIR, 'MusicFlow.apk'))) {
      return res.redirect('/MusicFlow.apk');
    }
    res.redirect(RELEASES_URL);
  });

  router.post('/api/update-ytdlp', updateLimiter, async (req, res) => {
    const check = canRunManualUpdate();
    if (!check.allowed) {
      return res.status(check.status).json({ ok: false, error: check.error });
    }
    const result = await updateYtDlp();
    if (result.inProgress) {
      return res.status(409).json({ ok: false, error: result.error });
    }
    if (result.ok) {
      markManualUpdateSucceeded();
    }
    res.status(result.ok ? 200 : 500).json(result);
  });

  router.get('/api/user-data', async (req, res) => {
    try {
      const parsed = await readUserData();
      res.json(parsed);
    } catch (err) {
      console.error('[UserData Get Error]', err.message);
      res.status(500).json({ error: 'Stored user data could not be read' });
    }
  });

  router.post('/api/user-data', async (req, res) => {
    const patch = req.body;
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return res.status(400).json({ error: 'Body must be a JSON object' });
    }
    try {
      const lastSaved = await saveUserData(patch);
      res.json({ success: true, lastSaved });
    } catch (err) {
      console.error('[UserData Save Error]', err.message);
      res.status(500).json({ error: 'Failed to save data' });
    }
  });

  router.post('/api/archive-session', async (req, res) => {
    const sessionData = req.body;
    if (!sessionData || typeof sessionData !== 'object' || Array.isArray(sessionData)) {
      return res.status(400).json({ error: 'Body must be a JSON object' });
    }
    try {
      const archiveFile = await archiveSession(sessionData);
      res.json({ success: true, archiveFile });
    } catch (err) {
      console.error('[Archive Session Error]', err.message);
      res.status(500).json({ error: 'Failed to archive session' });
    }
  });

  router.get('/api/network-info', (req, res) => {
    const isCloud = RUNNING_ON_CLOUD;
    const rawHost = String(req.headers.host || '').replace(/[^a-z0-9.:-]/gi, '');
    const cloudUrl =
      process.env.RENDER_EXTERNAL_URL ||
      process.env.RAILWAY_STATIC_URL ||
      (isCloud && rawHost ? `https://${rawHost}` : null);

    const ips = getLocalNetworkAddresses();
    const livePort = getActivePort();
    res.json({
      port: livePort,
      isCloud,
      cloudUrl: cloudUrl || null,
      localUrl: `http://localhost:${livePort}`,
      ips,
      networkUrls: ips.map((ip) => `http://${ip}:${livePort}`),
      primaryNetworkUrl:
        isCloud && cloudUrl
          ? cloudUrl
          : ips.length > 0
            ? `http://${ips[0]}:${livePort}`
            : `http://localhost:${livePort}`,
    });
  });

  return router;
}

module.exports = { createSystemRouter, isOlderVersion, versionParts };
