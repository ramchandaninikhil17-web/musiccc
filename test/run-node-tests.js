#!/usr/bin/env node
'use strict';

/*
 * Cross-platform Node test runner for MusicFlow (`npm test`).
 * Runs all standalone unit/static/logic/security suites in test/.
 * client-download.test.js requires a running server + fake yt-dlp fixture
 * (invoked via `bash test/run-all.sh` or `RUN_CLIENT_E2E=1`).
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const testDir = __dirname;
const skip = new Set(['client-download.test.js']);
if (process.env.RUN_CLIENT_E2E === '1') skip.delete('client-download.test.js');

const suites = fs.readdirSync(testDir)
  .filter(f => f.endsWith('.test.js') && !skip.has(f))
  .sort();

let passed = 0;
let failed = 0;
const failedNames = [];

for (const file of suites) {
  console.log(`\n==============================================================`);
  console.log(`  Running ${file}`);
  console.log(`==============================================================`);
  const res = spawnSync(process.execPath, [path.join(testDir, file)], {
    stdio: 'inherit',
    env: process.env,
  });
  if (res.status === 0) {
    passed++;
  } else {
    failed++;
    failedNames.push(file);
  }
}

console.log(`\n==============================================================`);
console.log(`  Summary: ${passed}/${suites.length} Node suites passed${failed ? `, ${failed} failed (${failedNames.join(', ')})` : ''}`);
console.log(`==============================================================`);

process.exit(failed === 0 ? 0 : 1);
