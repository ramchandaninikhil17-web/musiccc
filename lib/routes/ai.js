'use strict';

const express = require('express');
const { createRateLimiter, getSearchQuery } = require('../middleware/security');
const { extractAndValidateKey, callGemini } = require('../services/gemini');

function parseJsonSongArray(json) {
  const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
  const match = rawText.match(/\[[\s\S]*\]/);
  if (!match) return [];
  try {
    const parsed = JSON.parse(match[0]);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeStatusCode(err) {
  const code = Number(err && err.statusCode);
  return Number.isInteger(code) && code >= 400 && code <= 599 ? code : 500;
}

function safeAiErrorMessage(err, fallback) {
  const status = err && err.statusCode;
  if (status === 504) return 'Gemini API timeout';
  if (status === 401 || status === 403) return 'Gemini API key rejected or unauthorized';
  if (status === 429) return 'Gemini API rate limit exceeded';
  if (status === 400) return 'Invalid Gemini AI request';
  return fallback;
}

function createAiRouter() {
  const router = express.Router();
  const aiLimiter = createRateLimiter({ windowMs: 60000, max: 20, name: 'ai' });

  router.post('/api/ai/generate', aiLimiter, async (req, res) => {
    const apiKey = extractAndValidateKey(req);
    if (!apiKey) {
      return res.status(401).json({ error: 'Missing or invalid Gemini API key. Add it in Settings.' });
    }
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt) return res.status(400).json({ error: 'No prompt provided' });

    try {
      const json = await callGemini({
        apiKey,
        prompt,
        temperature: body.temperature ?? 0.7,
        maxOutputTokens: 1024,
        timeoutMs: 15000,
      });
      const text = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      res.json({ text, raw: json });
    } catch (e) {
      res.status(safeStatusCode(e)).json({ error: safeAiErrorMessage(e, 'Gemini API failed') });
    }
  });

  router.get('/api/ai/trending-discovery', aiLimiter, async (req, res) => {
    const apiKey = extractAndValidateKey(req);
    if (!apiKey) return res.status(401).json({ error: 'API key required' });
    const region = getSearchQuery(req.query.region) || 'global';
    const type = ['songs', 'movies', 'reels'].includes(req.query.type) ? req.query.type : 'songs';

    const prompts = {
      songs: `List 20 real trending songs right now (${region} region, ${new Date().toDateString()}). Focus on what's #1 on YouTube, Spotify, and social media. Include Bollywood, Hollywood, regional hits based on region. Return ONLY a JSON array: [{"title":"song name","artist":"artist name"}]. No explanation, pure JSON.`,
      movies: `List 15 recent hit movies (${region}, released in last 6 months) with their famous soundtrack songs. Return ONLY JSON: [{"title":"song name","artist":"singer","movie":"movie name"}]. Pure JSON only.`,
      reels: `List 20 songs currently most viral on Instagram Reels, YouTube Shorts and TikTok (${region}). These are the songs everyone is using for short videos. Return ONLY JSON: [{"title":"song name","artist":"artist name"}]. Pure JSON only.`,
    };

    try {
      const json = await callGemini({
        apiKey,
        prompt: prompts[type],
        temperature: 0.3,
        maxOutputTokens: 1500,
        timeoutMs: 20000,
      });
      res.json({ songs: parseJsonSongArray(json), region, type });
    } catch (e) {
      res.status(safeStatusCode(e)).json({ error: safeAiErrorMessage(e, 'AI trending discovery failed'), songs: [] });
    }
  });

  router.get('/api/ai/smart-radio', aiLimiter, async (req, res) => {
    const apiKey = extractAndValidateKey(req);
    if (!apiKey) return res.status(401).json({ error: 'API key required' });
    const title = getSearchQuery(req.query.title);
    const artist = getSearchQuery(req.query.artist);

    const prompt = `I'm listening to "${title}" by "${artist}". Recommend 15 similar songs I'd love. Mix the original artist's other hits with similar artists. Return ONLY JSON: [{"title":"song","artist":"artist"}]. Pure JSON.`;
    try {
      const json = await callGemini({ apiKey, prompt, temperature: 0.5, maxOutputTokens: 800, timeoutMs: 15000 });
      res.json({ songs: parseJsonSongArray(json) });
    } catch (e) {
      res.status(safeStatusCode(e)).json({ error: safeAiErrorMessage(e, 'AI smart radio failed'), songs: [] });
    }
  });

  router.get('/api/ai/song-info', aiLimiter, async (req, res) => {
    const apiKey = extractAndValidateKey(req);
    if (!apiKey) return res.status(401).json({ error: 'API key required' });
    const title = getSearchQuery(req.query.title);
    const artist = getSearchQuery(req.query.artist);

    const prompt = `Give me a brief, engaging description of the song "${title}" by "${artist}". Include: release year, genre, what makes it special, mood, and 1 fun fact. Keep it under 80 words, conversational tone. No bullet points.`;
    try {
      const json = await callGemini({ apiKey, prompt, temperature: 0.7, maxOutputTokens: 200, timeoutMs: 10000 });
      const info = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      res.json({ info });
    } catch (e) {
      res.status(safeStatusCode(e)).json({ error: safeAiErrorMessage(e, 'AI song info failed'), info: '' });
    }
  });

  router.post('/api/ai/playlist-gen', aiLimiter, async (req, res) => {
    const apiKey = extractAndValidateKey(req);
    if (!apiKey) return res.status(401).json({ error: 'API key required' });
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const userPrompt = getSearchQuery(body.prompt);
    if (!userPrompt) return res.status(400).json({ error: 'No prompt' });

    const prompt = `Create a music playlist for: "${userPrompt}". Give me 15 real songs that perfectly match this vibe/request. Mix popular and underrated tracks. Return ONLY JSON array: [{"title":"song","artist":"artist"}]. Pure JSON, no extra text.`;
    try {
      const json = await callGemini({ apiKey, prompt, temperature: 0.6, maxOutputTokens: 900, timeoutMs: 15000 });
      res.json({ songs: parseJsonSongArray(json), prompt: userPrompt });
    } catch (e) {
      res.status(safeStatusCode(e)).json({ error: safeAiErrorMessage(e, 'AI playlist generation failed'), songs: [] });
    }
  });

  return router;
}

module.exports = { createAiRouter };
