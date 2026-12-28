'use strict';

const fs = require('fs');

function parseUrlExpiryMs(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') return null;
  try {
    const parsed = new URL(urlStr);
    const exp = parsed.searchParams.get('expire');
    if (exp && /^\d{9,12}$/.test(exp)) {
      return Number(exp) * 1000;
    }
    const m = urlStr.match(/[\/?&]expire[=/](\d{9,12})(?:[\/?&]|$)/i);
    if (m && m[1]) return Number(m[1]) * 1000;
  } catch {
    const m = urlStr.match(/[?&]expire=(\d{9,12})(?:&|$)/i);
    if (m && m[1]) return Number(m[1]) * 1000;
  }
  return null;
}

function isUrlExpired(urlStr, skewMs = 60_000) {
  const expMs = parseUrlExpiryMs(urlStr);
  if (expMs === null) return false;
  return Date.now() + skewMs >= expMs;
}

function normalizeContentType(ct) {
  return String(ct || '').split(';')[0].trim().toLowerCase();
}

function isValidAudioContentType(ct, { allowOctetStream = true, allowVideoContainer = true } = {}) {
  const mime = normalizeContentType(ct);
  if (!mime) return allowOctetStream;
  if (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/javascript' ||
    mime === 'application/xhtml+xml' ||
    mime.startsWith('image/')
  ) {
    return false;
  }
  if (mime.startsWith('audio/')) return true;
  if (allowVideoContainer && (mime === 'video/mp4' || mime === 'video/webm' || mime === 'video/ogg' || mime === 'video/3gpp')) {
    return true;
  }
  if (allowOctetStream && (mime === 'application/octet-stream' || mime === 'binary/octet-stream')) {
    return true;
  }
  return false;
}

function isValidVideoContentType(ct) {
  const mime = normalizeContentType(ct);
  if (!mime) return true;
  if (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/xhtml+xml' ||
    mime.startsWith('image/')
  ) {
    return false;
  }
  return mime.startsWith('video/') || mime === 'application/octet-stream' || mime === 'binary/octet-stream';
}

function looksLikeErrorBody(buf) {
  if (!buf || buf.length === 0) return false;
  const head = buf.slice(0, Math.min(buf.length, 64)).toString('utf8').replace(/^\uFEFF/, '').trimStart().toLowerCase();
  if (!head) return false;
  return (
    head.startsWith('<!doctype html') ||
    head.startsWith('<html') ||
    head.startsWith('<?xml') ||
    head.startsWith('<error') ||
    head.startsWith('<head') ||
    head.startsWith('{"error"') ||
    head.startsWith('{"status"') ||
    head.startsWith('{"message"') ||
    head.startsWith('403 forbidden') ||
    head.startsWith('404 not found') ||
    head.startsWith('502 bad gateway') ||
    head.startsWith('access denied')
  );
}

function sniffMediaType(buf) {
  if (!buf || !Buffer.isBuffer(buf) || buf.length === 0) {
    return { valid: false, reason: 'empty', mime: null, ext: null };
  }
  if (looksLikeErrorBody(buf)) {
    return { valid: false, reason: 'error-page', mime: null, ext: null };
  }
  if (buf.length >= 12 && buf.slice(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.slice(8, 12).toString('ascii').toLowerCase();
    const isAudioBrand = brand.startsWith('m4a') || brand.startsWith('m4b') || brand.startsWith('dash') || brand.startsWith('iso5');
    return {
      valid: true,
      mime: isAudioBrand ? 'audio/mp4' : 'video/mp4',
      ext: isAudioBrand ? 'm4a' : 'mp4',
      brand,
    };
  }
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { valid: true, mime: 'audio/webm', ext: 'webm' };
  }
  if (buf.length >= 3 && buf.slice(0, 3).toString('ascii') === 'ID3') {
    return { valid: true, mime: 'audio/mpeg', ext: 'mp3' };
  }
  if (buf.length >= 4 && buf.slice(0, 4).toString('ascii') === 'OggS') {
    return { valid: true, mime: 'audio/ogg', ext: 'ogg' };
  }
  if (buf.length >= 4 && buf.slice(0, 4).toString('ascii') === 'fLaC') {
    return { valid: true, mime: 'audio/flac', ext: 'flac' };
  }
  if (buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WAVE') {
    return { valid: true, mime: 'audio/wav', ext: 'wav' };
  }
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) {
    const versionBits = (buf[1] >> 3) & 0x03;
    const layerBits = (buf[1] >> 1) & 0x03;
    if (versionBits !== 0x01 && layerBits !== 0x00) {
      return { valid: true, mime: 'audio/mpeg', ext: 'mp3' };
    }
    if (layerBits === 0x00 && (versionBits === 0x02 || versionBits === 0x03)) {
      return { valid: true, mime: 'audio/aac', ext: 'aac' };
    }
  }
  if (buf.length < 12) {
    return { valid: null, reason: 'insufficient-data', mime: null, ext: null };
  }
  return { valid: true, reason: 'unknown-binary', mime: null, ext: null, uncertain: true };
}

