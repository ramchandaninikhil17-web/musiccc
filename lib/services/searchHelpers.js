'use strict';

const fs = require('fs');
const path = require('path');
const { execFile, spawnSync } = require('child_process');
const { FFMPEG_PATH } = require('../config');
const { isYouTubeId } = require('../middleware/security');
const { getCached, setCache, fetchJson } = require('./cache');
const { runYtDlp } = require('./ytdlp');

async function resolveYouTubeVideo(videoId) {
  if (!isYouTubeId(videoId)) return null;

  const cacheKey = `yt_vid_${videoId}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  let title = 'YouTube Video';
  let channel = 'YouTube';
  let duration = 0;
  let thumbnail = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  let views = 0;

  try {
    const oembedData = await fetchJson(
      `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`,
      4500
    );
    if (oembedData && oembedData.title) {
      title = oembedData.title;
      channel = oembedData.author_name || channel;
      if (oembedData.thumbnail_url) thumbnail = oembedData.thumbnail_url;
    }
  } catch {}

  try {
    const stdout = await runYtDlp(
      ['--dump-json', '--skip-download', '--no-warnings', `https://www.youtube.com/watch?v=${videoId}`],
      14000
    ).catch(() => null);

    if (stdout) {
      const d = JSON.parse(stdout);
      title = d.title || title;
      channel = d.channel || d.uploader || channel;
      duration = d.duration || duration;
      views = d.view_count || views;
      if (d.thumbnails && d.thumbnails.length) {
        thumbnail = d.thumbnails[d.thumbnails.length - 1].url || thumbnail;
      }
    }
  } catch {}

  const song = {
    id: videoId,
    title,
    channel,
    duration,
    thumbnail,
    views,
    isDirectLink: true,
  };

  setCache(cacheKey, song);
  return song;
}

function scoreSong(item, query, preferOfficial = true) {
  let score = 0;
  const title = (item.title || '').toLowerCase();
  const channel = (item.channel || '').toLowerCase();
  const rawQuery = (query || '').toLowerCase().trim();
  const queryWords = rawQuery.split(/[\s\-_,]+/).filter((w) => w.length > 1);

  let matchedWords = 0;
  for (const word of queryWords) {
    if (title.includes(word) || channel.includes(word)) matchedWords++;
  }
  if (queryWords.length > 0) {
    score += (matchedWords / queryWords.length) * 400;
  }

  if (title.includes(rawQuery)) score += 200;

  if (preferOfficial) {
    const officialChannels = [
      't-series', 'tseries', 'sony music', 'sonymusic', 'zee music', 'zeemusic',
      'yrf', 'yash raj films', 'tips official', 'tips music', 'saregama',
      'speed records', 'eros now', 'desi music factory', 'times music', 'white hill music',
      'vevo', 'warner records', 'warner music', 'universal music', 'columbia records',
      'atlantic records', 'republic records', 'def jam', 'spinnin records', 'ultra records',
      'interscope', 'rca records', 'bad boy entertainment', 'ovo sound',
    ];
    if (officialChannels.some((label) => channel.includes(label))) score += 700;
    if (channel.includes(' - topic') || channel.endsWith(' topic')) score += 550;
    if (/official\s*(video|audio|music|lyric|lyrical|song)/i.test(title)) score += 300;
    if (/(full\s*video|full\s*song|original\s*soundtrack|ost|audio song)/i.test(title)) score += 180;

    const views = Number(item.views) || 0;
    if (views > 0) score += Math.min(450, Math.log10(views + 1) * 50);

    const dur = Number(item.duration) || 0;
    if (dur >= 80 && dur <= 450) score += 150;
    else if (dur > 600) score -= 350;
    else if (dur < 50 && dur > 0) score -= 250;

    if (/1\s*hour|10\s*hours|slowed\s*(\+|\&)?\s*reverb|8d\s*audio|karaoke|ringtone|status\s*30s|reaction|dance\s*cover|guitar\s*lesson|piano\s*tutorial/i.test(title)) {
      score -= 500;
    }
  }

  return score;
}

