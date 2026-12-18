'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const appSrc = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');

function extractFn(name) {
  const re = new RegExp(`function ${name}\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n  \\}`);
  const m = appSrc.match(re);
  if (!m) throw new Error(`Could not find ${name} in public/js/app.js`);
  return m[0];
}

// Extract esc(), escId(), thumb() directly from live source
const escMatch = appSrc.match(/function esc\(str\)\s*\{[\s\S]*?\n  \}/);
const escIdMatch = appSrc.match(/function escId\([^)]*\)\s*\{[^\n]+\}/);
const thumbMatch = appSrc.match(/function thumb\(s\)\s*\{[\s\S]*?\n  \}/);

if (!escMatch || !escIdMatch || !thumbMatch) {
  throw new Error('Could not extract escaping helpers from app.js');
}

const sandbox = {
  document: {
    createElement() {
      let txt = '';
      return {
        set textContent(v) {
          txt = String(v == null ? '' : v)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
        },
        get innerHTML() {
          return txt;
        },
      };
    },
  },
};
vm.runInNewContext(`${escMatch[0]}\n${escIdMatch[0]}\n${thumbMatch[0]}\nthis.esc = esc; this.escId = escId; this.thumb = thumb;`, sandbox);

const payload = '"><img src=x onerror=alert(1)>';
let passed = 0;
let failed = 0;

function check(cond, msg) {
  if (cond) {
    console.log(`  PASS  ${msg}`);
    passed++;
  } else {
    console.error(`  FAIL  ${msg}`);
    failed++;
  }
}

console.log('\n=== Frontend XSS & Output Escaping Tests ===\n');
const escaped = sandbox.esc(payload);
check(!escaped.includes('<') && !escaped.includes('>') && !escaped.includes('"'), 'esc() neutralizes HTML tags & double quotes');

const escapedId = sandbox.escId(payload);
check(!/[<>"'\s=]/.test(escapedId), 'escId() strips attribute-breaking characters');

const safeThumb = sandbox.thumb({ id: payload, thumbnail: 'javascript:alert(1)' });
check(!safeThumb.startsWith('javascript:') && !safeThumb.includes('<') && !safeThumb.includes('"'), 'thumb() blocks javascript: URLs and HTML breakout');

// Verify critical innerHTML sites in app.js use esc() or escId()
check(/dl-progress-title">⬇️ \$\{esc\(trackLabel\)\}/.test(appSrc), 'download progress toast escapes trackLabel');
check(/Download failed: \$\{safeErrMsg\}/.test(appSrc), 'download failure toast escapes error message');
check(/AI Error: \$\{esc\(/.test(appSrc), 'AI Discover error panel escapes e.message');
check(/data-plid="\$\{escId\(pl\.id\)\}"/.test(appSrc), 'playlist card data-plid uses escId()');
check(!/onclick="TrendingManager\.load\('\$\{region\}'\)"/.test(appSrc), 'TrendingManager retry button uses event listener, not inline onclick interpolation');
check(!/onclick="ChartsManager\.load\('\$\{chart\}'\)"/.test(appSrc), 'ChartsManager retry button uses event listener, not inline onclick interpolation');
check(/>\$\{esc\(msg\)\}<\/p>/.test(appSrc), 'AiDiscoverManager._showThinking escapes msg');
check(/<span>\$\{esc\(p\.emoji \|\| '🎭'\)\}<\/span>/.test(appSrc), 'MoodMixManager escapes preset emoji');

console.log(`\nXSS tests: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