function verifyMediaFile(filePath, { isVideo = false, requireKnownSignature = false } = {}) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      return { ok: false, reason: 'empty', size: 0, detected: null };
    }
    const readLen = Math.min(64, stat.size);
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(readLen);
    try {
      fs.readSync(fd, buf, 0, readLen, 0);
    } finally {
      fs.closeSync(fd);
    }
    const detected = sniffMediaType(buf);
    if (detected.valid === false) {
      return { ok: false, reason: detected.reason || 'invalid-header', size: stat.size, detected };
    }
    if (requireKnownSignature && (!detected.mime || detected.uncertain)) {
      return { ok: false, reason: 'unrecognized-format', size: stat.size, detected };
    }
    if (isVideo && detected.mime && detected.mime.startsWith('audio/') && detected.mime !== 'audio/mp4' && detected.mime !== 'audio/webm') {
      return { ok: false, reason: 'audio-only-for-video', size: stat.size, detected };
    }
    return { ok: true, reason: null, size: stat.size, detected };
  } catch (err) {
    return { ok: false, reason: err.code || 'stat-error', size: 0, detected: null };
  }
}

function classifyYtDlpError(rawMessage) {
  const msg = String(rawMessage || '').toLowerCase();
  if (!msg) return { kind: 'UNKNOWN', status: 502, retryable: true, userMessage: 'Stream unavailable.' };
  if (msg.includes('aborted') || msg.includes('abort')) {
    return { kind: 'ABORTED', status: 499, retryable: false, userMessage: 'Request cancelled.' };
  }
  if (/video unavailable|this video is unavailable|has been removed|does not exist|no longer available/.test(msg)) {
    return { kind: 'UNAVAILABLE', status: 404, retryable: false, userMessage: 'Track is unavailable or removed.' };
  }
  if (/private video|members-only|sign in to confirm|login required|age-restricted|confirm your age/.test(msg)) {
    return { kind: 'RESTRICTED', status: 403, retryable: false, userMessage: 'Track requires authentication or is restricted.' };
  }
  if (/not available in your country|geo-?restrict|uploader has not made this video available/.test(msg)) {
    return { kind: 'GEO_BLOCKED', status: 403, retryable: false, userMessage: 'Track is region-restricted.' };
  }
  if (/http error 429|too many requests|rate limit|bot/.test(msg)) {
    return { kind: 'RATE_LIMITED', status: 429, retryable: true, userMessage: 'Source temporarily rate-limited.' };
  }
  if (/requested format is not available|no video formats|no audio formats/.test(msg)) {
    return { kind: 'FORMAT_UNAVAILABLE', status: 422, retryable: false, userMessage: 'Requested format is unavailable.' };
  }
  if (/drm|protected/.test(msg)) {
    return { kind: 'DRM_PROTECTED', status: 403, retryable: false, userMessage: 'Protected media cannot be accessed.' };
  }
  if (/timed out|etimedout|timeout/.test(msg)) {
    return { kind: 'TIMEOUT', status: 504, retryable: true, userMessage: 'Stream source timed out.' };
  }
  if (/enotfound|econnreset|econnrefused|ehostunreach|enetunreach|certificate|tls|ssl|dns|network is unreachable|socket hang up/.test(msg)) {
    return { kind: 'NETWORK', status: 503, retryable: true, userMessage: 'Network error reaching media source.' };
  }
  if (/http error 403|forbidden/.test(msg)) {
    return { kind: 'CDN_FORBIDDEN', status: 502, retryable: true, userMessage: 'Stream link expired or rejected.' };
  }
  if (/http error 5\d\d/.test(msg)) {
    return { kind: 'UPSTREAM_5XX', status: 502, retryable: true, userMessage: 'Media server error.' };
  }
  return { kind: 'UNKNOWN', status: 502, retryable: true, userMessage: 'Stream source failed.' };
}

class HostHealthTracker {
  constructor() {
    this.hosts = new Map();
  }

