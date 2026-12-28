'use strict';

const express = require('express');
const {
  createRateLimiter,
  isYouTubeId,
  getSearchQuery,
  extractYouTubeId,
} = require('../middleware/security');
const { getCached, setCache, mapConcurrent } = require('../services/cache');
const { runYtDlp } = require('../services/ytdlp');
const {
  resolveYouTubeVideo,
  scoreSong,
  performSingleSmartSearch,
} = require('../services/searchHelpers');

function parseYtSearchLines(stdout) {
  if (!stdout) return [];
  return stdout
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
}

function createReqSignal(req, res) {
  const ac = new AbortController();
  const onClose = () => {
    if (!res.writableFinished) ac.abort();
  };
  req.on('close', onClose);
  res.once('finish', () => req.removeListener('close', onClose));
  return ac.signal;
}

function createSearchRouter() {
  const router = express.Router();
  const searchLimiter = createRateLimiter({ windowMs: 60000, max: 90, name: 'search' });
  const resolveLimiter = createRateLimiter({ windowMs: 60000, max: 45, name: 'resolve' });

  router.get('/api/search', searchLimiter, async (req, res) => {
    const query = getSearchQuery(req.query.q);
    if (!query) return res.status(400).json({ error: 'Missing q' });
    const rawLimit = parseInt(req.query.limit, 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(25, rawLimit) : 15;

    const cacheKey = `search_${query.toLowerCase()}`;
    const cached = getCached(cacheKey);
    if (cached && (cached.length >= limit || cached.length < 15)) {
      return res.json(cached.slice(0, limit));
    }

    const signal = createReqSignal(req, res);
    const directVideoId = extractYouTubeId(query);
    if (directVideoId) {
      try {
        const song = await resolveYouTubeVideo(directVideoId);
        if (signal.aborted) return;
        if (song) {
          let related = [];
          try {
            const stdout = await runYtDlp(
              [
                `ytsearch6:${song.title} similar`,
                '--dump-json',
                '--flat-playlist',
                '--no-warnings',
                '--default-search',
                'ytsearch',
                '--skip-download',
              ],
              12000,
              undefined,
              signal
            ).catch(() => null);
            related = parseYtSearchLines(stdout).filter((item) => item.id !== directVideoId);
          } catch {}

          const finalResults = [song, ...related];
          setCache(cacheKey, finalResults);
          if (!res.headersSent) return res.json(finalResults.slice(0, limit));
          return;
        }
      } catch (e) {
        console.warn('[Search] Direct YouTube Link resolution failed:', e.message);
      }
    }

    try {
      const fetchCount = Math.max(15, limit);
      const stdout = await runYtDlp(
        [
          `ytsearch${fetchCount}:${query}`,
          '--dump-json',
          '--flat-playlist',
          '--no-warnings',
          '--default-search',
          'ytsearch',
          '--skip-download',
        ],
        25000,
        undefined,
        signal
      );

      if (signal.aborted || res.headersSent) return;
      if (!stdout) return res.json([]);
      const results = parseYtSearchLines(stdout);
      results.sort((a, b) => scoreSong(b, query, true) - scoreSong(a, query, true));

      const seen = new Set();
      const uniqueResults = [];
      for (const r of results) {
        if (!seen.has(r.id)) {
          seen.add(r.id);
          uniqueResults.push(r);
        }
      }

      if (limit <= 15 || uniqueResults.length > 0) setCache(cacheKey, uniqueResults);
      res.json(uniqueResults.slice(0, limit));
    } catch (err) {
      if (signal.aborted || res.headersSent) return;
      console.error('[Search]', err.message);
      res.status(500).json({ error: 'Search failed' });
    }
  });

  router.get('/api/resolve-link', resolveLimiter, async (req, res) => {
    const rawUrl = req.query.url;
    if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.trim()) {
      return res.status(400).json({ error: 'Missing url parameter' });
    }

    const videoId = extractYouTubeId(rawUrl);
    if (!videoId) {
      return res.status(400).json({ error: 'Could not extract valid YouTube video ID from URL' });
    }

    try {
      const song = await resolveYouTubeVideo(videoId);
      if (!song) {
        return res.status(404).json({ error: 'YouTube video not found or unavailable' });
      }
      res.json({ success: true, song });
    } catch (err) {
      console.error('[ResolveLink]', err.message);
      res.status(500).json({ error: 'Failed to resolve YouTube link' });
    }
  });

  router.get('/api/smart-search', searchLimiter, async (req, res) => {
    const query = getSearchQuery(req.query.q);
    const preferOfficial = req.query.official !== '0';
    if (!query) return res.status(400).json({ error: 'Missing q' });

    try {
      const result = await performSingleSmartSearch(query, preferOfficial);
      if (!result || !result.bestMatch) return res.status(404).json({ error: 'No match found' });
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Smart search failed' });
    }
  });

  router.post('/api/batch-search', searchLimiter, async (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const queries = body.queries;
    const preferOfficial = body.preferOfficial !== false;

    if (!Array.isArray(queries) || queries.length === 0) {
      return res.status(400).json({ error: 'Queries array is required' });
    }

    const cleanQueries = queries
      .map((q) => getSearchQuery(q))
      .filter(Boolean)
      .slice(0, 40);

    if (!cleanQueries.length) {
      return res.status(400).json({ error: 'Queries array is required' });
    }

    try {
      const resolvedList = await mapConcurrent(cleanQueries, 4, async (q) => {
        const r = await performSingleSmartSearch(q, preferOfficial);
        return r ? { query: q, song: r.bestMatch, candidates: r.candidates } : null;
      });

      const successful = resolvedList.filter(Boolean);
      res.json({
        total: cleanQueries.length,
        found: successful.length,
        results: successful,
      });
    } catch (err) {
      console.error('[BatchSearch]', err.message);
      res.status(500).json({ error: 'Batch search failed' });
    }
  });

  router.get('/api/recommendations', searchLimiter, async (req, res) => {
    const seedArtists = req.query.seedArtists
      ? String(req.query.seedArtists).split(',').map((s) => getSearchQuery(s)).filter(Boolean).slice(0, 3)
      : [];
    const seedQueries = req.query.seedQueries
      ? String(req.query.seedQueries).split(',').map((s) => getSearchQuery(s)).filter(Boolean).slice(0, 3)
      : [];

    const cacheKey = `rec_${[...seedArtists].sort().join('_')}_${[...seedQueries].sort().join('_')}`;
    const cached = getCached(cacheKey);
    if (cached) return res.json(cached);

    const year = new Date().getFullYear();
    let searchPrompts = [];
    if (seedArtists.length > 0) {
      seedArtists.forEach((artist) => {
        searchPrompts.push(`ytsearch8:${artist} best songs playlist`);
        searchPrompts.push(`ytsearch6:songs similar to ${artist}`);
      });
    }
    if (seedQueries.length > 0) {
      seedQueries.slice(0, 2).forEach((track) => {
        searchPrompts.push(`ytsearch6:${track} similar music`);
      });
    }
    if (searchPrompts.length === 0) {
      searchPrompts = [
        `ytsearch10:top global music hits ${year}`,
        `ytsearch10:latest top bollywood songs ${year}`,
        'ytsearch8:trending songs playlist',
      ];
    }

    const signal = createReqSignal(req, res);
    try {
      const rawResults = await mapConcurrent(searchPrompts.slice(0, 4), 3, async (prompt) => {
        if (signal.aborted) return [];
        try {
          const stdout = await runYtDlp(
            [prompt, '--dump-json', '--flat-playlist', '--no-warnings', '--default-search', 'ytsearch', '--skip-download'],
            18000,
            undefined,
            signal
          );
          return parseYtSearchLines(stdout);
        } catch {
          return [];
        }
      });
      if (signal.aborted || res.headersSent) return;

      const seen = new Set();
      const allSongs = [];
      rawResults.flat().forEach((s) => {
        if (s && s.id && !seen.has(s.id)) {
          seen.add(s.id);
          const dur = Number(s.duration) || 0;
          if (!dur || (dur >= 30 && dur <= 1800)) allSongs.push(s);
        }
      });

      for (let i = allSongs.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [allSongs[i], allSongs[j]] = [allSongs[j], allSongs[i]];
      }

      const finalRecommendations = allSongs.slice(0, 24);
      setCache(cacheKey, finalRecommendations);
      res.json(finalRecommendations);
    } catch (err) {
      console.error('[Recommendations]', err.message);
      res.status(500).json({ error: 'Failed to fetch recommendations' });
    }
  });

  router.get('/api/suggestions', searchLimiter, async (req, res) => {
    const query = getSearchQuery(req.query.q);
    if (!query) return res.json([]);

    const cacheKey = `sug_${query.toLowerCase()}`;
    const cached = getCached(cacheKey);
    if (cached) return res.json(cached);

    const signal = createReqSignal(req, res);
    try {
      const stdout = await runYtDlp(
        [`ytsearch5:${query}`, '--dump-json', '--flat-playlist', '--no-warnings', '--default-search', 'ytsearch', '--skip-download'],
        12000,
        undefined,
        signal
      );
      if (signal.aborted || res.headersSent) return;
      if (!stdout) return res.json([]);

      const results = stdout
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          try {
            const d = JSON.parse(line);
            return { id: d.id, title: d.title || 'Unknown', channel: d.channel || d.uploader || '' };
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .filter((item) => isYouTubeId(item.id));

      setCache(cacheKey, results);
      res.json(results);
    } catch {
      res.json([]);
    }
  });

  router.post('/api/mood-mix', searchLimiter, async (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const queries = body.queries;
    const energy = Number.isFinite(Number(body.energy)) ? Number(body.energy) : 2;

    if (!Array.isArray(queries) || queries.length === 0) {
      return res.status(400).json({ error: 'Queries array is required' });
    }

    const cleanQueries = queries.map((q) => getSearchQuery(q)).filter(Boolean).slice(0, 6);
    if (!cleanQueries.length) {
      return res.status(400).json({ error: 'Queries array is required' });
    }

    const signal = createReqSignal(req, res);
    try {
      const rawResults = await mapConcurrent(cleanQueries, 4, async (query) => {
        if (signal.aborted) return [];
        try {
          const stdout = await runYtDlp(
            [`ytsearch8:${query}`, '--dump-json', '--flat-playlist', '--no-warnings', '--default-search', 'ytsearch', '--skip-download'],
            15000,
            undefined,
            signal
          );
          return parseYtSearchLines(stdout);
        } catch {
          return [];
        }
      });
      if (signal.aborted || res.headersSent) return;

      const seen = new Set();
      const allSongs = [];
      rawResults.flat().forEach((s) => {
        if (s && s.id && !seen.has(s.id)) {
          seen.add(s.id);
          const dur = Number(s.duration) || 0;
          if (!dur || (dur >= 30 && dur <= 1800)) allSongs.push(s);
        }
      });

      const scored = allSongs
        .map((item) => ({ item, score: scoreSong(item, cleanQueries[0] || '', true) }))
        .sort((a, b) => b.score - a.score);

      let filtered = scored.map((s) => s.item);
      if (energy <= 1) filtered = filtered.filter((s) => !s.duration || s.duration >= 90);
      else if (energy >= 4) filtered = filtered.filter((s) => !s.duration || s.duration <= 420);

      const top = filtered.slice(0, 24);
      for (let i = top.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [top[i], top[j]] = [top[j], top[i]];
      }

      res.json({ total: allSongs.length, results: top.slice(0, 20) });
    } catch (err) {
      console.error('[MoodMix]', err.message);
      res.status(500).json({ error: 'Mood mix generation failed' });
    }
  });

  router.post('/api/smart-playlist', searchLimiter, async (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const prompt = getSearchQuery(body.prompt);
    const tags = Array.isArray(body.tags)
      ? body.tags.map((t) => getSearchQuery(t)).filter(Boolean).slice(0, 10)
      : [];
    const language = getSearchQuery(body.language).toLowerCase();
    const mood = getSearchQuery(body.mood).toLowerCase();
    const energy = parseInt(body.energy, 10) || 2;
    const count = Math.min(Math.max(parseInt(body.count, 10) || 15, 5), 40);

    if (!prompt && tags.length === 0 && !mood) {
      return res.status(400).json({ error: 'A custom choice prompt or vibe tags are required' });
    }

    const basePrompt = prompt || [mood, ...tags].filter(Boolean).join(' ');
    const queries = [basePrompt, `${basePrompt} playlist hits`];
    if (language && language !== 'all' && !basePrompt.toLowerCase().includes(language)) {
      queries.push(`${basePrompt} ${language} songs`);
    }
    queries.push(`${basePrompt} best official songs`);
    if (energy <= 1) queries.push(`${basePrompt} calm slow relaxing acoustic`);
    else if (energy >= 3) queries.push(`${basePrompt} high energy upbeat bass`);

    const signal = createReqSignal(req, res);
    try {
      const rawResults = await mapConcurrent(queries.slice(0, 5), 4, async (query) => {
        if (signal.aborted) return [];
        try {
          const stdout = await runYtDlp(
            [`ytsearch10:${query}`, '--dump-json', '--flat-playlist', '--no-warnings', '--default-search', 'ytsearch', '--skip-download'],
            18000,
            undefined,
            signal
          );
          return parseYtSearchLines(stdout);
        } catch {
          return [];
        }
      });
      if (signal.aborted || res.headersSent) return;

      const seen = new Set();
      const allSongs = [];
      rawResults.flat().forEach((s) => {
        if (s && s.id && !seen.has(s.id)) {
          seen.add(s.id);
          const dur = Number(s.duration) || 0;
          if (!dur || (dur >= 30 && dur <= 1800)) allSongs.push(s);
        }
      });

      const scored = allSongs
        .map((item) => ({ item, score: scoreSong(item, basePrompt, true) }))
        .sort((a, b) => b.score - a.score);

      let filtered = scored.map((s) => s.item);
      if (energy <= 1) filtered = filtered.filter((s) => !s.duration || s.duration >= 90);
      else if (energy >= 4) filtered = filtered.filter((s) => !s.duration || s.duration <= 420);

      const pLower = basePrompt.toLowerCase();
      let emoji = '✨';
      let title = '';
      if (/romantic|love|heart|pyar|ishq|mohabbat/.test(pLower)) { emoji = '❤️'; title = 'Romantic Melodies'; }
      else if (/gym|workout|beast|fitness|lift|training/.test(pLower)) { emoji = '🔥'; title = 'Gym Beast Mode'; }
      else if (/phonk|bass|drift|drive|night drive/.test(pLower)) { emoji = '⚡'; title = 'Midnight Drive Phonk'; }
      else if (/sad|breakup|cry|heartbreak|melancholy|pain|alone/.test(pLower)) { emoji = '💔'; title = 'Sad & Emotional Hours'; }
      else if (/happy|upbeat|joy|feel good|celebrate|vibes/.test(pLower)) { emoji = '☀️'; title = 'Feel Good & Upbeat'; }
      else if (/lofi|lo-fi|chill|relax|peace|calm|study|sleep/.test(pLower)) { emoji = '☕'; title = 'Late Night Chill & Lofi'; }
      else if (/party|dance|club|banger|dj|edm/.test(pLower)) { emoji = '🎉'; title = 'Ultimate Party Hits'; }
      else if (/retro|90s|80s|2000s|nostalgia|old is gold|vintage/.test(pLower)) { emoji = '🕰️'; title = 'Golden Era Classics'; }
      else if (/punjabi|bhangra|sidhu|karan/.test(pLower)) { emoji = '🔥'; title = 'Punjabi Fire Bangers'; }
      else if (/bollywood|hindi|arijit/.test(pLower)) { emoji = '🎶'; title = 'Bollywood Soul & Hits'; }
      else if (/rock|metal|guitar/.test(pLower)) { emoji = '🎸'; title = 'Rock & Anthems'; }
      else {
        const words = basePrompt.split(/\s+/).slice(0, 5).map((w) => w.charAt(0).toUpperCase() + w.slice(1));
        title = words.join(' ') + ' Mix';
      }

      if (typeof body.title === 'string' && body.title.trim()) {
        title = body.title.trim().slice(0, 120);
      }

      const selectedSongs = filtered.slice(0, count);
      res.json({
        success: true,
        title,
        emoji,
        description: `Generated for "${basePrompt}" • ${selectedSongs.length} tracks`,
        total: selectedSongs.length,
        songs: selectedSongs,
      });
    } catch (err) {
      console.error('[SmartPlaylist]', err.message);
      res.status(500).json({ error: 'Smart playlist generation failed' });
    }
  });

  router.get('/api/song-radio/:videoId', searchLimiter, async (req, res) => {
    const { videoId } = req.params;
    if (!isYouTubeId(videoId)) return res.status(400).json({ error: 'Invalid YouTube ID' });

    const cacheKey = `radio_${videoId}`;
    const cached = getCached(cacheKey);
    if (cached) return res.json(cached);

    const signal = createReqSignal(req, res);
    try {
      let songTitle = '';
      let songChannel = '';
      try {
        const infoOut = await runYtDlp(
          [`https://www.youtube.com/watch?v=${videoId}`, '--dump-json', '--no-warnings', '--skip-download'],
          12000,
          undefined,
          signal
        ).catch(() => null);
        if (signal.aborted) return;
        if (infoOut) {
          const d = JSON.parse(infoOut);
          songTitle = d.title || '';
          songChannel = d.channel || d.uploader || '';
        }
      } catch {}

      const queries = [];
      if (songTitle) queries.push(`ytsearch12:${songTitle} similar songs`);
      if (songChannel) queries.push(`ytsearch8:${songChannel} best songs`);
      if (songTitle) queries.push(`ytsearch8:songs like ${songTitle}`);

      const allResults = [];
      const seen = new Set([videoId]);
      for (const q of queries.slice(0, 2)) {
        if (signal.aborted) return;
        try {
          const stdout = await runYtDlp(
            [q, '--dump-json', '--flat-playlist', '--no-warnings', '--default-search', 'ytsearch', '--skip-download'],
            18000,
            undefined,
            signal
          ).catch(() => null);
          const items = parseYtSearchLines(stdout).filter(
            (item) => !seen.has(item.id) && (!item.duration || (item.duration >= 60 && item.duration <= 600))
          );
          items.forEach((it) => {
            seen.add(it.id);
            allResults.push(it);
          });
        } catch {}
      }

      allResults.sort((a, b) => scoreSong(b, songTitle, true) - scoreSong(a, songTitle, true));
      const radio = allResults.slice(0, 25);
      setCache(cacheKey, radio);
      res.json(radio);
    } catch (err) {
      console.error('[Song Radio]', err.message);
      res.status(500).json({ error: 'Failed to generate radio' });
    }
  });

  router.get('/api/artist-radio', searchLimiter, async (req, res) => {
    const artist = getSearchQuery(req.query.artist);
    if (!artist) return res.status(400).json({ error: 'Missing artist' });

    const cacheKey = `artist_radio_${artist.toLowerCase()}`;
    const cached = getCached(cacheKey);
    if (cached) return res.json(cached);

    const signal = createReqSignal(req, res);
    try {
      const queries = [`ytsearch15:${artist} best songs official`, `ytsearch10:${artist} top hits playlist`];
      const allResults = [];
      const seen = new Set();
      for (const q of queries) {
        if (signal.aborted) return;
        try {
          const stdout = await runYtDlp(
            [q, '--dump-json', '--flat-playlist', '--no-warnings', '--default-search', 'ytsearch', '--skip-download'],
            18000,
            undefined,
            signal
          ).catch(() => null);
          const items = parseYtSearchLines(stdout).filter(
            (item) => !seen.has(item.id) && (!item.duration || (item.duration >= 60 && item.duration <= 600))
          );
          items.forEach((it) => {
            seen.add(it.id);
            allResults.push(it);
          });
        } catch {}
      }

      allResults.sort((a, b) => scoreSong(b, artist, true) - scoreSong(a, artist, true));
      const radio = allResults.slice(0, 30);
      setCache(cacheKey, radio);
      res.json(radio);
    } catch (err) {
      console.error('[Artist Radio]', err.message);
      res.status(500).json({ error: 'Failed to generate artist radio' });
    }
  });

  router.get('/api/trending', searchLimiter, async (req, res) => {
    const year = new Date().getFullYear();
    const trendingQueries = {
      global: [`ytsearch20:top global music hits ${year}`, `ytsearch15:trending songs viral ${year}`],
      india: [`ytsearch20:top hindi songs ${year} latest hits`, `ytsearch15:trending bollywood songs ${year}`],
      punjabi: [`ytsearch15:top punjabi songs ${year} hits`, `ytsearch10:latest punjabi hits ${year}`],
      kpop: [`ytsearch15:kpop hits ${year} trending`, `ytsearch10:top kpop songs ${year}`],
      english: [`ytsearch15:top english pop songs ${year} trending`, `ytsearch15:billboard hot 100 hits ${year}`],
    };

    const rawRegion = String(req.query.region || 'global').toLowerCase();
    const region = Object.prototype.hasOwnProperty.call(trendingQueries, rawRegion) ? rawRegion : 'global';
    const cacheKey = `trending_${region}`;
    const cached = getCached(cacheKey);
    if (cached) return res.json(cached);

    const signal = createReqSignal(req, res);
    const allResults = [];
    const seen = new Set();
    try {
      for (const q of trendingQueries[region]) {
        if (signal.aborted) return;
        try {
          const stdout = await runYtDlp(
            [q, '--dump-json', '--flat-playlist', '--no-warnings', '--default-search', 'ytsearch', '--skip-download'],
            20000,
            undefined,
            signal
          ).catch(() => null);
          const items = parseYtSearchLines(stdout).filter(
            (item) => !seen.has(item.id) && (!item.duration || (item.duration >= 60 && item.duration <= 600))
          );
          items.forEach((it) => {
            seen.add(it.id);
            allResults.push(it);
          });
        } catch {}
      }

      allResults.sort((a, b) => {
        const aV = Math.min(300, Math.log10(Number(a.views) || 1) * 30);
        const bV = Math.min(300, Math.log10(Number(b.views) || 1) * 30);
        return scoreSong(b, '', true) + bV - (scoreSong(a, '', true) + aV);
      });

      const trending = allResults.slice(0, 30);
      setCache(cacheKey, trending);
      res.json(trending);
    } catch (err) {
      console.error('[Trending]', err.message);
      res.status(500).json({ error: 'Failed to fetch trending' });
    }
  });

  router.get('/api/charts', searchLimiter, async (req, res) => {
    const year = new Date().getFullYear();
    const chartQueries = {
      global50: `ytsearch25:spotify global top 50 songs ${year} official`,
      india40: `ytsearch25:bollywood top songs ${year} latest hindi hits official`,
      viral: `ytsearch25:viral songs tiktok trending ${year}`,
      new_releases: `ytsearch25:new music releases ${year}`,
      decades90s: 'ytsearch25:90s best songs greatest hits playlist official',
      decades2000s: 'ytsearch25:2000s best songs hits playlist official',
    };

    const rawChart = String(req.query.chart || 'global50').toLowerCase();
    const chart = Object.prototype.hasOwnProperty.call(chartQueries, rawChart) ? rawChart : 'global50';
    const cacheKey = `chart_${chart}`;
    const cached = getCached(cacheKey);
    if (cached) return res.json(cached);

    const signal = createReqSignal(req, res);
    try {
      const stdout = await runYtDlp(
        [chartQueries[chart], '--dump-json', '--flat-playlist', '--no-warnings', '--default-search', 'ytsearch', '--skip-download'],
        25000,
        undefined,
        signal
      ).catch(() => null);
      if (signal.aborted || res.headersSent) return;

      if (!stdout) return res.json([]);
      const results = parseYtSearchLines(stdout).filter(
        (item) => !item.duration || (item.duration >= 60 && item.duration <= 600)
      );

      const seen = new Set();
      const unique = results.filter((r) => {
        if (seen.has(r.id)) return false;
        seen.add(r.id);
        return true;
      });
      unique.sort((a, b) => scoreSong(b, '', true) - scoreSong(a, '', true));

      const chartData = unique.slice(0, 25);
      setCache(cacheKey, chartData);
      res.json(chartData);
    } catch (err) {
      console.error('[Charts]', err.message);
      res.status(500).json({ error: 'Failed to fetch charts' });
    }
  });

  return router;
}

module.exports = { createSearchRouter };
