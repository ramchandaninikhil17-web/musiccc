'use strict';

/**
 * Zero-dependency production web asset builder.
 * Produces fingerprinted minified JS/CSS in public/dist/ and writes public/dist/manifest.json.
 * Keeps public/js/app.js and public/css/style.css untouched for tests and Android assets.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const publicDir = path.resolve(__dirname, '..', 'public');
const distDir = path.join(publicDir, 'dist');

function minifyCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,>~])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();
}

function hashContent(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 10);
}

function build() {
  if (!fs.existsSync(distDir)) fs.mkdirSync(distDir, { recursive: true });
  for (const old of fs.readdirSync(distDir)) {
    fs.unlinkSync(path.join(distDir, old));
  }

  const jsSrc = fs.readFileSync(path.join(publicDir, 'js', 'app.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(publicDir, 'css', 'style.css'), 'utf8');

  const cssMin = minifyCss(cssSrc);
  // Strip block comments safely only outside regex/strings via line-trimming
  const jsMin = jsSrc
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0)
    .join('\n');

  const jsHash = hashContent(jsMin);
  const cssHash = hashContent(cssMin);

  const jsOut = `app.${jsHash}.js`;
  const cssOut = `style.${cssHash}.css`;

  fs.writeFileSync(path.join(distDir, jsOut), jsMin, 'utf8');
  fs.writeFileSync(path.join(distDir, cssOut), cssMin, 'utf8');
  fs.writeFileSync(
    path.join(distDir, 'asset-manifest.json'),
    JSON.stringify({ js: `/dist/${jsOut}`, css: `/dist/${cssOut}`, generatedAt: new Date().toISOString() }, null, 2)
  );

  console.log(`[build-web] Wrote ${jsOut} (${jsMin.length} B) and ${cssOut} (${cssMin.length} B)`);
}

if (require.main === module) build();
module.exports = { build, minifyCss };