async function performSingleSmartSearch(query, preferOfficial = true) {
  const cleanQ = (query || '').trim();
  if (!cleanQ) return null;

  const cacheKey = `smart_${cleanQ.toLowerCase()}_${preferOfficial ? 1 : 0}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  const searchTerm =
    cleanQ.length <= 15 && !cleanQ.toLowerCase().includes('song') && !cleanQ.toLowerCase().includes('audio')
      ? `${cleanQ} song`
      : cleanQ;

  try {
    const stdout = await runYtDlp(
      [
        `ytsearch8:${searchTerm}`,
        '--dump-json',
        '--flat-playlist',
        '--no-warnings',
        '--default-search',
        'ytsearch',
        '--skip-download',
      ],
      18000
    );

    if (!stdout) return null;

    const items = stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        try {
          const d = JSON.parse(line);
          return {
            id: d.id || d.url,
            title: d.title || 'Unknown',
            channel: d.channel || d.uploader || 'Unknown',
            duration: d.duration || 0,
            thumbnail: d.thumbnails
              ? d.thumbnails[d.thumbnails.length - 1]?.url
              : `https://i.ytimg.com/vi/${d.id}/hqdefault.jpg`,
            views: d.view_count || 0,
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .filter((item) => isYouTubeId(item.id));

    if (!items.length) return null;

    const scored = items
      .map((item) => ({ item, score: scoreSong(item, cleanQ, preferOfficial) }))
      .sort((a, b) => b.score - a.score);

    const resultPayload = {
      query: cleanQ,
      bestMatch: scored[0].item,
      score: scored[0].score,
      candidates: scored.slice(0, 3).map((s) => s.item),
    };

    setCache(cacheKey, resultPayload);
    return resultPayload;
  } catch (err) {
    console.error(`[SmartSearch Error: "${cleanQ}"]`, err.message);
    return null;
  }
}

function parseAvailableHeights(info) {
  const result = { heights: [], maxHeight: 0, hasVideo: false };
  if (!info || !Array.isArray(info.formats)) return result;
  const set = new Set();
  for (const f of info.formats) {
    if (!f || f.vcodec === 'none' || !f.vcodec) continue;
    const h = typeof f.height === 'number' ? f.height : parseInt(f.height, 10);
    if (!Number.isFinite(h) || h <= 0) continue;
    set.add(h);
  }
  const heights = [...set].sort((a, b) => a - b);
  result.heights = heights;
  result.maxHeight = heights.length ? heights[heights.length - 1] : 0;
  result.hasVideo = heights.length > 0;
  return result;
}

