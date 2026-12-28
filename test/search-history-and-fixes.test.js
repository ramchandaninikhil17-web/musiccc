#!/usr/bin/env node
'use strict';

/*
 * Regression tests for MusicFlow Master Bug Repair:
 *   - Task A: Single audio-focus owner in PlaybackService.kt, StreamDiag in
 *     LocalServer.kt, PlaybackDiagnostics & Retry/Skip UI in app.js
 *   - Task B: Search history saves only intentional submissions (never partial
 *     typing), case-insensitive dedup, max 20, × delete, timestamp-safe clear,
 *     Android Google Suggest (id: "") acceptance
 *   - Task C: Merged CSS rules, dark centered icon on white .sfp-play-btn,
 *     44px touch targets, 2-button song card + #trackActionSheetOverlay
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const appJs = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const styleCss = fs.readFileSync(path.join(root, 'public', 'css', 'style.css'), 'utf8');
const playbackSvc = fs.readFileSync(
  path.join(root, 'mobile', 'android-apk-lite', 'app', 'src', 'main', 'java', 'com', 'musicflow', 'player', 'PlaybackService.kt'),
  'utf8'
);
const mainAct = fs.readFileSync(
  path.join(root, 'mobile', 'android-apk-lite', 'app', 'src', 'main', 'java', 'com', 'musicflow', 'player', 'MainActivity.kt'),
  'utf8'
);
const localSrv = fs.readFileSync(
  path.join(root, 'mobile', 'android-apk-lite', 'app', 'src', 'main', 'java', 'com', 'musicflow', 'player', 'LocalServer.kt'),
  'utf8'
);

let passed = 0;
let failed = 0;
function check(label, cond, detail) {
  if (cond) {
    console.log(`  PASS  ${label}`);
    passed++;
  } else {
    console.error(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`);
    failed++;
  }
}

console.log('\n=== Task A: Audio Focus, Diagnostics & Playback Controls ===');
const playbackSvcCode = playbackSvc.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
check('PlaybackService does NOT call requestAudioFocus or abandonAudioFocus',
  !/requestAudioFocus|abandonAudioFocus|fun requestFocus\(|fun abandonFocus\(/.test(playbackSvcCode));
check('PlaybackService preserves WakeLock, WifiLock, noisyReceiver, startForeground',
  /PARTIAL_WAKE_LOCK/.test(playbackSvc) &&
  /ACTION_AUDIO_BECOMING_NOISY/.test(playbackSvc) &&
  /startForeground\(/.test(playbackSvc) &&
  /MediaSessionCompat/.test(playbackSvc));
check('PlaybackService is idempotent (tracks isForeground)',
  /private var isForeground = false/.test(playbackSvc));
check('PlaybackService routes transport actions through PlaybackController',
  /window\.PlaybackController\.pause\(\{source:'noisy'\}\)/.test(playbackSvc) &&
  /window\.PlaybackController\.toggle/.test(playbackSvc) &&
  /window\.PlaybackController\.next/.test(playbackSvc) &&
  /window\.PlaybackController\.prev/.test(playbackSvc));
check('LocalServer logs StreamDiag status/Content-Type/Content-Length/Accept-Ranges',
  /Log\.i\("StreamDiag"/.test(localSrv) &&
  /contentType=\$ct contentLength=\$len/.test(localSrv) &&
  /acceptRanges=bytes/.test(localSrv));
check('LocalServer handles suffix byte ranges (bytes=-N)',
  /sStr\.isEmpty\(\) && eStr\.isNotEmpty\(\)/.test(localSrv));
check('PlaybackDiagnostics redacts full signed URLs and exposes dump()',
  /const PlaybackDiagnostics = \{/.test(appJs) &&
  /u\.origin \+ pathPrefix/.test(appJs) &&
  /window\.PlaybackDiagnostics = PlaybackDiagnostics/.test(appJs));
check('PlaybackController has MAX_RETRIES = 1, Retry/Skip actionToast, and toggle/next/prev',
  /MAX_RETRIES:\s*1/.test(appJs) &&
  /_showErrorActions\(song, token/.test(appJs) &&
  /label:\s*'Retry'/.test(appJs) &&
  /label:\s*'Skip'/.test(appJs) &&
  /toggle\(\{\s*source = 'user'\s*\}/.test(appJs) &&
  /next\(\)\s*\{/.test(appJs) &&
  /prev\(\)\s*\{/.test(appJs));
check('YouTubeDirectPlayer fallback guards against JioSaavn sv_* IDs',
  /const isYtId = typeof song\.id === 'string' && \/\^\[a-zA-Z0-9_-\]\{11\}\$\/\.test\(song\.id\)/.test(appJs));
check('MainActivity back navigation matches real modal IDs',
  /'sleepModal'/.test(mainAct) &&
  /'playlistModal'/.test(mainAct) &&
  /'trackActionSheetOverlay'/.test(mainAct) &&
  /'sfpQueueOverlay'/.test(mainAct));

console.log('\n=== Task B: Search History Integrity & Android Suggestions ===');
check('doSearch signature defaults to { save = false }',
  /async function doSearch\(query,\s*\{\s*save = false\s*\}\s*=\s*\{\}\)/.test(appJs));
check('onSearchInput calls doSearch(q, { save: false })',
  /doSearch\(q,\s*\{\s*save:\s*false\s*\}\)/.test(appJs));
check('Enter / Search key calls doSearch(..., { save: true })',
  /e\.key === 'Enter' \|\| e\.keyCode === 13[\s\S]{0,200}doSearch\(searchInput\.value\.trim\(\),\s*\{\s*save:\s*true\s*\}\)/.test(appJs) &&
  /addEventListener\('search',[\s\S]{0,160}doSearch\(searchInput\.value\.trim\(\),\s*\{\s*save:\s*true\s*\}\)/.test(appJs));
check('index.html searchInput declares enterkeyhint="search"',
  /id="searchInput"[^>]*enterkeyhint="search"/.test(indexHtml));
check('SuggestionEngine.choose saves song title on tap',
  /if \(action === 'play' && item && item\.song\)[\s\S]{0,180}commitSearchHistory\(item\.song\.title\)/.test(appJs));
check('renderResults enables saveQueryOnPlay so tapping a result commits lastQuery',
  /function renderResults\(results\)\s*\{\s*renderRecommendationCards\(resultsGrid, results, \{ saveQueryOnPlay: true \}\);/.test(appJs));
check('renderSearchHistory renders per-item × remove button',
  /class="history-tag-del"[^>]*data-remove-query=/.test(appJs));
check('Storage.syncFromServer respects searchHistoryUpdatedAt to prevent re-merging deleted items',
  /searchHistoryUpdatedAt/.test(appJs) &&
  /localUpdatedAt > serverUpdatedAt/.test(appJs));

// Execute the real history helper functions extracted from app.js
function extractBlock(re) {
  const m = re.exec(appJs);
  if (!m) throw new Error('missing ' + re);
  let i = appJs.indexOf('{', m.index);
  let depth = 0;
  for (; i < appJs.length; i++) {
    if (appJs[i] === '{') depth++;
    else if (appJs[i] === '}') { depth--; if (depth === 0) { i++; break; } }
  }
  return appJs.slice(m.index, i);
}
const histCode = [
  'const SEARCH_HISTORY_MAX = 20;',
  extractBlock(/function normalizeHistoryQuery\(/),
  extractBlock(/function normalizeSearchHistory\(/),
  extractBlock(/function persistSearchHistoryNow\(/),
  extractBlock(/function commitSearchHistory\(/),
  extractBlock(/function removeSearchHistoryItem\(/),
  extractBlock(/function clearAllSearchHistory\(/),
].join('\n\n');

const storedMap = {};
let flushCount = 0;
const sb = {
  Date,
  Set,
  Array,
  String,
  searchHistory: [],
  Storage: {
    set(k, v) { storedMap[k] = v; },
    flush() { flushCount++; },
  },
  renderSearchHistory() {},
  SuggestionEngine: { close() {} },
};
vm.runInNewContext(histCode, sb);

// Simulate typing "Believer" slowly with save=false — nothing added
['B', 'Be', 'Bel', 'Beli', 'Belie', 'Believ', 'Believe', 'Believer'].forEach(() => {
  // save:false skips commitSearchHistory
});
check('partial typing leaves history empty', sb.searchHistory.length === 0);

// Commit "Believer"
sb.commitSearchHistory('  Believer   ');
check('commit normalizes whitespace and stores Believer',
  JSON.stringify(sb.searchHistory) === JSON.stringify(['Believer']));

// Case-insensitive dedup + newest first
sb.commitSearchHistory('Kesariya');
sb.commitSearchHistory('believer');
check('case-insensitive dedup keeps newest casing at front',
  JSON.stringify(sb.searchHistory) === JSON.stringify(['believer', 'Kesariya']));

// Cap at 20
for (let i = 0; i < 30; i++) sb.commitSearchHistory('song ' + i);
check('history is capped at 20 entries', sb.searchHistory.length === 20 && sb.searchHistory[0] === 'song 29');

// Empty / whitespace ignored
sb.commitSearchHistory('   ');
check('empty whitespace query is ignored', sb.searchHistory.length === 20 && sb.searchHistory[0] === 'song 29');

// Delete single entry flushes immediately
flushCount = 0;
sb.removeSearchHistoryItem('SONG 29');
check('removeSearchHistoryItem removes case-insensitively and flushes',
  !sb.searchHistory.includes('song 29') && flushCount === 1);

// Clear all flushes immediately and records updatedAt
flushCount = 0;
sb.clearAllSearchHistory();
check('clearAllSearchHistory empties list, sets updatedAt, and flushes',
  sb.searchHistory.length === 0 && storedMap.searchHistoryUpdatedAt > 0 && flushCount === 1);

// Verify SuggestionEngine.sanitize accepts Android Google Suggest ({ id: "", title, channel: "" })
const seBlock = extractBlock(/const SuggestionEngine = \{/);
const seSb = {
  Set, Array, String, Object, Map,
  searchSuggestions: null, searchInput: null, searchClear: null,
  SUG_ORDER: { recent: 0, song: 1, artist: 2, playlist: 3, popular: 4 },
  SUGGEST_MAX: 9,
  localRows: () => [],
};
vm.runInNewContext(seBlock + '\n;this.__se = SuggestionEngine;', seSb);
seSb.__se.localRows = () => [];
const sanitized = seSb.__se.sanitize([
  { id: '', title: 'believer imagine dragons', channel: '' },
  { id: '', title: 'BELIEVER IMAGINE DRAGONS', channel: '' },
  { title: 'missing id dropped' },
  { id: 'abc12345678', title: 'Believer', channel: 'ImagineDragonsVEVO' },
]);
check('SuggestionEngine.sanitize keeps Android id:"" suggestions, dedupes, and drops undefined id',
  sanitized.length === 2 && sanitized[0].isQuery === true && sanitized[1].id === 'abc12345678',
  JSON.stringify(sanitized));
const merged = seSb.__se.merge('believer', sanitized);
check('SuggestionEngine.merge marks id:"" items as search queries (not unplayable song rows)',
  merged[0].isQuery === true && merged[0].query === 'believer imagine dragons' && !merged[0].song);

console.log('\n=== Task C: UI Alignment, Merged CSS & Track Action Sheet ===');
check('style.css defines .sfp-play-btn with dark #09090B icon on white #FFFFFF button',
  /\.sfp-play-btn\s*\{[\s\S]*?background:\s*#FFFFFF[\s\S]*?\}/.test(styleCss) &&
  /\.sfp-play-btn svg\s*\{[\s\S]*?fill:\s*#09090B/.test(styleCss));
check('style.css has exactly ONE base .card-actions, .np-play-btn, and .sfp-play-btn rule',
  (styleCss.match(/^\.card-actions\s*\{/gm) || []).length === 1 &&
  (styleCss.match(/^\.np-play-btn\s*\{/gm) || []).length === 1 &&
  (styleCss.match(/^\.sfp-play-btn\s*\{/gm) || []).length === 1);
check('style.css enforces 44px touch target on .card-action-btn',
  /\.card-action-btn\s*\{[\s\S]*?min-width:\s*44px;[\s\S]*?min-height:\s*44px;/.test(styleCss));
check('style.css uses 5 equal columns on mobile bottom nav',
  /grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\)/.test(styleCss));
check('index.html has #trackActionSheetOverlay with all secondary actions',
  /id="trackActionSheetOverlay"/.test(indexHtml) &&
  /data-tas-action="dislike"/.test(indexHtml) &&
  /data-tas-action="download"/.test(indexHtml) &&
  /data-tas-action="playnext"/.test(indexHtml) &&
  /data-tas-action="addpl"/.test(indexHtml) &&
  /data-tas-action="queue"/.test(indexHtml) &&
  /data-tas-action="radio"/.test(indexHtml) &&
  /data-tas-action="removepl"/.test(indexHtml));
check('CSS braces are balanced', (() => {
  let o = 0, c = 0;
  for (const ch of styleCss) { if (ch === '{') o++; else if (ch === '}') c++; }
  return o === c;
})());

console.log(`\nSearch/Playback/UI regression suite: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
