'use strict';

const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const https = require('https');
const path = require('path');
const { execFile } = require('child_process');
const {
  TEMP_DOWNLOADS_DIR,
  FFMPEG_PATH,
  BASE_YTDLP_ARGS,
  VIDEO_YTDLP_ARGS,
  YOUTUBE_ANDROID_USER_AGENT,
} = require('../config');
const {
  createRateLimiter,
  isYouTubeId,
  isValidJobId,
  extractYouTubeId,
  assertSafeExternalUrl,
  httpsAgent,
} = require('../middleware/security');
const {
  getCachedLyricsSearch,
  setCachedLyricsSearch,
  getCachedAudioUrl,
  setCachedAudioUrl,
  deleteCachedAudioUrl,
  getCachedFormats,
  setCachedFormats,
  fetchText,
  fetchJson,
} = require('../services/cache');
const {
  getState,
  killChildProcess,
  whenYtDlpReady,
  runYtDlp,
  spawnYtDlpStream,
} = require('../services/ytdlp');
const {
  performSingleSmartSearch,
  parseAvailableHeights,
  cleanLyricsText,
  parseLrcLines,
  buildSafeFilename,
  buildTrackFilename,
  readTitleHint,
  findDownloadOutput,
  probeVideoStreamAsync,
} = require('../services/searchHelpers');
const {
  MAX_PLAYLIST_TRACKS,
  playlistJobs,
  tryReserveInteractiveSlot,
  releaseDownloadSlot,
  pruneJobs,
  runPlaylistJob,
} = require('../services/playlistJobs');

let cachedInvidiousInstances = null;
let invidiousInstanceFetchedAt = 0;
const INVIDIOUS_INSTANCE_TTL = 1000 * 60 * 60;

async function getInvidiousInstances() {
  if (cachedInvidiousInstances && Date.now() - invidiousInstanceFetchedAt < INVIDIOUS_INSTANCE_TTL) {
    return cachedInvidiousInstances;
  }
  try {
    const data = await fetchJson('https://api.invidious.io/instances.json?sort_by=health', 5000);
    if (Array.isArray(data)) {
      const instances = data
        .filter(([, info]) => info && info.type === 'https' && info.uri && !info.monitor?.down)
        .slice(0, 6)
        .map(([, info]) => info.uri);
      if (instances.length > 0) {
        cachedInvidiousInstances = instances;
        invidiousInstanceFetchedAt = Date.now();
        return instances;
      }
    }
  } catch (err) {
    console.warn('[MusicFlow] ⚠️ Could not fetch Invidious instances:', err.message);
  }
  return [
    'https://invidious.f5.si',
    'https://invidious.nerdvpn.de',
    'https://inv.nadeko.net',
    'https://yt.chocolatemoo53.com',
  ];
}

async function streamViaPipeFallback(videoId, req, res, abortSignal) {
  if (res.headersSent || res.writableEnded || abortSignal?.aborted) return;

  try {
    await whenYtDlpReady();
  } catch {}
  if (res.headersSent || res.writableEnded || abortSignal?.aborted) return;

  let streamProcess;
  try {
    streamProcess = spawnYtDlpStream([
      `https://www.youtube.com/watch?v=${videoId}`,
      '-f',
      'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best/18',
      '-o',
      '-',
      '--no-warnings',
    ]);
  } catch {
    return streamViaServerlessApi(videoId, req, res, abortSignal);
  }

  let headersSet = false;
  let stderr = '';
  let handedOff = false;

  const handOffToTier3 = () => {
    if (handedOff || headersSet || res.headersSent || abortSignal?.aborted) return;
    handedOff = true;
    streamViaServerlessApi(videoId, req, res, abortSignal);
  };

  streamProcess.stderr.on('data', (chunk) => {
    if (stderr.length < 8192) stderr += chunk.toString();
  });

  streamProcess.stdout.on('data', () => {
    if (!headersSet && !res.headersSent) {
      headersSet = true;
      res.writeHead(200, {
        'Content-Type': 'audio/mp4',
        'Accept-Ranges': 'none',
        'Cache-Control': 'no-cache',
      });
    }
  });

  streamProcess.stdout.on('error', () => {});
  streamProcess.stdout.pipe(res, { end: false });
  streamProcess.stdout.on('end', () => {
    if (headersSet && !res.writableEnded) res.end();
  });

  streamProcess.on('error', (err) => {
    console.warn('[Pipe Process Error]', err.message);
    handOffToTier3();
  });

  streamProcess.on('close', (code) => {
    if (!headersSet && !res.headersSent) {
      if (code !== 0 && !abortSignal?.aborted) {
        console.warn(`[Pipe Process Close] Non-zero exit ${code}: ${stderr.trim()}`);
      }
      handOffToTier3();
    } else if (headersSet && !res.writableEnded) {
      res.end();
    }
  });

  const onAbort = () => killChildProcess(streamProcess);
  abortSignal?.addEventListener('abort', onAbort, { once: true });
  streamProcess.once('close', () => abortSignal?.removeEventListener('abort', onAbort));
}

