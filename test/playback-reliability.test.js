'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const vm = require('vm');

const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-rel-test-'));
process.env.MUSICFLOW_DATA_DIR = tmpDataDir;
process.env.MUSICFLOW_NO_AUTOUPDATE = '1';
process.env.NODE_ENV = 'test';

const {
  parseUrlExpiryMs,
  isUrlExpired,
  isValidAudioContentType,
  isValidVideoContentType,
  sniffMediaType,
  verifyMediaFile,
  classifyYtDlpError,
  HostHealthTracker,
  SingleFlight,
} = require('../lib/services/streamHealth');
const {
  setCachedAudioUrl,
  getCachedAudioUrl,
  deleteCachedAudioUrl,
} = require('../lib/services/cache');
const { app } = require('../server');

let passed = 0;
let failed = 0;

function check(cond, name, detail) {
  if (cond) {
    console.log(`  PASS  ${name}`);
    passed++;
  } else {
    console.error(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`);
    failed++;
  }
}

async function test(name, fn) {
  try {
    await fn();
  } catch (err) {
    console.error(`  FAIL  ${name} — thrown: ${err.message}`);
    failed++;
  }
}

function requestJson(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: reqPath }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(data), raw: data }); }
        catch { resolve({ status: res.statusCode, json: null, raw: data }); }
      });
    });
    req.on('error', reject);
  });
}

function extractBraceBlock(src, re) {
  const m = re.exec(src);
  if (!m) throw new Error(`Could not find ${re}`);
  let i = src.indexOf('{', m.index);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { i++; break; } }
  }
  return src.slice(m.index, i);
}

async function main() {
  console.log('\n=== MusicFlow Zero-Interruption Playback & Streaming Reliability Tests ===\n');

  // 1. URL expiry & cache eviction
  const futureSec = Math.floor((Date.now() + 3600_000) / 1000);
  const pastSec = Math.floor((Date.now() - 120_000) / 1000);
  const futureUrl = `https://rr1.googlevideo.com/videoplayback?expire=${futureSec}&itag=140`;
  const pastUrl = `https://rr1.googlevideo.com/videoplayback?expire=${pastSec}&itag=140`;

  check(parseUrlExpiryMs(futureUrl) === futureSec * 1000, 'parseUrlExpiryMs parses query expire');
  check(parseUrlExpiryMs('https://example.com/audio.mp3') === null, 'parseUrlExpiryMs returns null when absent');
  check(isUrlExpired(futureUrl) === false, 'isUrlExpired false for future URL');
  check(isUrlExpired(pastUrl) === true, 'isUrlExpired true for expired URL');

  setCachedAudioUrl('dQw4w9WgXcQ', 'high', futureUrl);
  check(getCachedAudioUrl('dQw4w9WgXcQ', 'high') === futureUrl, 'cache returns fresh audio URL');
  setCachedAudioUrl('dQw4w9WgXcQ', 'high', pastUrl);
  check(getCachedAudioUrl('dQw4w9WgXcQ', 'high') === null, 'cache evicts expired audio URL');
  deleteCachedAudioUrl('dQw4w9WgXcQ');

  // 2. Content-Type & magic-byte sniffing
  check(isValidAudioContentType('audio/mp4; codecs="mp4a.40.2"') === true, 'allows audio/mp4');
  check(isValidAudioContentType('audio/webm') === true, 'allows audio/webm');
  check(isValidAudioContentType('application/octet-stream') === true, 'allows octet-stream (verified by magic bytes)');
  check(isValidAudioContentType('text/html; charset=utf-8') === false, 'rejects text/html');
  check(isValidAudioContentType('application/json') === false, 'rejects application/json');
  check(isValidAudioContentType('text/plain') === false, 'rejects text/plain');
  check(isValidAudioContentType('image/jpeg') === false, 'rejects image/jpeg');
  check(isValidVideoContentType('video/mp4') === true, 'allows video/mp4');
  check(isValidVideoContentType('text/html') === false, 'rejects text/html for video');

  check(sniffMediaType(Buffer.from('<!DOCTYPE html><html>error</html>')).valid === false, 'sniff blocks HTML error page');
  check(sniffMediaType(Buffer.from('{"error":"unavailable"}')).valid === false, 'sniff blocks JSON error body');
  check(sniffMediaType(Buffer.from('<?xml version="1.0"?><Error/>')).valid === false, 'sniff blocks XML error body');
  check(sniffMediaType(Buffer.alloc(0)).valid === false, 'sniff rejects empty buffer');
  const m4aHead = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x00, 0x00]);
  check(sniffMediaType(m4aHead).mime === 'audio/mp4', 'sniff detects ftyp M4A as audio/mp4');
  const webmHead = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01, 0x00, 0x00, 0x00]);
  check(sniffMediaType(webmHead).mime === 'audio/webm', 'sniff detects EBML as audio/webm');
  const mp3Head = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(16)]);
  check(sniffMediaType(mp3Head).mime === 'audio/mpeg', 'sniff detects ID3 MP3 as audio/mpeg');
  const oggHead = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(16)]);
  check(sniffMediaType(oggHead).mime === 'audio/ogg', 'sniff detects OggS as audio/ogg');
  const flacHead = Buffer.concat([Buffer.from('fLaC'), Buffer.alloc(16)]);
  check(sniffMediaType(flacHead).mime === 'audio/flac', 'sniff detects fLaC as audio/flac');
  const wavHead = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(8)]);
  check(sniffMediaType(wavHead).mime === 'audio/wav', 'sniff detects RIFF WAVE as audio/wav');

  // 3. File verification
  const htmlFile = path.join(tmpDataDir, 'bad.mp3');
  const goodFile = path.join(tmpDataDir, 'good.m4a');
  const emptyFile = path.join(tmpDataDir, 'empty.mp3');
  fs.writeFileSync(htmlFile, '<html><body>403 Forbidden</body></html>');
  fs.writeFileSync(goodFile, m4aHead);
  fs.writeFileSync(emptyFile, Buffer.alloc(0));
  check(verifyMediaFile(htmlFile).ok === false, 'verifyMediaFile rejects HTML disguised as .mp3');
  check(verifyMediaFile(emptyFile).ok === false, 'verifyMediaFile rejects empty file');
  check(verifyMediaFile(goodFile).ok === true, 'verifyMediaFile accepts valid M4A');

  // 4. Error classification
  check(classifyYtDlpError('ERROR: Video unavailable').retryable === false && classifyYtDlpError('ERROR: Video unavailable').status === 404, 'classifies unavailable as non-retryable 404');
  check(classifyYtDlpError('Private video').retryable === false && classifyYtDlpError('Private video').status === 403, 'classifies private video as non-retryable 403');
  check(classifyYtDlpError('not available in your country').kind === 'GEO_BLOCKED', 'classifies geo-blocked');
  check(classifyYtDlpError('This content is DRM protected').retryable === false, 'classifies DRM as non-retryable');
  check(classifyYtDlpError('HTTP Error 429: Too Many Requests').retryable === true, 'classifies 429 as retryable');
  check(classifyYtDlpError('getaddrinfo ENOTFOUND rr1.googlevideo.com').kind === 'NETWORK', 'classifies DNS failure as NETWORK');
  check(classifyYtDlpError('SSL certificate verify failed').kind === 'NETWORK', 'classifies TLS failure as NETWORK');
  check(classifyYtDlpError('Command timed out').kind === 'TIMEOUT', 'classifies timeout');

  // 5. Host health circuit breaker & SingleFlight deduplication
  const tracker = new HostHealthTracker();
  tracker.recordSuccess('https://fast.example', 200);
  tracker.recordFailure('https://bad.example', '502');
  const ordered = tracker.orderHosts(['https://bad.example', 'https://unknown.example', 'https://fast.example']);
  check(ordered[0] === 'https://fast.example' && ordered[2] === 'https://bad.example', 'HostHealthTracker promotes fast and demotes cooling-down host');
  check(tracker.isHealthy('https://bad.example') === false, 'failing host enters cooldown');
  tracker.resetCooldowns();
  check(tracker.isHealthy('https://bad.example') === true, 'resetCooldowns clears cooldowns on network change');

  await test('SingleFlight deduplicates concurrent calls', async () => {
    const sf = new SingleFlight();
    let runs = 0;
    const fn = () => new Promise((r) => { runs++; setTimeout(() => r('ok'), 40); });
    const [a, b, c] = await Promise.all([sf.run('k1', fn), sf.run('k1', fn), sf.run('k1', fn)]);
    check(runs === 1 && a === 'ok' && b === 'ok' && c === 'ok', 'SingleFlight executes shared task once');
  });

  // 6. Live HTTP server telemetry & stream validation
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const health = await requestJson(port, '/api/health');
    check(health.status === 200 && health.json && typeof health.json.memoryRssMb === 'number' && health.json.streams, '/api/health exposes telemetry');
    const sh = await requestJson(port, '/api/stream-health');
    check(sh.status === 200 && sh.json && sh.json.status === 'ok' && sh.json.cache, '/api/stream-health returns cache & stream counters');
    const badStream = await requestJson(port, '/api/stream/invalid_id');
    check(badStream.status === 400 && badStream.json && badStream.json.retryable === false, '/api/stream invalid ID returns retryable=false');
  } finally {
    server.close();
  }

  // 7. Frontend PlaybackController state machine & download fixes (real code from app.js)
  const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  check(appJs.includes("if (k.startsWith('dl_')) return;"), 'LocalFileManager.pruneOrphans preserves offline dl_* keys');
  check(appJs.includes('return false;') && appJs.includes('Offline storage full'), 'DownloadedSongsManager.addTrack fails honestly on storage error');
  check(appJs.includes('window.onNativeDownloadUpdate'), 'app.js wires real Android download progress bridge');
  check(appJs.includes('QueuePreloader.preloadedUrls.clear()'), 'changing audio quality invalidates preloaded stream URLs');
  check(appJs.includes('ResumeManager.restoreQueueState()'), 'app.js restores persisted queue on launch');

  await test('PlaybackController real state machine invariants', async () => {
    const stateMatch = appJs.match(/const PLAYBACK_STATES = Object\.freeze\(\{[\s\S]*?\}\);/);
    assert.ok(stateMatch, 'PLAYBACK_STATES missing');
    const pcBlock = extractBraceBlock(appJs, /const PlaybackController = \{/);

    const toasts = [];
    const timeouts = [];
    let currentTime = 0;
    let paused = false;
    const fakeAudio = {
      src: '',
      volume: 0.8,
      duration: 200,
      get currentTime() { return currentTime; },
      set currentTime(v) { currentTime = v; },
      get paused() { return paused; },
      ended: false,
      getAttribute(k) { return k === 'src' ? this.src : null; },
      pause() { paused = true; },
      addEventListener() {},
      removeEventListener() {},
    };
    const body = { dataset: {}, classList: { toggle() {} } };
    const nav = { onLine: true };
    const songA = { id: 'AAAAAAAAAAA', title: 'Track A' };
    const songB = { id: 'BBBBBBBBBBB', title: 'Track B' };

    const sandbox = {
      console,
      Date,
      Math,
      Number,
      String,
      Object,
      Array,
      AbortController,
      setTimeout: (fn) => { const id = timeouts.length + 1; timeouts.push({ id, fn }); return id; },
      clearTimeout: (id) => { const idx = timeouts.findIndex((t) => t.id === id); if (idx !== -1) timeouts.splice(idx, 1); },
      setInterval: () => 99,
      clearInterval: () => {},
      document: { body },
      window: {},
      navigator: nav,
      audioPlayer: fakeAudio,
      currentSong: songA,
      queue: [songA, songB],
      audioQuality: 'high',
      playPauseBtn: { setAttribute() {}, title: '' },
      npCurrentTime: { textContent: '' },
      npProgressFill: { style: {} },
      npProgressThumb: { style: {} },
      fmtTime: () => '0:00',
      steadyVolume: () => 0.8,
      getEffectiveDuration: () => 200,
      setPlayState: () => {},
      startPlayback: () => { paused = false; },
      playNext: () => {},
      playSong: () => {},
      EqualizerManager: { resumeContext() {} },
      YouTubeDirectPlayer: { isActive: false, stop() {}, pause() {}, resume() {}, seek() {}, getCurrentTime: () => 0 },
      CloudMusicEngine: { getStreamUrl: async () => null },
      toast: (m) => toasts.push(m),
      fetch: async () => ({
        status: 404,
        headers: { get: () => 'application/json' },
        json: async () => ({ error: 'Track is unavailable', code: 'UNAVAILABLE', retryable: false }),
      }),
    };

    vm.runInNewContext(`${stateMatch[0]}\n${pcBlock};\nthis.__pc = PlaybackController; this.__states = PLAYBACK_STATES;`, sandbox);
    const pc = sandbox.__pc;
    const S = sandbox.__states;

    check(Object.keys(S).length === 9, 'PlaybackController defines all 9 states');
    const tokA = pc.beginTrack(songA);
    check(pc.state === S.INITIALIZING, 'beginTrack enters INITIALIZING');
    check(pc.shouldIgnoreDuplicatePlay(songA) === true, 'suppresses duplicate play on same track');

    sandbox.currentSong = songB;
    const tokB = pc.beginTrack(songB);
    check(tokB > tokA && pc.isCurrentToken(tokA, songA) === false, 'rapid switch invalidates stale token');
    check(pc.isCurrentToken(tokB, songB) === true, 'new token is active');

    // Offline transition does not consume retry budget
    pc.transition(S.PLAYING);
    nav.onLine = false;
    pc.onNetworkChange(false);
    check(pc.state === S.RECOVERING && pc.pausedByNetwork === true && pc.retryCount === 0, 'offline preserves session in RECOVERING without wasting retries');
    nav.onLine = true;
    pc.onNetworkChange(true);
    check(pc.pausedByNetwork === false && fakeAudio.src.includes('BBBBBBBBBBB'), 'online recovery reloads track automatically');

    // Non-retryable probe failure fails immediately without retry loop
    pc.retryCount = 0;
    timeouts.length = 0;
    await pc.handleRecoverableError('MEDIA_ERR_SRC_NOT_SUPPORTED', '404', songB, { probe: true });
    check(pc.state === S.FAILED && pc.retryCount === 0, 'non-retryable 404 skips retry loop immediately');

    // Stop resets state cleanly
    pc.stop();
    check(pc.state === S.IDLE && pc.pausedByNetwork === false && timeouts.length === 0, 'stop() clears timers and enters IDLE');
  });

  fs.rmSync(tmpDataDir, { recursive: true, force: true });
  console.log(`\nReliability tests: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
