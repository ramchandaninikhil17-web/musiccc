'use strict';

const cors = require('cors');
const crypto = require('crypto');
const dns = require('dns');
const https = require('https');
const net = require('net');
const { RUNNING_ON_CLOUD, MAX_SEARCH_LENGTH } = require('../config');

const splitEnvList = (v) =>
  String(v || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

const EXTRA_ORIGINS = splitEnvList(process.env.MUSICFLOW_ALLOWED_ORIGINS);
const EXTRA_HOSTS = splitEnvList(process.env.MUSICFLOW_ALLOWED_HOSTS);

function hostnameOf(hostHeader) {
  const h = String(hostHeader || '').trim().toLowerCase();
  if (!h) return '';
  if (h.startsWith('[')) {
    const closeIdx = h.indexOf(']');
    if (closeIdx === -1) return ''; // malformed bracketed host
    return h.slice(0, closeIdx + 1);
  }
  return h.split(':')[0];
}

function isLocalLikeHost(hostname) {
  if (!hostname) return false;
  if (hostname === 'localhost') return true;
  if (hostname.startsWith('[')) {
    const inner = hostname.slice(1, -1);
    return inner === '::1' || inner === '::ffff:127.0.0.1';
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) {
    return hostname.split('.').every((octet) => Number(octet) <= 255) && isPrivateIp(hostname);
  }
  if (!hostname.includes('.')) return true; // single-label LAN hostname
  return /\.(local|lan|home\.arpa)$/.test(hostname);
}

function isAllowedOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // same-origin GETs, curl, native apps
  let u;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  if (EXTRA_ORIGINS.includes(origin.toLowerCase())) return true;
  const originHost = u.host.toLowerCase();
  const reqHost = String(req.headers.host || '').toLowerCase();
  if (reqHost && originHost === reqHost) return true;
  return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
}

function hostGuardMiddleware(req, res, next) {
  const hostname = hostnameOf(req.headers.host);
  if (!RUNNING_ON_CLOUD && !isLocalLikeHost(hostname) && !EXTRA_HOSTS.includes(hostname)) {
    return res.status(421).json({ error: 'Host not allowed' });
  }
  next();
}

const corsMiddleware = cors((req, cb) => cb(null, { origin: isAllowedOrigin(req) }));

function safeTimingEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function pinAuthMiddleware(req, res, next) {
  const requiredPin = process.env.MUSICFLOW_PIN;
  if (!requiredPin) return next();
  // Allow health & version probes unauthenticated for launcher/load-balancer readiness
  if (req.path === '/health' || req.path === '/version' || req.path === '/app-version') {
    return next();
  }
  const provided = req.headers['x-musicflow-pin'];
  if (!provided || !safeTimingEqual(provided, requiredPin)) {
    return res.status(401).json({ error: 'Unauthorized: invalid or missing X-MusicFlow-Pin' });
  }
  next();
}

function createRateLimiter({ windowMs = 60000, max = 60, name = 'default' } = {}) {
  const hits = new Map();
  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [k, entry] of hits) {
      if (now >= entry.resetAt) hits.delete(k);
    }
  }, Math.max(windowMs, 30000));
  if (sweepTimer.unref) sweepTimer.unref();

  return (req, res, next) => {
    const envMax = Number(process.env.MUSICFLOW_RATE_LIMIT_MAX);
    const effectiveMax = Number.isFinite(envMax) && envMax > 0 ? envMax : max;
    const key = `${name}:${req.ip || req.socket?.remoteAddress || 'unknown'}`;
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      if (hits.size > 5000) {
        hits.delete(hits.keys().next().value);
      }
      hits.set(key, entry);
    }
    entry.count++;
    if (entry.count > effectiveMax) {
      const retrySec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retrySec));
      return res.status(429).json({ error: 'Rate limit exceeded. Please slow down.' });
    }
    next();
  };
}

function isYouTubeId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(id.trim());
}

function isValidJobId(id) {
  return typeof id === 'string' && /^pl_\d{10,16}_[a-z0-9]{4,12}$/.test(id.trim());
}

function getSearchQuery(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ').slice(0, MAX_SEARCH_LENGTH);
}

function extractYouTubeId(urlOrId) {
  if (!urlOrId || typeof urlOrId !== 'string') return null;
  const s = urlOrId.trim().slice(0, 512);
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;

  const m = s.match(
    /(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|v\/|embed\/|shorts\/|live\/|e\/|user\/[^\/]+\/u\/\d+\/))([a-zA-Z0-9_-]{11})/i
  );
  if (m && m[1]) return m[1];

  const m2 = s.match(/[?&]v=([a-zA-Z0-9_-]{11})/i);
  if (m2 && m2[1]) return m2[1];

  return null;
}

function isPrivateIp(ip) {
  const clean = String(ip || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (clean.startsWith('::ffff:')) {
    return isPrivateIp(clean.slice(7));
  }
  const kind = net.isIP(clean);
  if (kind === 4) {
    const parts = clean.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (kind === 6) {
    if (clean === '::' || clean === '::1') return true;
    if (/^(fc|fd)[0-9a-f]{2}:/i.test(clean)) return true; // ULA
    if (/^fe[89ab][0-9a-f]:/i.test(clean)) return true; // link-local
    return false;
  }
  return true;
}

function assertSafeExternalUrl(rawUrl, { allowHttp = false } = {}) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid external URL');
  }
  const allowedProtocols = allowHttp ? ['https:', 'http:'] : ['https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new Error(`Disallowed protocol ${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Blocked local hostname');
  }
  if (net.isIP(host.replace(/^\[|\]$/g, '')) && isPrivateIp(host)) {
    throw new Error('Blocked private IP literal');
  }
  return parsed;
}

function ssrfLookup(hostname, options, callback) {
  if (typeof options === 'function') {
    callback = options;
    options = {};
  }
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) return callback(err);
    if (Array.isArray(address)) {
      for (const item of address) {
        if (isPrivateIp(item.address)) {
          return callback(new Error(`Blocked private address ${item.address}`));
        }
      }
      return callback(null, address);
    }
    if (isPrivateIp(address)) {
      return callback(new Error(`Blocked private address ${address}`));
    }
    callback(null, address, family);
  });
}

const httpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 10000,
  maxSockets: 50,
  rejectUnauthorized: true,
  lookup: ssrfLookup,
});

module.exports = {
  hostnameOf,
  isLocalLikeHost,
  isAllowedOrigin,
  hostGuardMiddleware,
  corsMiddleware,
  pinAuthMiddleware,
  createRateLimiter,
  isYouTubeId,
  isValidJobId,
  getSearchQuery,
  extractYouTubeId,
  isPrivateIp,
  assertSafeExternalUrl,
  httpsAgent,
};