function fetchAndProxyAudio(targetUrl, req, res, videoId, redirectCount = 0, isFinalTier = false, abortSignal = null) {
  if (res.headersSent || res.writableEnded || abortSignal?.aborted) return;

  let attemptSettled = false;
  const giveUp = (reason) => {
    if (attemptSettled) return;
    attemptSettled = true;
    if (res.headersSent || res.writableEnded || abortSignal?.aborted) return;
    if (isFinalTier) {
      console.warn(`[Stream] All tiers exhausted for ${videoId}: ${reason}`);
      res.status(502).json({ error: 'Audio stream unavailable' });
    } else {
      streamViaPipeFallback(videoId, req, res, abortSignal);
    }
  };

  if (redirectCount > 4) return giveUp('too many redirects');

  let parsedUrl;
  try {
    parsedUrl = assertSafeExternalUrl(targetUrl, { allowHttp: false });
  } catch (e) {
    return giveUp(e.message);
  }

  try {
    const headers = {
      'User-Agent': YOUTUBE_ANDROID_USER_AGENT,
      Accept: '*/*',
      Referer: 'https://www.youtube.com/',
      Origin: 'https://www.youtube.com',
    };
    if (req.headers.range) {
      headers.Range = req.headers.range;
      if (parsedUrl.searchParams.has('range')) {
        parsedUrl.searchParams.delete('range');
      }
    }

    const options = {
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || 443,
      path: parsedUrl.pathname + parsedUrl.search,
      method: 'GET',
      headers,
      agent: httpsAgent,
      timeout: 30000,
    };

    const proxyReq = https.request(options, (proxyRes) => {
      if ([301, 302, 303, 307, 308].includes(proxyRes.statusCode) && proxyRes.headers.location) {
        attemptSettled = true;
        proxyRes.resume();
        let nextUrl;
        try {
          nextUrl = new URL(proxyRes.headers.location, parsedUrl).toString();
        } catch {
          attemptSettled = false;
          return giveUp('invalid redirect URL');
        }
        return fetchAndProxyAudio(nextUrl, req, res, videoId, redirectCount + 1, isFinalTier, abortSignal);
      }

      if (!proxyRes.statusCode || proxyRes.statusCode >= 400) {
        console.warn(`[Stream Proxy] CDN HTTP ${proxyRes.statusCode}, falling back...`);
        proxyRes.resume();
        if (proxyRes.statusCode === 403 || proxyRes.statusCode === 410) {
          deleteCachedAudioUrl(videoId);
        }
        return giveUp(`CDN HTTP ${proxyRes.statusCode}`);
      }

      attemptSettled = true;
      const fwdHeaders = {
        'Content-Type': proxyRes.headers['content-type'] || 'audio/mp4',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=3600',
      };
      if (proxyRes.headers['content-length']) fwdHeaders['Content-Length'] = proxyRes.headers['content-length'];
      if (proxyRes.headers['content-range']) fwdHeaders['Content-Range'] = proxyRes.headers['content-range'];

      if (!res.headersSent) {
        res.writeHead(proxyRes.statusCode || 200, fwdHeaders);
      }

      proxyRes.pipe(res);

      const onClientClose = () => {
        try { proxyRes.destroy(); } catch {}
      };
      res.once('close', onClientClose);
      proxyRes.once('end', () => res.removeListener('close', onClientClose));

      proxyRes.on('error', (err) => {
        console.warn('[Proxy Res Error]', err.message);
        try { res.destroy(); } catch {}
      });
    });

    proxyReq.on('timeout', () => {
      console.warn(`[Stream Proxy] Socket timeout for ${videoId}`);
      proxyReq.destroy();
      giveUp('socket timeout');
    });

    proxyReq.on('error', (err) => {
      if (!abortSignal?.aborted) {
        console.warn(`[Proxy Req Error - ${err.code || err.message}]`);
        giveUp(err.code || err.message);
      }
    });

    const onAbort = () => {
      try { proxyReq.destroy(); } catch {}
    };
    abortSignal?.addEventListener('abort', onAbort, { once: true });
    proxyReq.once('close', () => abortSignal?.removeEventListener('abort', onAbort));

    proxyReq.end();
  } catch (err) {
    console.warn('[Stream Proxy Exception]', err.message);
    giveUp(err.message);
  }
}

