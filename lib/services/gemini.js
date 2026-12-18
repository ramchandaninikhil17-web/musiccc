'use strict';

const https = require('https');
const { httpsAgent } = require('../middleware/security');

const GEMINI_KEY_RE = /^[A-Za-z0-9_-]{20,128}$/;
const MAX_PROMPT_CHARS = 8000;
const MAX_RESPONSE_BYTES = 1024 * 1024; // 1MB cap

function extractAndValidateKey(req) {
  const raw = String(req.headers['x-gemini-key'] || '').trim();
  if (!raw || !GEMINI_KEY_RE.test(raw)) return null;
  return raw;
}

function callGemini({ apiKey, prompt, temperature = 0.7, maxOutputTokens = 1024, timeoutMs = 15000 }) {
  return new Promise((resolve, reject) => {
    const cleanPrompt = String(prompt || '').slice(0, MAX_PROMPT_CHARS);
    const safeTemp = Number.isFinite(Number(temperature))
      ? Math.min(2, Math.max(0, Number(temperature)))
      : 0.7;
    const safeTokens = Number.isFinite(Number(maxOutputTokens))
      ? Math.min(4096, Math.max(64, Math.floor(Number(maxOutputTokens))))
      : 1024;

    const payload = JSON.stringify({
      contents: [{ parts: [{ text: cleanPrompt }] }],
      generationConfig: { temperature: safeTemp, maxOutputTokens: safeTokens },
    });

    const options = {
      hostname: 'generativelanguage.googleapis.com',
      path: '/v1beta/models/gemini-2.0-flash:generateContent',
      method: 'POST',
      agent: httpsAgent,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        'x-goog-api-key': apiKey,
      },
      timeout: timeoutMs,
    };

    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (err) reject(err);
      else resolve(value);
    };

    let request;
    try {
      request = https.request(options, (apiRes) => {
        let data = '';
        apiRes.setEncoding('utf8');
        apiRes.on('data', (chunk) => {
          data += chunk;
          if (data.length > MAX_RESPONSE_BYTES) {
            request.destroy();
            finish(new Error('Gemini response exceeded size limit'));
          }
        });
        apiRes.on('end', () => {
          try {
            const json = JSON.parse(data || '{}');
            if (json.error) {
              const err = new Error(json.error.message || 'Gemini API error');
              err.statusCode = apiRes.statusCode >= 400 ? apiRes.statusCode : 400;
              return finish(err);
            }
            if (apiRes.statusCode >= 400) {
              const err = new Error(`Gemini API returned HTTP ${apiRes.statusCode}`);
              err.statusCode = apiRes.statusCode;
              return finish(err);
            }
            finish(null, json);
          } catch {
            finish(new Error('Failed to parse Gemini response'));
          }
        });
        apiRes.on('error', (err) => finish(err));
      });
    } catch (err) {
      return finish(err);
    }

    const deadline = setTimeout(() => {
      try { request.destroy(); } catch {}
      const err = new Error('Gemini API timeout');
      err.statusCode = 504;
      finish(err);
    }, timeoutMs);
    if (deadline.unref) deadline.unref();

    request.on('timeout', () => {
      try { request.destroy(); } catch {}
      const err = new Error('Gemini API timeout');
      err.statusCode = 504;
      finish(err);
    });
    request.on('error', (err) => finish(err));
    request.write(payload);
    request.end();
  });
}

module.exports = {
  MAX_PROMPT_CHARS,
  extractAndValidateKey,
  callGemini,
};