  _ensure(host) {
    let h = this.hosts.get(host);
    if (!h) {
      h = { successes: 0, failures: 0, consecutiveFailures: 0, cooldownUntil: 0, lastLatencyMs: 0, lastError: null };
      this.hosts.set(host, h);
    }
    return h;
  }

  recordSuccess(host, latencyMs = 0) {
    if (!host) return;
    const h = this._ensure(host);
    h.successes++;
    h.consecutiveFailures = 0;
    h.cooldownUntil = 0;
    h.lastError = null;
    if (latencyMs > 0) h.lastLatencyMs = Math.round(latencyMs);
  }

  recordFailure(host, errMsg = '') {
    if (!host) return;
    const h = this._ensure(host);
    h.failures++;
    h.consecutiveFailures++;
    const cooldownSec = Math.min(300, 30 * Math.pow(2, Math.max(0, h.consecutiveFailures - 1)));
    h.cooldownUntil = Date.now() + cooldownSec * 1000;
    h.lastError = String(errMsg || '').slice(0, 120);
  }

  isHealthy(host, now = Date.now()) {
    const h = this.hosts.get(host);
    if (!h) return true;
    return now >= h.cooldownUntil;
  }

  orderHosts(hosts) {
    const now = Date.now();
    const score = (host) => {
      const h = this.hosts.get(host);
      if (!h) return 500;
      const cooled = now < h.cooldownUntil;
      if (cooled) return -10000 - h.consecutiveFailures * 100;
      const total = h.successes + h.failures;
      const rate = total > 0 ? h.successes / total : 0.5;
      const latPenalty = h.lastLatencyMs > 0 ? Math.min(300, h.lastLatencyMs / 25) : 100;
      return rate * 1000 - latPenalty;
    };
    return [...hosts].sort((a, b) => score(b) - score(a));
  }

  resetCooldowns() {
    for (const h of this.hosts.values()) {
      h.cooldownUntil = 0;
      h.consecutiveFailures = 0;
    }
  }

  snapshot() {
    const out = {};
    const now = Date.now();
    for (const [host, h] of this.hosts.entries()) {
      out[host] = {
        successes: h.successes,
        failures: h.failures,
        consecutiveFailures: h.consecutiveFailures,
        coolingDown: now < h.cooldownUntil,
        lastLatencyMs: h.lastLatencyMs,
        lastError: h.lastError,
      };
    }
    return out;
  }
}

class SingleFlight {
  constructor() {
    this.inflight = new Map();
  }

  run(key, fn) {
    if (this.inflight.has(key)) return this.inflight.get(key);
    const p = Promise.resolve()
      .then(fn)
      .finally(() => {
        if (this.inflight.get(key) === p) {
          this.inflight.delete(key);
        }
      });
    this.inflight.set(key, p);
    return p;
  }

  size() {
    return this.inflight.size;
  }
}

const streamMetrics = {
  requests: 0,
  cacheHits: 0,
  cacheExpired: 0,
  resolvedOk: 0,
  resolvedFail: 0,
  pipeFallbacks: 0,
  apiFallbacks: 0,
  errorPagesBlocked: 0,
  activeStreams: 0,
  lastError: null,
  errorsByKind: {},
  recordError(kind, detail) {
    const k = kind || 'UNKNOWN';
    this.errorsByKind[k] = (this.errorsByKind[k] || 0) + 1;
    this.lastError = {
      kind: k,
      message: String(detail || '').slice(0, 180),
      at: new Date().toISOString(),
    };
  },
  snapshot() {
    return {
      requests: this.requests,
      cacheHits: this.cacheHits,
      cacheExpired: this.cacheExpired,
      resolvedOk: this.resolvedOk,
      resolvedFail: this.resolvedFail,
      pipeFallbacks: this.pipeFallbacks,
      apiFallbacks: this.apiFallbacks,
      errorPagesBlocked: this.errorPagesBlocked,
      activeStreams: this.activeStreams,
      lastError: this.lastError,
      errorsByKind: { ...this.errorsByKind },
    };
  },
};

function checkDiskSpaceBytes(dirPath) {
  try {
    if (typeof fs.statfsSync === 'function') {
      const s = fs.statfsSync(dirPath);
      return Number(s.bavail) * Number(s.bsize);
    }
  } catch {}
  return null;
}

module.exports = {
  parseUrlExpiryMs,
  isUrlExpired,
  normalizeContentType,
  isValidAudioContentType,
  isValidVideoContentType,
  looksLikeErrorBody,
  sniffMediaType,
  verifyMediaFile,
  classifyYtDlpError,
  HostHealthTracker,
  SingleFlight,
  streamMetrics,
  checkDiskSpaceBytes,
};