async function streamViaServerlessApi(videoId, req, res, abortSignal) {
  if (res.headersSent || res.writableEnded || abortSignal?.aborted) return;

  const invidiousHosts = await getInvidiousInstances();
  const apis = invidiousHosts.map((host) => `${host}/api/v1/videos/${videoId}`);

  for (const apiUrl of apis) {
    if (abortSignal?.aborted) return;
    try {
      const data = await fetchJson(apiUrl, 6000);
      if (!data) continue;
      const rawStreams = [
        ...(data.adaptiveFormats || []),
        ...(data.formatStreams || []),
        ...(data.audioStreams || []),
      ];
      const audioStreams = rawStreams.filter((s) => {
        const mime = s.mimeType || s.type || '';
        return mime.includes('audio') || s.container === 'm4a' || s.container === 'webm' || s.itag === 140 || s.itag === 18;
      });
      if (audioStreams.length > 0) {
        const bestStream =
          audioStreams.find((s) => (s.mimeType || s.type || '').includes('audio/mp4') || s.container === 'm4a') ||
          audioStreams[0];
        if (bestStream && bestStream.url && /^https:\/\//i.test(bestStream.url)) {
          if (res.headersSent || res.writableEnded || abortSignal?.aborted) return;
          return fetchAndProxyAudio(bestStream.url, req, res, videoId, 0, true, abortSignal);
        }
      }
    } catch {}
  }

  if (!res.headersSent && !res.writableEnded) {
    res.status(502).json({ error: 'Audio stream unavailable' });
  }
}