function cleanLyricsText(str) {
  return String(str || '')
    .replace(/[^\w\s\u0900-\u097F\u0A00-\u0A7F\u0B00-\u0B7F\u0C00-\u0C7F\u0D00-\u0D7F']/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function parseLrcLines(lrcText) {
  if (!lrcText || typeof lrcText !== 'string') return [];
  const lines = [];
  const rawLines = lrcText.split('\n');
  const tagRe = /^\[(\d{2}):(\d{2})(?:\.(\d{2,3}))?\](.*)$/;
  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = tagRe.exec(trimmed);
    if (match) {
      const min = parseInt(match[1], 10);
      const sec = parseInt(match[2], 10);
      const msStr = match[3] || '0';
      const ms = msStr.length === 2 ? parseInt(msStr, 10) * 10 : parseInt(msStr, 10);
      const time = min * 60 + sec + ms / 1000;
      const text = match[4].trim();
      if (text) lines.push({ time, text });
    } else if (!trimmed.startsWith('[') && !trimmed.includes('-->')) {
      lines.push({ time: 0, text: trimmed });
    }
  }
  return lines;
}

function buildSafeFilename(rawTitle) {
  const cleaned = String(rawTitle || '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120)
    .replace(/[. ]+$/, '')
    .trim();
  return cleaned || 'MusicFlow_Track';
}

function tidyTrackTitle(rawTitle) {
  return String(rawTitle || '')
    .replace(/\((?:official\s*)?(?:music\s*)?(?:video|audio|lyric[s]?|lyrical|visualizer|hd|4k|full\s*song|full\s*video)[^)]*\)/gi, '')
    .replace(/\[(?:official\s*)?(?:music\s*)?(?:video|audio|lyric[s]?|lyrical|visualizer|hd|4k|full\s*song|full\s*video)[^\]]*\]/gi, '')
    .replace(/\b(?:official\s+(?:video|audio|music\s+video)|lyric\s+video|full\s+video\s+song)\b/gi, '')
    .replace(/[|–—-]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildTrackFilename(rawTitle, rawArtist, videoId) {
  const title = tidyTrackTitle(rawTitle);
  const artist = tidyTrackTitle(rawArtist)
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\bVEVO$/i, '')
    .trim();

  if (!title) {
    return buildSafeFilename(artist ? `${artist} - ${videoId}` : `MusicFlow_${videoId}`);
  }

  const haveArtist = artist && artist.length > 1;
  const titleHasArtist =
    haveArtist &&
    title.toLowerCase().replace(/\s+/g, '').includes(artist.toLowerCase().replace(/\s+/g, ''));

  return buildSafeFilename(haveArtist && !titleHasArtist ? `${title} - ${artist}` : title);
}

function readTitleHint(value) {
  return typeof value === 'string' ? value.slice(0, 200) : '';
}

function dedupeEntryNames(entries) {
  const used = new Map();
  for (const entry of entries) {
    const original = entry.name;
    const dot = original.lastIndexOf('.');
    const stem = dot > 0 ? original.slice(0, dot) : original;
    const ext = dot > 0 ? original.slice(dot) : '';

    let candidate = original;
    let key = candidate.toLowerCase();
    let n = 1;
    while (used.has(key)) {
      n++;
      candidate = `${stem} (${n})${ext}`;
      key = candidate.toLowerCase();
    }
    used.set(key, true);
    entry.name = candidate;
  }
  return entries;
}

function findDownloadOutput(tempPrefix) {
  const dir = path.dirname(tempPrefix);
  const base = path.basename(tempPrefix) + '.';
  let files;
  try {
    files = fs.readdirSync(dir);
  } catch {
    return null;
  }
  let best = null;
  let bestSize = -1;
  for (const f of files) {
    if (!f.startsWith(base)) continue;
    if (/\.(part|ytdl|temp|json|jpg|jpeg|png|webp|description)$/i.test(f)) continue;
    const full = path.join(dir, f);
    let sz;
    try {
      sz = fs.statSync(full).size;
    } catch {
      continue;
    }
    if (sz > bestSize) {
      bestSize = sz;
      best = full;
    }
  }
  return best;
}

function parseProbeOutput(stdout, stderr) {
  const out = `${stderr || ''}\n${stdout || ''}`;
  if (!out.trim()) return { hasVideo: null, height: null };
  const videoLines = out.split(/\r?\n/).filter((l) => /Stream #.*Video:/i.test(l));
  if (!videoLines.length) return { hasVideo: false, height: null };
  const realLines = videoLines.filter((l) => !/attached pic|mjpeg|\bpng\b|\bcover\b/i.test(l));
  if (!realLines.length) return { hasVideo: false, height: null };
  let height = null;
  for (const l of realLines) {
    const re = /\b(\d{2,5})x(\d{2,5})\b/g;
    let m;
    while ((m = re.exec(l)) !== null) {
      const h = parseInt(m[2], 10);
      if (Number.isFinite(h) && h >= 16 && h <= 8640 && (height === null || h > height)) {
        height = h;
      }
    }
  }
  return { hasVideo: true, height };
}

function probeVideoStream(filePath) {
  try {
    const r = spawnSync(FFMPEG_PATH, ['-hide_banner', '-i', filePath], {
      timeout: 20000,
      windowsHide: true,
      encoding: 'utf8',
    });
    return parseProbeOutput(r.stdout, r.stderr);
  } catch {
    return { hasVideo: null, height: null };
  }
}

function probeVideoStreamAsync(filePath, signal = null) {
  return new Promise((resolve) => {
    try {
      execFile(
        FFMPEG_PATH,
        ['-hide_banner', '-i', filePath],
        { timeout: 20000, windowsHide: true, maxBuffer: 2 * 1024 * 1024, signal: signal || undefined },
        (_err, stdout, stderr) => {
          resolve(parseProbeOutput(stdout, stderr));
        }
      );
    } catch {
      resolve({ hasVideo: null, height: null });
    }
  });
}

module.exports = {
  resolveYouTubeVideo,
  scoreSong,
  performSingleSmartSearch,
  parseAvailableHeights,
  cleanLyricsText,
  parseLrcLines,
  buildSafeFilename,
  tidyTrackTitle,
  buildTrackFilename,
  readTitleHint,
  dedupeEntryNames,
  findDownloadOutput,
  probeVideoStream,
  probeVideoStreamAsync,
};
