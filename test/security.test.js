'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

// Point server storage at a temp folder so tests never touch real ./data
const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-sec-test-'));
process.env.MUSICFLOW_DATA_DIR = tmpDataDir;
process.env.MUSICFLOW_NO_AUTOUPDATE = '1';
process.env.NODE_ENV = 'test';

const { app } = require('../server');
const { sanitizeEntryName } = require('../lib/zip');
const {
  hostnameOf,
  isLocalLikeHost,
  isPrivateIp,
  assertSafeExternalUrl,
} = require('../lib/middleware/security');

let passed = 0;
let failed = 0;

function check(cond, name) {
  if (cond) {
    console.log(`  PASS  ${name}`);
    passed++;
  } else {
    console.error(`  FAIL  ${name}`);
    failed++;
  }
}

function request(port, { method = 'GET', reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, method, headers },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function main() {
  console.log('\n=== MusicFlow Security & Hardening Tests ===\n');

  // 1. Unit checks: Host guard & SSRF & Zip-Slip
  check(hostnameOf('[::1]:3000') === '[::1]', 'hostnameOf parses bracketed IPv6');
  check(hostnameOf('[evil.com') === '', 'hostnameOf rejects unclosed bracket');
  check(isLocalLikeHost('[::1]') === true, 'isLocalLikeHost allows [::1]');
  check(isLocalLikeHost('[evil.com]') === false, 'isLocalLikeHost rejects [evil.com]');
  check(isLocalLikeHost('[2001:db8::1]') === false, 'isLocalLikeHost rejects public IPv6');
  check(isLocalLikeHost('8.8.8.8') === false, 'isLocalLikeHost rejects public IPv4');
  check(isLocalLikeHost('192.168.1.10') === true, 'isLocalLikeHost allows RFC1918 LAN IPv4');
  check(isLocalLikeHost('evil.com') === false, 'isLocalLikeHost rejects public domain');

  check(isPrivateIp('127.0.0.1') === true, 'isPrivateIp blocks loopback');
  check(isPrivateIp('169.254.169.254') === true, 'isPrivateIp blocks cloud metadata IP');
  check(isPrivateIp('192.168.1.10') === true, 'isPrivateIp blocks RFC1918 192.168.x.x');
  check(isPrivateIp('8.8.8.8') === false, 'isPrivateIp allows public IP');

  assert.throws(() => assertSafeExternalUrl('http://example.com/a'), /Disallowed protocol/);
  assert.throws(() => assertSafeExternalUrl('https://127.0.0.1/a'), /Blocked private/);
  assert.throws(() => assertSafeExternalUrl('https://169.254.169.254/latest'), /Blocked private/);
  check(assertSafeExternalUrl('https://lrclib.net/api/search').hostname === 'lrclib.net', 'allows public HTTPS');

  check(sanitizeEntryName('../../etc/passwd') === 'passwd', 'zip sanitizeEntryName strips traversal');
  check(sanitizeEntryName('..\\..\\evil.mp3') === 'evil.mp3', 'zip sanitizeEntryName strips backslash traversal');

  // 2. HTTP server integration checks
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    const health = await request(port, { reqPath: '/api/health' });
    check(health.status === 200 && JSON.parse(health.body).app === 'musicflow', '/api/health returns 200');

    const ver = await request(port, { reqPath: '/api/version' });
    const verJson = JSON.parse(ver.body);
    check(ver.status === 200 && verJson.versionCode === 400, '/api/version returns version.json metadata');

    const badHost = await request(port, { reqPath: '/api/user-data', headers: { Host: 'evil.com' } });
    check(badHost.status === 421, 'bad Host returns 421');

    const badIpv6Host = await request(port, { reqPath: '/api/user-data', headers: { Host: '[evil.com]:3000' } });
    check(badIpv6Host.status === 421, 'spoofed bracketed Host returns 421');

    const evilCors = await request(port, { reqPath: '/api/health', headers: { Origin: 'https://evil.example' } });
    check(!evilCors.headers['access-control-allow-origin'], 'foreign Origin gets no CORS header');

    const streamBadId = await request(port, { reqPath: '/api/stream/not_valid', headers: { Origin: 'https://evil.example' } });
    check(streamBadId.status === 400 && !streamBadId.headers['access-control-allow-origin'], '/api/stream rejects bad ID 400 without CORS *');

    const diagBadId = await request(port, { reqPath: '/api/diagnose/bad_id' });
    check(diagBadId.status === 400, '/api/diagnose validates videoId (400)');

    const diag3BadId = await request(port, { reqPath: '/api/diagnose-tier3/bad_id' });
    check(diag3BadId.status === 400, '/api/diagnose-tier3 validates videoId (400)');

    // Scrubbing geminiApiKey (top-level and nested)
    const saveKey = await request(port, {
      method: 'POST',
      reqPath: '/api/user-data',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: 'oled', geminiApiKey: 'AIzaTestSecret1234567890', nested: { geminiApiKey: 'secret2' } }),
    });
    check(saveKey.status === 200, 'POST /api/user-data succeeds');

    const getData = await request(port, { reqPath: '/api/user-data' });
    const parsedData = JSON.parse(getData.body);
    check(!parsedData.geminiApiKey && !parsedData.nested?.geminiApiKey, 'geminiApiKey is scrubbed top-level and nested');

    // Array rejected on archive-session
    const arrArchive = await request(port, {
      method: 'POST',
      reqPath: '/api/archive-session',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([1, 2, 3]),
    });
    check(arrArchive.status === 400, 'POST /api/archive-session rejects JSON arrays');

    // Non-JSON body on POST /api/smart-playlist
    const badSmart = await request(port, {
      method: 'POST',
      reqPath: '/api/smart-playlist',
      headers: { 'Content-Type': 'text/plain' },
      body: 'not json',
    });
    check(badSmart.status === 400, 'POST /api/smart-playlist with non-JSON returns 400 (no TypeError crash)');

    // Malformed JSON returns 400 JSON (not HTML error page)
    const malformedJson = await request(port, {
      method: 'POST',
      reqPath: '/api/user-data',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad json',
    });
    check(
      malformedJson.status === 400 && /application\/json/i.test(malformedJson.headers['content-type'] || ''),
      'malformed JSON body returns 400 JSON'
    );

    // PIN auth check
    process.env.MUSICFLOW_PIN = '9876';
    const noPin = await request(port, { reqPath: '/api/user-data' });
    const healthNoPin = await request(port, { reqPath: '/api/health' });
    const goodPin = await request(port, { reqPath: '/api/user-data', headers: { 'X-MusicFlow-Pin': '9876' } });
    delete process.env.MUSICFLOW_PIN;
    check(noPin.status === 401, 'MUSICFLOW_PIN rejects unauthenticated /api/user-data (401)');
    check(healthNoPin.status === 200, 'MUSICFLOW_PIN keeps /api/health accessible');
    check(goodPin.status === 200, 'MUSICFLOW_PIN accepts valid X-MusicFlow-Pin');

    // Rate limiting 429 check
    process.env.MUSICFLOW_RATE_LIMIT_MAX = '3';
    await request(port, { reqPath: '/api/ai/song-info?title=a' });
    await request(port, { reqPath: '/api/ai/song-info?title=b' });
    await request(port, { reqPath: '/api/ai/song-info?title=c' });
    const rl = await request(port, { reqPath: '/api/ai/song-info?title=d' });
    delete process.env.MUSICFLOW_RATE_LIMIT_MAX;
    check(rl.status === 429, 'rate limiter returns 429 when exceeded');
  } finally {
    server.close();
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }

  console.log(`\nSecurity tests: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