function createMediaRouter() {
  const router = express.Router();
  const streamLimiter = createRateLimiter({ windowMs: 60000, max: 120, name: 'stream' });
  const downloadLimiter = createRateLimiter({ windowMs: 60000, max: 20, name: 'download' });
  const diagnoseLimiter = createRateLimiter({ windowMs: 60000, max: 10, name: 'diagnose' });

  router.get('/api/info/:videoId', async (req, res) => {
    const { videoId } = req.params;
    if (!isYouTubeId(videoId)) return res.status(400).json({ error: 'Invalid YouTube ID' });
    try {
      const stdout = await runYtDlp(
        [`https://www.youtube.com/watch?v=${videoId}`, '--dump-json', '--no-warnings', '--skip-download'],
        15000
      );
      const d = JSON.parse(stdout);
      res.json({
        id: d.id,
        title: d.title || 'Unknown',
        channel: d.channel || d.uploader || 'Unknown',
        duration: d.duration || 0,
        thumbnail: d.thumbnails ? d.thumbnails[d.thumbnails.length - 1]?.url : `https://i.ytimg.com/vi/${d.id}/hqdefault.jpg`,
        views: d.view_count || 0,
        description: d.description || '',
      });
    } catch (err) {
      console.error('[Info]', err.message);
      res.status(500).json({ error: 'Failed to fetch info' });
    }
  });

  router.get('/api/formats/:videoId', async (req, res) => {
    const { videoId } = req.params;
    if (!isYouTubeId(videoId)) return res.status(400).json({ error: 'Invalid YouTube ID' });

    const cached = getCachedFormats(videoId);
    if (cached) return res.json(cached);

    try {
      const stdout = await runYtDlp(
        [`https://www.youtube.com/watch?v=${videoId}`, '--dump-json', '--no-warnings', '--skip-download'],
        15000,
        VIDEO_YTDLP_ARGS
      );
      const info = JSON.parse(stdout);
      const parsed = parseAvailableHeights(info);
      const data = {
        heights: parsed.heights,
        maxHeight: parsed.maxHeight,
        hasVideo: parsed.hasVideo,
        audioBitrates: [128, 192, 256, 320],
        maxAudioBitrate: 320,
      };
      setCachedFormats(videoId, data);
      res.json(data);
    } catch (err) {
      console.error('[Formats]', err.message);
      res.status(200).json({
        heights: [360, 480, 720, 1080, 1440, 2160],
        maxHeight: 2160,
        hasVideo: true,
        audioBitrates: [128, 192, 256, 320],
        maxAudioBitrate: 320,
        unknown: true,
      });
    }
  });

  router.get('/api/diagnose/:videoId', diagnoseLimiter, async (req, res) => {
    const { videoId } = req.params;
    if (!isYouTubeId(videoId)) return res.status(400).json({ error: 'Invalid YouTube ID' });

    const ac = new AbortController();
    req.on('close', () => { if (!res.writableFinished) ac.abort(); });

    const clients = ['ios', 'android', 'android_music', 'mweb', 'tv_embedded', 'tv', 'web_creator', 'android_embedded', 'mediaconnect'];
    const results = {};
    for (const client of clients) {
      if (ac.signal.aborted) break;
      try {
        const out = await runYtDlp(
          ['--no-warnings', '--extractor-args', `youtube:player_client=${client}`, `https://www.youtube.com/watch?v=${videoId}`, '-f', 'bestaudio/best', '-g'],
          10000,
          BASE_YTDLP_ARGS,
          ac.signal
        );
        results[client] = { ok: true, output: out.slice(0, 100) };
      } catch (e) {
        results[client] = { ok: false, error: e.message.slice(0, 200) };
      }
    }
    if (!res.headersSent && !ac.signal.aborted) res.json(results);
  });

  router.get('/api/diagnose-tier3/:videoId', diagnoseLimiter, async (req, res) => {
    const { videoId } = req.params;
    if (!isYouTubeId(videoId)) return res.status(400).json({ error: 'Invalid YouTube ID' });

    const invidiousHosts = await getInvidiousInstances();
    const apis = invidiousHosts.map((host) => `${host}/api/v1/videos/${videoId}`);
    const log = [];

    for (const apiUrl of apis) {
      try {
        const data = await fetchJson(apiUrl, 6000);
        if (!data) throw new Error('Request failed');
        const rawStreams = [...(data.adaptiveFormats || []), ...(data.formatStreams || []), ...(data.audioStreams || [])];
        log.push({ url: apiUrl, ok: true, streamCount: rawStreams.length, hasAudioUrl: rawStreams.some((s) => s.url) });
      } catch (e) {
        log.push({ url: apiUrl, ok: false, error: e.message });
      }
    }
    res.json({ instances: invidiousHosts, log });
  });

  router.get('/api/stream/:videoId', streamLimiter, async (req, res) => {
    const { videoId } = req.params;
    const quality = req.query.quality === 'low' ? 'low' : 'high';
    const isRetry = req.query.retry ? parseInt(req.query.retry, 10) : 0;

    if (!isYouTubeId(videoId)) {
      return res.status(400).json({ error: 'Invalid YouTube ID for yt-dlp stream' });
    }

    const ac = new AbortController();
    req.on('close', () => {
      if (!res.writableFinished) ac.abort();
    });

    const formatMap = {
      low: 'worstaudio/worst/18',
      high: 'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best/18',
    };

    if (!isRetry) {
      const cachedUrl = getCachedAudioUrl(videoId, quality);
      if (cachedUrl) {
        try {
          return fetchAndProxyAudio(cachedUrl, req, res, videoId, 0, false, ac.signal);
        } catch {
          deleteCachedAudioUrl(videoId);
        }
      }
    }

    const clientStrategies = [
      [],
      ['--extractor-args', 'youtube:player_client=visionos,default'],
      ['--extractor-args', 'youtube:player_client=android_music,android'],
    ];

    for (const clientArgs of clientStrategies) {
      if (ac.signal.aborted || res.headersSent) return;
      try {
        const audioUrl = await runYtDlp(
          [...clientArgs, `https://www.youtube.com/watch?v=${videoId}`, '-f', formatMap[quality], '-g', '--no-warnings'],
          15000,
          BASE_YTDLP_ARGS,
          ac.signal
        );
        if (audioUrl && audioUrl.startsWith('https://')) {
          const finalUrl = audioUrl.split(/\r?\n/).find((u) => u.startsWith('https://')) || audioUrl;
          setCachedAudioUrl(videoId, quality, finalUrl);
          return fetchAndProxyAudio(finalUrl, req, res, videoId, 0, false, ac.signal);
        }
      } catch (err) {
        if (ac.signal.aborted) return;
        console.warn(`[Stream Tier 1 for ${videoId}]`, err.message);
      }
    }

    streamViaPipeFallback(videoId, req, res, ac.signal);
  });

  router.get('/api/lyrics-search', async (req, res) => {
    const rawQ = req.query.q;
    if (!rawQ || typeof rawQ !== 'string' || !rawQ.trim()) {
      return res.status(400).json({ error: 'Missing lyrics query (q)' });
    }

    const query = rawQ.trim().slice(0, 300);
    const cacheKey = query.toLowerCase();
    const cached = getCachedLyricsSearch(cacheKey);
    if (cached) return res.json(cached);

    const cleanQuery = cleanLyricsText(query);
    const queryTokens = cleanQuery.split(' ').filter((w) => w.length > 1);

    try {
      const [lrclibHits, itunesHits] = await Promise.all([
        fetchJson(`https://lrclib.net/api/search?q=${encodeURIComponent(query)}`, 7000).catch(() => null),
        fetchJson(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=6`, 6000).catch(() => null),
      ]);

      const candidates = [];
      const seenSongs = new Set();

      if (Array.isArray(lrclibHits)) {
        for (const hit of lrclibHits) {
          if (!hit || (!hit.trackName && !hit.name)) continue;
          const trackTitle = hit.trackName || hit.name;
          const artist = hit.artistName || '';
          const songKey = `${trackTitle.toLowerCase()}___${artist.toLowerCase()}`;
          if (seenSongs.has(songKey)) continue;

          const lyrics = hit.plainLyrics || (hit.syncedLyrics ? hit.syncedLyrics.replace(/\[\d{2}:\d{2}(?:\.\d{2,3})?\]/g, '') : '');
          const cleanLyr = cleanLyricsText(lyrics);
          let confidence = 0;
          let matchedSnippet = '';

          if (cleanLyr && cleanQuery) {
            if (cleanLyr.includes(cleanQuery)) {
              confidence = 100;
              const lines = (lyrics || '').split('\n').map((l) => l.trim()).filter(Boolean);
              matchedSnippet = lines.find((l) => cleanLyricsText(l).includes(cleanQuery)) || lines[0] || query;
            } else {
              let matchedCount = 0;
              for (const token of queryTokens) if (cleanLyr.includes(token)) matchedCount++;
              if (queryTokens.length > 0) confidence = Math.round((matchedCount / queryTokens.length) * 96);
              const lines = (lyrics || '').split('\n').map((l) => l.trim()).filter(Boolean);
              let bestLine = '';
              let bestLineScore = 0;
              for (const line of lines) {
                const cl = cleanLyricsText(line);
                let lineScore = 0;
                for (const token of queryTokens) if (cl.includes(token)) lineScore++;
                if (lineScore > bestLineScore) {
                  bestLineScore = lineScore;
                  bestLine = line;
                }
              }
              matchedSnippet = bestLine || lines[0] || query;
            }
          } else {
            confidence = 75;
            matchedSnippet = query;
          }

          if (confidence >= 45) {
            seenSongs.add(songKey);
            candidates.push({
              title: trackTitle,
              artist,
              album: hit.albumName || '',
              duration: hit.duration || 0,
              confidence: Math.min(100, Math.max(50, confidence)),
              matchedSnippet: matchedSnippet.slice(0, 150),
              rawLyrics: hit.plainLyrics || '',
              syncedLyrics: hit.syncedLyrics || '',
            });
          }
        }
      }

      if (itunesHits && Array.isArray(itunesHits.results)) {
        for (const item of itunesHits.results) {
          if (!item || !item.trackName) continue;
          const songKey = `${item.trackName.toLowerCase()}___${(item.artistName || '').toLowerCase()}`;
          if (seenSongs.has(songKey)) continue;
          seenSongs.add(songKey);
          candidates.push({
            title: item.trackName,
            artist: item.artistName || '',
            album: item.collectionName || '',
            duration: Math.round((item.trackTimeMillis || 0) / 1000),
            confidence: candidates.length === 0 ? 92 : 80,
            matchedSnippet: query,
            artworkUrl: item.artworkUrl100 ? item.artworkUrl100.replace('100x100', '600x600') : null,
          });
        }
      }

      candidates.sort((a, b) => b.confidence - a.confidence);
      const resolvedSongs = [];
      for (const cand of candidates.slice(0, 5)) {
        try {
          const smartRes = await performSingleSmartSearch(`${cand.title} ${cand.artist}`, true);
          if (smartRes && smartRes.bestMatch) {
            const s = smartRes.bestMatch;
            resolvedSongs.push({
              id: s.id,
              title: cand.title || s.title,
              channel: cand.artist || s.channel,
              duration: s.duration || cand.duration,
              thumbnail: s.thumbnail || cand.artworkUrl,
              views: s.views || 0,
              isLyricsMatch: true,
              confidence: cand.confidence,
              matchedSnippet: cand.matchedSnippet,
              hasSyncedLyrics: !!cand.syncedLyrics,
            });
          }
        } catch (e) {
          console.warn('[LyricsSearch] Resolution error:', e.message);
        }
      }

      if (resolvedSongs.length === 0) {
        const stdout = await runYtDlp(
          [`ytsearch8:"${cleanQuery}" lyrics`, '--dump-json', '--flat-playlist', '--no-warnings', '--default-search', 'ytsearch', '--skip-download'],
          18000
        ).catch(() => null);
        if (stdout) {
          const fallbackItems = stdout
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
                  thumbnail: d.thumbnails ? d.thumbnails[d.thumbnails.length - 1]?.url : `https://i.ytimg.com/vi/${d.id}/hqdefault.jpg`,
                  views: d.view_count || 0,
                  isLyricsMatch: true,
                  confidence: 85,
                  matchedSnippet: query,
                };
              } catch {
                return null;
              }
            })
            .filter(Boolean)
            .filter((item) => isYouTubeId(item.id));
          resolvedSongs.push(...fallbackItems.slice(0, 6));
        }
      }

      const payload = { query, count: resolvedSongs.length, results: resolvedSongs };
      setCachedLyricsSearch(cacheKey, payload);
      res.json(payload);
    } catch (err) {
      console.error('[LyricsSearch Error]', err.message);
      res.status(500).json({ error: 'Lyrics search failed' });
    }
  });

  router.get('/api/lyrics/:videoId', async (req, res) => {
    const { videoId } = req.params;
    const titleHint = readTitleHint(req.query.title);
    const artistHint = readTitleHint(req.query.artist);

    if (!isYouTubeId(videoId)) {
      return res.json({ title: '', artist: '', synced: false, lines: [] });
    }

    try {
      const stdout = await runYtDlp(
        [`https://www.youtube.com/watch?v=${videoId}`, '--dump-json', '--no-warnings', '--skip-download'],
        15000
      );
      const data = JSON.parse(stdout);
      const title = data.title || titleHint || '';
      const artist = data.channel || data.uploader || artistHint || '';

      let subtitles = null;
      if (data.subtitles && Object.keys(data.subtitles).length > 0) subtitles = data.subtitles;
      else if (data.automatic_captions && Object.keys(data.automatic_captions).length > 0) subtitles = data.automatic_captions;

      if (subtitles) {
        const lang = subtitles.en || subtitles[Object.keys(subtitles)[0]];
        if (lang) {
          const sub = lang.find((s) => s.ext === 'json3') || lang.find((s) => s.ext === 'vtt') || lang[0];
          if (sub && sub.url) {
            const subRes = await fetchText(sub.url, 8000, 3, 2 * 1024 * 1024);
            if (subRes) {
              try {
                const subData = JSON.parse(subRes);
                if (subData.events) {
                  const lines = subData.events
                    .filter((e) => e.segs && e.segs.length > 0)
                    .map((e) => ({ time: (e.tStartMs || 0) / 1000, text: e.segs.map((s) => s.utf8).join('').trim() }))
                    .filter((l) => l.text && l.text !== '\n');
                  if (lines.length > 0) return res.json({ title, artist, synced: true, lines });
                }
              } catch {
                const lines = subRes
                  .split('\n')
                  .filter((l) => l.trim() && !l.includes('-->') && !l.match(/^\d+$/))
                  .map((l) => ({ time: 0, text: l.trim() }));
                if (lines.length > 0) return res.json({ title, artist, synced: false, lines });
              }
            }
          }
        }
      }

      try {
        const cleanTitle = (title || '').replace(/\(.*?\)|\[.*?\]/g, '').replace(/official|video|audio|lyrics?|full song/gi, '').trim();
        const cleanArt = (artist || '').replace(/\(.*?\)|- topic/gi, '').trim();
        if (cleanTitle) {
          const lrcData = await fetchJson(
            `https://lrclib.net/api/get?track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(cleanArt)}`,
            4500
          );
          if (lrcData) {
            if (lrcData.syncedLyrics) {
              const lines = parseLrcLines(lrcData.syncedLyrics);
              if (lines.length > 0) {
                return res.json({ title: lrcData.trackName || title, artist: lrcData.artistName || artist, synced: true, lines });
              }
            }
            if (lrcData.plainLyrics) {
              const lines = lrcData.plainLyrics.split('\n').map((l) => l.trim()).filter(Boolean).map((text) => ({ time: 0, text }));
              if (lines.length > 0) {
                return res.json({ title: lrcData.trackName || title, artist: lrcData.artistName || artist, synced: false, lines });
              }
            }
          }
        }
      } catch {}

      res.json({ title, artist, synced: false, lines: [] });
    } catch (err) {
      console.error('[Lyrics]', err.message);
      res.status(500).json({ error: 'Failed to fetch lyrics' });
    }
  });

  router.get('/api/download/:videoId', downloadLimiter, async (req, res) => {
    const rawId = req.params.videoId;
    const videoId = extractYouTubeId(rawId) || rawId;

    if (!isYouTubeId(videoId)) {
      return res.status(400).json({ error: 'Invalid YouTube ID' });
    }
    if (!tryReserveInteractiveSlot()) {
      return res.status(429).json({ error: 'Too many downloads in progress. Please try again shortly.' });
    }

    const tempPrefix = path.join(TEMP_DOWNLOADS_DIR, `dl_${videoId}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`);
    const ac = new AbortController();
    let cleaned = false;
    let activeChild = null;
    let activeReadStream = null;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (activeReadStream) {
        try { activeReadStream.destroy(); } catch {}
        activeReadStream = null;
      }
      releaseDownloadSlot();
      let files = [];
      try {
        files = fs.readdirSync(TEMP_DOWNLOADS_DIR);
      } catch {
        return;
      }
      const prefix = path.basename(tempPrefix);
      for (const file of files) {
        if (!file.startsWith(prefix)) continue;
        try {
          fs.unlinkSync(path.join(TEMP_DOWNLOADS_DIR, file));
        } catch {}
      }
    };

    const abortDownload = () => {
      if (res.writableFinished) return;
      ac.abort();
      if (activeChild) killChildProcess(activeChild);
      cleanup();
    };
    req.on('close', abortDownload);
    res.on('close', abortDownload);

    try {
      await whenYtDlpReady();
      if (ac.signal.aborted) return cleanup();

      const hintedTitle = readTitleHint(req.query.title);
      const hintedArtist = readTitleHint(req.query.artist);
      const dlFormat = req.query.format === 'video' ? 'video' : 'audio';
      const ALLOWED_AUDIO_Q = ['128', '192', '256', '320'];
      const ALLOWED_VIDEO_Q = ['360', '480', '720', '1080', '1440', '2160'];
      let dlQuality =
        dlFormat === 'audio'
          ? ALLOWED_AUDIO_Q.includes(req.query.quality) ? req.query.quality : '192'
          : ALLOWED_VIDEO_Q.includes(req.query.quality) ? req.query.quality : '1080';

      const isVideo = dlFormat === 'video';
      const fileExt = isVideo ? 'mp4' : 'mp3';

      let info = {};
      try {
        const infoStdout = await runYtDlp(
          [`https://www.youtube.com/watch?v=${videoId}`, '--dump-json', '--no-warnings', '--skip-download'],
          12000,
          isVideo ? VIDEO_YTDLP_ARGS : BASE_YTDLP_ARGS,
          ac.signal
        );
        if (infoStdout) info = JSON.parse(infoStdout) || {};
      } catch {}

      if (ac.signal.aborted) return cleanup();

      const requestedQuality = dlQuality;
      if (isVideo) {
        const availMaxHeight = parseAvailableHeights(info).maxHeight;
        if (availMaxHeight > 0 && Number(dlQuality) > availMaxHeight) {
          dlQuality = String(availMaxHeight);
        }
      }

      const safeTitle = buildTrackFilename(
        info.title || hintedTitle,
        info.artist || info.creator || info.uploader || info.channel || hintedArtist,
        videoId
      );

      const dlArgs = isVideo
        ? [
            ...VIDEO_YTDLP_ARGS,
            '--ffmpeg-location', FFMPEG_PATH,
            '--no-part',
            '--no-progress',
            '--format-sort', 'res,fps',
            '-f', `bestvideo[height<=${dlQuality}]+bestaudio/best[height<=${dlQuality}]/bestvideo+bestaudio/best`,
            '--merge-output-format', 'mp4',
            '-o', `${tempPrefix}.%(ext)s`,
            `https://www.youtube.com/watch?v=${videoId}`,
          ]
        : [
            ...BASE_YTDLP_ARGS,
            '--ffmpeg-location', FFMPEG_PATH,
            '--no-part',
            '--no-progress',
            '-f', 'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best',
            '-x', '--audio-format', 'mp3',
            '--audio-quality', `${dlQuality}K`,
            '-o', `${tempPrefix}.%(ext)s`,
            `https://www.youtube.com/watch?v=${videoId}`,
          ];

      const execTimeout = isVideo ? 600000 : 180000;
      const ytDlpBin = getState().ytDlpPath;

      activeChild = execFile(
        ytDlpBin,
        dlArgs,
        { timeout: execTimeout, windowsHide: true, maxBuffer: 10 * 1024 * 1024, signal: ac.signal },
        async (err, _stdout, stderr) => {
          activeChild = null;
          if (ac.signal.aborted) return cleanup();

          const targetFile = findDownloadOutput(tempPrefix);
          if (err || !targetFile) {
            console.error('[Download Error]', err ? `${err.message}: ${String(stderr || '').trim()}` : 'File creation failed');
            cleanup();
            if (!res.headersSent) res.status(500).json({ error: `${isVideo ? 'Video' : 'MP3'} download failed` });
            return;
          }

          let stat;
          try {
            stat = fs.statSync(targetFile);
          } catch {
            cleanup();
            if (!res.headersSent) res.status(500).json({ error: `${isVideo ? 'Video' : 'MP3'} download failed` });
            return;
          }

          const actualExt = (path.extname(targetFile).replace(/^\./, '') || fileExt).toLowerCase();
          const outExt = isVideo ? (['mp4', 'mkv', 'webm', 'mov'].includes(actualExt) ? actualExt : 'mp4') : 'mp3';
          const outContentType = isVideo
            ? outExt === 'webm' ? 'video/webm' : outExt === 'mkv' ? 'video/x-matroska' : 'video/mp4'
            : 'audio/mpeg';

          let videoAvailable = null;
          let videoHeight = null;
          if (isVideo) {
            const probe = await probeVideoStreamAsync(targetFile, ac.signal);
            if (ac.signal.aborted) return cleanup();
            videoAvailable = probe.hasVideo;
            videoHeight = probe.height;
          }

          const asciiFallback =
            safeTitle.replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '').replace(/\s+/g, ' ').trim() || `MusicFlow_${videoId}`;
          const encodedFilename = encodeURIComponent(`${safeTitle}.${outExt}`);

          if (res.headersSent || ac.signal.aborted) return cleanup();
          res.setHeader('Content-Type', outContentType);
          res.setHeader('Content-Length', stat.size);
          res.setHeader('Content-Disposition', `attachment; filename="${asciiFallback}.${outExt}"; filename*=UTF-8''${encodedFilename}`);
          res.setHeader('Access-Control-Expose-Headers', 'X-Video-Available, X-Video-Height, X-Video-Requested, Content-Disposition');
          if (isVideo) {
            res.setHeader('X-Video-Available', videoAvailable === false ? 'false' : videoAvailable === true ? 'true' : 'unknown');
            if (typeof videoHeight === 'number' && videoHeight > 0) {
              res.setHeader('X-Video-Height', String(videoHeight));
            }
            res.setHeader('X-Video-Requested', String(requestedQuality));
          }
          res.setHeader('Cache-Control', 'no-store');

          const stream = fs.createReadStream(targetFile);
          activeReadStream = stream;
          stream.pipe(res);
          stream.on('close', () => {
            if (activeReadStream === stream) activeReadStream = null;
            if (res.writableFinished) cleanup();
          });
          res.on('finish', cleanup);
          stream.on('error', (sErr) => {
            console.error('[Stream Error]', sErr.message);
            try { res.destroy(sErr); } catch {}
            cleanup();
          });
        }
      );
    } catch (err) {
      console.error('[Download Exception]', err.message);
      cleanup();
      if (!res.headersSent) res.status(500).json({ error: 'Download failed' });
    }
  });

  router.post('/api/playlist-download', downloadLimiter, (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const rawTracks = Array.isArray(body.tracks) ? body.tracks : [];

    const seen = new Set();
    const tracks = [];
    for (const t of rawTracks) {
      const id = t && typeof t.id === 'string' ? t.id : null;
      if (!id || !isYouTubeId(id) || seen.has(id)) continue;
      seen.add(id);
      tracks.push({
        id,
        title: typeof t.title === 'string' ? t.title.slice(0, 200) : id,
        artist: readTitleHint(t.artist || t.channel),
      });
      if (tracks.length >= MAX_PLAYLIST_TRACKS) break;
    }

    if (!tracks.length) {
      return res.status(400).json({ error: 'No downloadable YouTube tracks in this playlist.' });
    }

    for (const job of playlistJobs.values()) {
      if (job.status === 'downloading' || job.status === 'zipping' || job.status === 'queued') {
        return res.status(409).json({ error: 'Another playlist download is already running.', jobId: job.id });
      }
    }

    pruneJobs();

    const id = `pl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const workDir = path.join(TEMP_DOWNLOADS_DIR, id);
    try {
      fs.mkdirSync(workDir, { recursive: true });
    } catch {
      return res.status(500).json({ error: 'Could not create a working folder for the download.' });
    }

    const job = {
      id,
      name: buildSafeFilename(body.name || 'Playlist'),
      tracks,
      total: tracks.length,
      completed: 0,
      failed: 0,
      failedTitles: [],
      status: 'queued',
      current: null,
      error: null,
      zipPath: null,
      zipSize: 0,
      workDir,
      cancelled: false,
      abortController: new AbortController(),
      createdAt: Date.now(),
      touchedAt: Date.now(),
    };
    playlistJobs.set(id, job);

    runPlaylistJob(job).catch((err) => {
      console.error('[Playlist Job]', err);
      job.status = 'error';
      job.error = 'Unexpected server error.';
      job.touchedAt = Date.now();
      try { if (job.workDir && fs.existsSync(job.workDir)) fs.rmSync(job.workDir, { recursive: true, force: true }); } catch {}
    });

    res.json({ jobId: id, total: job.total, skipped: rawTracks.length - tracks.length });
  });

  router.get('/api/playlist-download/:jobId', (req, res) => {
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) return res.status(404).json({ error: 'Job not found or expired.' });
    const job = playlistJobs.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found or expired.' });
    job.touchedAt = Date.now();
    res.json({
      jobId: job.id,
      status: job.status,
      total: job.total,
      completed: job.completed,
      failed: job.failed,
      failedTitles: job.failedTitles.slice(0, 10),
      current: job.current,
      error: job.error,
      size: job.zipSize,
    });
  });

  router.post('/api/playlist-download/:jobId/cancel', (req, res) => {
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) return res.status(404).json({ error: 'Job not found or expired.' });
    const job = playlistJobs.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found or expired.' });
    job.cancelled = true;
    job.abortController.abort();
    job.touchedAt = Date.now();
    if (job.status === 'ready' || job.status === 'downloaded') {
      try { if (job.zipPath && fs.existsSync(job.zipPath)) fs.unlinkSync(job.zipPath); } catch {}
      job.zipPath = null;
      job.status = 'cancelled';
    }
    res.json({ ok: true });
  });

  router.get('/api/playlist-download/:jobId/file', (req, res) => {
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) return res.status(404).json({ error: 'Job not found or expired.' });
    const job = playlistJobs.get(jobId);
    if (!job) return res.status(404).json({ error: 'Job not found or expired.' });
    const deliverable = job.status === 'ready' || job.status === 'downloaded';
    if (!deliverable || !job.zipPath || !fs.existsSync(job.zipPath)) {
      return res.status(409).json({ error: 'Archive is not ready yet.' });
    }

    let stat;
    try {
      stat = fs.statSync(job.zipPath);
    } catch {
      return res.status(500).json({ error: 'Archive is no longer available.' });
    }

    const asciiFallback = job.name.replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '').trim() || 'Playlist';
    const encoded = encodeURIComponent(`${job.name}.zip`);

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', stat.size);
    res.setHeader('Content-Disposition', `attachment; filename="${asciiFallback}.zip"; filename*=UTF-8''${encoded}`);
    res.setHeader('Cache-Control', 'no-store');

    const stream = fs.createReadStream(job.zipPath);
    stream.pipe(res);
    stream.on('error', (err) => {
      console.error('[Playlist Zip Stream]', err.message);
      try { res.destroy(err); } catch {}
    });

    const markDelivered = () => {
      if (job.status === 'ready') job.status = 'downloaded';
      job.touchedAt = Date.now();
    };

    let sent = 0;
    stream.on('data', (chunk) => { sent += chunk.length; });
    res.on('finish', markDelivered);
    res.on('close', () => { if (sent === stat.size) markDelivered(); });
  });

  return router;
}

module.exports = { createMediaRouter };
