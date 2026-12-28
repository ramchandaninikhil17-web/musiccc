'use strict';

const https = require('https');
const { assertSafeExternalUrl, httpsAgent, YOUTUBE_ANDROID_USER_AGENT } = (() => {
  const sec = require('../middleware/security');
  const cfg = require('../config');
  return {
    assertSafeExternalUrl: sec.assertSafeExternalUrl,
    httpsAgent: sec.httpsAgent,
    YOUTUBE_ANDROID_USER_AGENT: cfg.YOUTUBE_ANDROID_USER_AGENT,
  };
})();

const { parseUrlExpiryMs, isUrlExpired } = require('./streamHealth');

const CACHE_TTL = 1000 * 60 * 30;
const LYRICS_CACHE_TTL = 1000 * 60 * 60;
const AUDIO_URL_TTL = 1000 * 60 * 180;
const FORMATS_TTL_MS = 30 * 60 * 1000;

const searchCache = new Map();
const lyricsSearchCache = new Map();
const audioUrlCache = new Map();
const formatsCache = new Map();

function getFromMap(map, key, ttl) {
  const item = map.get(key);
  if (!item) return null;
  if (Date.now() - item.ts > ttl) {
    map.delete(key);
    return null;
  }
  return item.data;
}

function setInMap(map, key, data, maxSize) {
  if (map.has(key)) map.delete(key);
  while (map.size >= maxSize) {
    map.delete(map.keys().next().value);
  }
  map.set(key, { data, ts: Date.now() });
}

function getCached(key) {
  return getFromMap(searchCache, key, CACHE_TTL);
}
function setCache(key, data) {
  setInMap(searchCache, key, data, 500);
}

function getCachedLyricsSearch(key) {
  return getFromMap(lyricsSearchCache, key, LYRICS_CACHE_TTL);
}
function setCachedLyricsSearch(key, data) {
  setInMap(lyricsSearchCache, key, data, 150);
}

function getCachedAudioUrl(videoId, quality) {
  const q = quality === 'low' ? 'low' : 'high';
  const key = `${videoId}_${q}`;
  const item = audioUrlCache.get(key);
  if (!item) return null;
  if (Date.now() - item.ts > AUDIO_URL_TTL || (item.expiresAt && Date.now() + 60_000 >= item.expiresAt) || isUrlExpired(item.data, 60_000)) {
    audioUrlCache.delete(key);
    return null;
  }
  return item.data;
}
function setCachedAudioUrl(videoId, quality, url) {
  const q = quality === 'low' ? 'low' : 'high';
  const key = `${videoId}_${q}`;
  if (audioUrlCache.has(key)) audioUrlCache.delete(key);
  while (audioUrlCache.size >= 200) {
    audioUrlCache.delete(audioUrlCache.keys().next().value);
  }
  const expiresAt = parseUrlExpiryMs(url);
  audioUrlCache.set(key, { data: url, ts: Date.now(), expiresAt });
}
function deleteCachedAudioUrl(videoId) {
  audioUrlCache.delete(`${videoId}_high`);
  audioUrlCache.delete(`${videoId}_low`);
}

function getCachedFormats(videoId) {
  return getFromMap(formatsCache, videoId, FORMATS_TTL_MS);
}
function setCachedFormats(videoId, data) {
  setInMap(formatsCache, videoId, data, 300);
}

function clearMediaCaches() {
  formatsCache.clear();
  audioUrlCache.clear();
}

function fetchText(urlStr, timeoutMs = 8000, maxRedirects = 5, maxBytes = 5 * 1024 * 1024) {
  return new Promise((resolve) => {
    if (maxRedirects < 0) return resolve(null);
    let parsed;
    try {
      parsed = assertSafeExternalUrl(urlStr);
    } catch {
      return resolve(null);
    }

    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve(val);
    };

    const req = https.get(
      parsed.toString(),
      {
        agent: httpsAgent,
        headers: {
          'User-Agent': YOUTUBE_ANDROID_USER_AGENT,
          Accept: 'application/json, text/plain, */*',
        },
        timeout: timeoutMs,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          let nextUrl;
          try {
            nextUrl = new URL(res.headers.location, parsed).toString();
          } catch {
            return finish(null);
          }
          clearTimeout(deadline);
          settled = true;
          return fetchText(nextUrl, timeoutMs, maxRedirects - 1, maxBytes).then(resolve);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return finish(null);
        }
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          data += chunk;
          if (data.length > maxBytes) {
            req.destroy();
            finish(null);
          }
        });
        res.on('end', () => finish(data));
        res.on('error', () => finish(null));
      }
    );

    const deadline = setTimeout(() => {
      req.destroy();
      finish(null);
    }, timeoutMs + 500);
    if (deadline.unref) deadline.unref();

    req.on('timeout', () => {
      req.destroy();
      finish(null);
    });
    req.on('error', () => finish(null));
  });
}

async function fetchJson(urlStr, timeoutMs = 8000, maxRedirects = 5) {
  const text = await fetchText(urlStr, timeoutMs, maxRedirects);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function mapConcurrent(items, limit, fn) {
  const results = new Array(items.length);
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const i = index++;
      try {
        results[i] = await fn(items[i], i);
      } catch {
        results[i] = null;
      }
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function getCacheStats() {
  return {
    searchEntries: searchCache.size,
    lyricsEntries: lyricsSearchCache.size,
    audioUrlEntries: audioUrlCache.size,
    formatsEntries: formatsCache.size,
  };
}

module.exports = {
  getCached,
  setCache,
  getCachedLyricsSearch,
  setCachedLyricsSearch,
  getCachedAudioUrl,
  setCachedAudioUrl,
  deleteCachedAudioUrl,
  getCachedFormats,
  setCachedFormats,
  clearMediaCaches,
  getCacheStats,
  fetchText,
  fetchJson,
  mapConcurrent,
};
