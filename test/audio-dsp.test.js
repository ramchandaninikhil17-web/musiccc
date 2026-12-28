'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}: ${err.message}`);
  }
}

console.log('\n=== Audio DSP, Stereo Integrity & PIN Auth Tests ===\n');

test('index.html defines stereo balance slider, reset button, label, and mono toggle', () => {
  assert.ok(indexHtml.includes('id="stereoBalanceRange"'));
  assert.ok(indexHtml.includes('id="stereoBalanceVal"'));
  assert.ok(indexHtml.includes('id="stereoBalanceResetBtn"'));
  assert.ok(indexHtml.includes('id="monoToggle"'));
});

test('EqualizerManager integrates StereoPannerNode with neutral 0 default', () => {
  assert.ok(appJs.includes('createStereoPanner'));
  assert.ok(appJs.includes('this.balanceNode.pan.value = 0;'));
  assert.ok(appJs.includes('setStereoBalance(val)'));
});

test('EqualizerManager mono downmix sets mid/side width to 0 and takes precedence over spatial widening', () => {
  assert.ok(appJs.includes('setMonoMode(enabled)'));
  assert.ok(appJs.includes('const width = monoOn ? 0 : (enabled ? 1.9 : 1);'));
  assert.ok(appJs.includes('const width = enabled ? 0 : ($(\'#spatialAudioToggle\')?.checked ? 1.9 : 1);'));
});

test('EqualizerManager persists and resets balance and mono settings', () => {
  assert.ok(appJs.includes('balance: Math.max(-1, Math.min(1, parseFloat($(\'#stereoBalanceRange\')?.value) || 0))'));
  assert.ok(appJs.includes('mono: !!$(\'#monoToggle\')?.checked'));
  assert.ok(appJs.includes('this.setStereoBalance(0);'));
  assert.ok(appJs.includes('this.setMonoMode(false);'));
});

test('PIN unlock helper attaches X-MusicFlow-Pin only on same-origin /api/ requests', () => {
  assert.ok(appJs.includes('function isSameOriginApiUrl(input)'));
  assert.ok(appJs.includes("u.origin === location.origin && u.pathname.startsWith('/api/')"));
  assert.ok(appJs.includes("headers.set('X-MusicFlow-Pin', pin)"));
  assert.ok(appJs.includes("localStorage.setItem('mf_serverPin', JSON.stringify(pin))"));
  assert.ok(appJs.includes('if (res.status !== 401) return res;'));
});

test('flushBeacon falls back to keepalive fetch with X-MusicFlow-Pin when PIN is configured', () => {
  assert.ok(appJs.includes("if (pin) headers['X-MusicFlow-Pin'] = pin;"));
  assert.ok(appJs.includes('keepalive: true'));
});

console.log(`\nAudio DSP & PIN tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
