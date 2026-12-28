# MusicFlow — Final Master Technical Audit (`AUDIT/FINAL_MASTER_AUDIT.md`)

**Audit Date:** 2026-12-18  
**Repository:** `musiccc` (MusicFlow `v4.0.0-OLEDPro`, `versionCode: 400`)  
**Methodology:** Zero-assumption direct inspection of source code, deployment configs, Git tracking/history (`git ls-files`, `git log`), and live execution of `node test/run-node-tests.js` (`12/12` suites passing at baseline).  
**Important Baseline Finding:** Several fixes claimed in `AUDIT/ROUND2_SUMMARY.md` were **not actually applied** to `mobile/android-apk-lite/.../LocalServer.kt` and parts of `MainActivity.kt`, and several new or subtle P0–P2 issues remain in `lib/`, `server.js`, `public/js/app.js`, and repository hygiene.

---

## Severity & Category Summary

| Category | P0 | P1 | P2 | P3 | Total |
|---|---:|---:|---:|---:|---:|
| 1. Critical Bugs & Security Vulnerabilities | 5 | 5 | 2 | 0 | 12 |
| 2. Structural & Logical Problems | 0 | 5 | 4 | 1 | 10 |
| 3. Functional / Working Problems | 1 | 3 | 3 | 0 | 7 |
| 4. UI/UX & Performance Problems | 0 | 0 | 3 | 2 | 5 |
| **Total** | **6** | **13** | **12** | **3** | **34** |

---

## 1. Critical Bugs & Security Vulnerabilities

### [SEC-01] Plaintext Signing Credentials on Disk, Tracked APK/Scratch Binaries & Historical Secret Exposure
- **Severity:** P0
- **Exact File Path + Line Range:** `mobile/android-apk-lite/keystore.properties` (on disk), `mobile/android-apk-lite/release-key.jks` (on disk), `.gitignore:1-71`, Git history prior to commit `77bea922` (`data/userData.json`, `mobile/android-apk-lite/keystore.properties`), plus tracked binaries in `git ls-files`: `app/release/MusicFlow.apk`, `public/MusicFlow.apk`, `mobile/android-apk-lite/MusicFlow.apk`, `mobile/android-apk-lite/apk-output/MusicFlow.apk`, `mobile/android-apk-lite/app/release/MusicFlow.apk`, `test.mp3`.
- **Root Cause:** Although `.gitignore` ignores `keystore.properties`, `*.jks`, `*.apk`, and `test.mp3`, previously committed APKs and `test.mp3` remain tracked in the Git index, `keystore.properties` + `release-key.jks` sit on disk while `mobile/android-apk-lite/app/build.gradle.kts:36-42` reads env vars (`KEYSTORE_PASSWORD`), and historical commits (`77bea922~1` and earlier) still contain `keystore.properties` and `data/userData.json`.
- **Concrete Fix:** Keep `keystore.properties`, `*.jks`, `*.keystore`, `data/`, `.env`, `*.apk`, `*.aab`, and `test.mp3` in `.gitignore` (explicitly covering `mobile/android-apk-lite/keystore.properties` and `app/release/`). With user confirmation, untrack prebuilt APKs/`test.mp3` (`git rm --cached`) and rotate the Android signing keystore + scrub Git history (`git filter-repo` / BFG).

### [SEC-02] Live DOM XSS in AI Playlist Thinking Banner & Unescaped `ChartsManager` Retry `onclick`
- **Severity:** P0
- **Exact File Path + Line Range:** `public/js/app.js:11590-11597`, `public/js/app.js:11637`, `public/js/app.js:12024-12027`
- **Root Cause:**
  1. `AiDiscoverManager._showThinking(msg)` writes `${msg}` directly into `grid.innerHTML` without escaping, and `generatePlaylist()` passes raw `#aiPlaylistPromptInput` user input (`Creating playlist for: "${prompt}"`) into `_showThinking()`.
  2. `ChartsManager.load(chart)` interpolates `chart` into an inline `onclick="ChartsManager.load('${chart}')"` handler inside `grid.innerHTML`.
- **Concrete Fix:** Escape `${esc(msg)}` (or set `.textContent`) in `_showThinking()`, and replace `ChartsManager`'s inline `onclick` with a `<button type="button" class="charts-retry-btn">` bound via `addEventListener('click', ...)` matching `TrendingManager`.

### [SEC-03] Unsanitized URL/HTML Interpolation in Downloaded & Mood Preset Renderers
- **Severity:** P0
- **Exact File Path + Line Range:** `public/js/app.js:7871`, `public/js/app.js:8675`
- **Root Cause:**
  1. `DownloadedSongsManager.render` uses `src="${esc(s.thumbnail || '/icons/icon-192.png')}"` instead of `thumb(s)`, permitting `javascript:` or `data:` URLs if a stored track thumbnail is malformed.
  2. `MoodMixManager.renderPage` interpolates `p.emoji` unescaped (`<span>${p.emoji || '🎭'}</span>`) into `list.innerHTML`.
- **Concrete Fix:** Use `thumb(s)` for the downloaded card thumbnail and `esc(p.emoji || '🎭')` for mood preset emoji rendering.

### [SEC-04] `LocalServer.kt` Still Exposes Wildcard CORS, Unscrubbed `geminiApiKey`, Overwrite Sync & Path Traversal
- **Severity:** P0
- **Exact File Path + Line Range:** `mobile/android-apk-lite/app/src/main/java/com/musicflow/player/LocalServer.kt:129-175, 1794-1832, 1911-1933`
- **Root Cause:** Contrary to `AUDIT/ROUND2_SUMMARY.md`, `LocalServer.kt` on disk still emits `Access-Control-Allow-Origin: *` on all JSON/CORS/static responses, performs no `Host`/`Origin` validation, returns raw `SharedPreferences` JSON without stripping `geminiApiKey`, overwrites the entire `data` string on `POST /api/user-data`, and calls `assets.open("public/$filePath")` without rejecting `..`, `\`, or NUL bytes (while falling back to `public/index.html` on unknown `/api/*` paths).
- **Concrete Fix:** (Deferred to Android phase per Phase 1 constraint) Enforce loopback `Host`/`Origin` checks (421/403), strip `geminiApiKey` and merge JSON objects on `/api/user-data`, reject traversal segments in `serveStaticFile`, and return `404` JSON for unknown `/api/*` routes.

### [SEC-05] `isLocalLikeHost()` Permits Arbitrary Public IPv4 Addresses
- **Severity:** P0
- **Exact File Path + Line Range:** `lib/middleware/security.js:30-42`
- **Root Cause:** Lines 37–39 accept any dotted-quad IPv4 whose octets are `<= 255` (`8.8.8.8`, `203.0.113.5`, etc.) as "local-like", defeating the `Host` guard whenever an IPv4 literal is used in `Host`.
- **Concrete Fix:** Restrict IPv4 literals in `isLocalLikeHost()` to `isPrivateIp(hostname)` (loopback `127.0.0.0/8`, RFC1918 `10/8`, `172.16/12`, `192.168/16`, link-local `169.254/16`, CGNAT `100.64/10`) unless explicitly added via `MUSICFLOW_ALLOWED_HOSTS`.

### [SEC-06] Browser Gemini Calls Expose API Key in Query String; Backend `/api/ai/*` Has Unhandled JSON Parse & Swallowed Error Statuses
- **Severity:** P1
- **Exact File Path + Line Range:** `public/js/app.js:11311, 11352, 11392`, `lib/routes/ai.js:7-13, 39-40, 65-67, 80-82, 96-98, 112-114`, `lib/services/gemini.js:68-77`
- **Root Cause:**
  1. `GeminiAI` in `app.js` bypasses `/api/ai/*` and calls `generativelanguage.googleapis.com/...?key=...` directly, exposing the key in query strings.
  2. In `lib/routes/ai.js`, `parseJsonSongArray()` calls `JSON.parse(match[0])` without `try/catch`, turning truncated Gemini output into a `500` error; `smart-radio`, `song-info`, and `playlist-gen` swallow upstream status codes (`401`/`403`/`429`/`504`) into `500`; `/api/ai/generate` leaks raw `e.message`.
  3. `lib/services/gemini.js:68-71` overwrites upstream HTTP `401`/`403`/`429` status codes to `400` whenever `json.error` is present.
- **Concrete Fix:** Wrap `parseJsonSongArray()` safely, preserve `400`/`401`/`403`/`429`/`502`/`504` status codes in `gemini.js` and `ai.js`, sanitize error messages returned to clients, and support fallback models in `lib/services/gemini.js`.

### [SEC-07] Missing `trust proxy` on Cloud Platforms & Missing Express JSON Parse Error Handler
- **Severity:** P1
- **Exact File Path + Line Range:** `server.js:70-78`
- **Root Cause:**
  1. `RUNNING_ON_CLOUD` deployments sit behind reverse proxies (Render, Railway, Fly, Heroku), yet `app.set('trust proxy', 1)` is never configured. `createRateLimiter` keys by `req.ip`, causing all users to share one global rate-limit bucket.
  2. `express.json({ limit: '2mb' })` has no 4-argument JSON error middleware, so malformed JSON `POST` bodies return Express's default HTML error page instead of `400` JSON.
- **Concrete Fix:** Set `if (RUNNING_ON_CLOUD) app.set('trust proxy', 1);` in `createApp()`, and add an Express error middleware returning `400` `{ error: 'Invalid JSON request body' }` for `entity.parse.failed` / `SyntaxError` and `413` for `entity.too.large`.

### [SEC-08] `saveUserData()` Lacks Prototype-Key Sanitization & Temp-File Cleanup; `archiveSession()` Collision Risk
- **Severity:** P1
- **Exact File Path + Line Range:** `lib/store/userData.js:13-27, 78-94, 101-126`
- **Root Cause:**
  1. `scrubSecrets()` does not strip `__proto__`, `constructor`, or `prototype` keys before `{ ...current, ...safePatch }` object spreading.
  2. `saveUserData()` does not remove `${USER_DATA_FILE}.${process.pid}.tmp` if `writeFile` or `rename` fails (e.g., Windows `EPERM`/`EBUSY`).
  3. `archiveSession()` names files solely with `toISOString()`, so concurrent calls within the same millisecond overwrite each other.
- **Concrete Fix:** Delete `__proto__`/`constructor`/`prototype` keys recursively in `scrubSecrets()` (or a dedicated sanitizer), clean up `tmpFile` in `catch`, and append a short `crypto.randomUUID().slice(0, 6)` suffix to archive filenames.

### [SEC-09] Android `MainActivity.kt` Unclosed Update Response, Redirect Policy, Permission Origin Check & Scoped Storage Failure
- **Severity:** P1
- **Exact File Path + Line Range:** `mobile/android-apk-lite/app/src/main/java/com/musicflow/player/MainActivity.kt:454, 506-508, 1181-1189, 1232-1247`
- **Root Cause:** `onPermissionRequest` validates `origin.host` without verifying `scheme == "http"` and `port == LOCAL_PORT`; `installAppUpdate` uses `.followSslRedirects(false)` only (still follows same-scheme redirects) and leaks `Response` on non-2xx; `saveTrackToDevice` uses `Environment.getExternalStoragePublicDirectory`, which fails under scoped storage on Android 11–14 (`targetSdk 35`); `sendSpeechEvent` omits `\u2028`/`\u2029` escaping.
- **Concrete Fix:** (Deferred to Android phase) Enforce scheme+port in `onPermissionRequest`, `.followRedirects(false)` + `.use {}` in `installAppUpdate`, `MediaStore` on API 29+, and `JSONObject.quote(data)`.

### [SEC-10] Duplicate `public/MusicFlow.apk` Bypasses `/MusicFlow.apk` Route & `hostGuardMiddleware`
- **Severity:** P1
- **Exact File Path + Line Range:** `server.js:73-78`, `lib/routes/system.js:128-136`, `public/MusicFlow.apk`
- **Root Cause:** `express.static('public')` serves `public/MusicFlow.apk` directly without `hostGuardMiddleware` and separately from `ROOT_DIR/MusicFlow.apk` in `system.js:128`. Additionally, `corsMiddleware` runs on non-`/api` routes without `hostGuardMiddleware`.
- **Concrete Fix:** Apply `hostGuardMiddleware` consistently before `corsMiddleware` (or on `/MusicFlow.apk` as well), have `system.js` check `ROOT_DIR/MusicFlow.apk` with fallback/single canonical source, and document/de-duplicate `public/MusicFlow.apk`.

### [SEC-11] `MUSICFLOW_PIN` Middleware Locks Out Web UI Completely
- **Severity:** P2
- **Exact File Path + Line Range:** `server.js:76`, `lib/middleware/security.js:77-89`, `public/js/app.js`
- **Root Cause:** Enabling `MUSICFLOW_PIN` rejects every `/api/*` call without `X-MusicFlow-Pin`, but `public/js/app.js` has no mechanism to read, store, or transmit `X-MusicFlow-Pin`.
- **Concrete Fix:** Document `MUSICFLOW_PIN` as headless/API-only for now in `.env.example`, or add frontend `X-MusicFlow-Pin` prompt/header support in Phase 2.

### [SEC-12] `lib/zip.js` Missing `stat.isFile()` Check & Partial Output Cleanup on Mid-Stream Write Error
- **Severity:** P2
- **Exact File Path + Line Range:** `lib/zip.js:115-126, 200-203`
- **Root Cause:** `writeStoredZip` does not verify `stat.isFile()`, causing directory paths to fail later with `EISDIR` inside `crc32File`; on failure before `out.end()`, a partial `.zip` remains on disk unless the caller unlinks it.
- **Concrete Fix:** Assert `stat.isFile()` before reading and best-effort unlink `outPath` in `writeStoredZip`'s `catch` block.

---

## 2. Structural & Logical Problems

### [STR-01] Ambiguous Dual `index.html` Entry Points & Broken `vercel.json`
- **Severity:** P1
- **Exact File Path + Line Range:** `index.html:1-1290`, `public/index.html:1-2182`, `vercel.json:1-7`, `.github/workflows/deploy.yml:29-35`
- **Root Cause:** Root `index.html` is the marketing landing page for `musicwalahnar.com` (GitHub Pages), while `public/index.html` is the full Web App served by `server.js` and bundled into Android. `vercel.json` rewrites `/api/(.*)` to `/server.js` (which does not export a default Express/serverless handler, binds a listening socket when run directly, and depends on `yt-dlp`, `ffmpeg`, and writable local `data/`) and rewrites `/(.*)` to `/public/$1` (shadowing root `index.html`).
- **Concrete Fix:** Clearly document root `index.html` (static landing site) vs `public/index.html` (Web App) in `PROJECT_STRUCTURE.md` / `DEPLOY_GUIDE.md`; fix `vercel.json` so it does not falsely route `/api/*` to an incompatible stateful `server.js` (or serve the static landing site cleanly while documenting Render/Railway/Docker for the backend).

### [STR-02] Unrelated `CircleToSearch/` Directory & Duplicate Tracked Binaries in Repo
- **Severity:** P1
- **Exact File Path + Line Range:** `CircleToSearch/*` (12 tracked Python files + `__pycache__`), `app/release/MusicFlow.{apk,aab}`, `public/MusicFlow.apk`, `mobile/android-apk-lite/MusicFlow.apk`, `mobile/android-apk-lite/apk-output/MusicFlow.apk`, `mobile/android-apk-lite/app/release/MusicFlow.apk`, `MusicFlow.exe`, `test.mp3`
- **Root Cause:** An unrelated Windows Python screen-capture/OCR utility (`CircleToSearch/`) and 5 tracked copies of `MusicFlow.apk` + `test.mp3` are committed in the MusicFlow repo, inflating repo size and polluting `git ls-files`.
- **Concrete Fix:** Keep files on disk untouched unless user confirms deletion; ensure `.gitignore` ignores all generated binary artifacts (`MusicFlow.apk`, `MusicFlow.exe`, `test.mp3`, `CircleToSearch/__pycache__/`), and document `CircleToSearch/` separation / removal plan for user confirmation.

### [STR-03] Stream Double-Fallback Race, Windows Temp-File `EBUSY` Leak & `killChildProcess` Grandchild Leak
- **Severity:** P1
- **Exact File Path + Line Range:** `lib/routes/media.js:250-261, 904-911`, `lib/services/ytdlp.js:45-54`
- **Root Cause:**
  1. In `fetchAndProxyAudio`, `proxyReq.on('timeout')` calls `proxyReq.destroy(); giveUp('socket timeout')`, and `proxyReq.destroy()` triggers `'error'`, calling `giveUp()` a second time and potentially spawning two concurrent fallback processes. Also `res.on('close')` does not destroy `proxyRes` after headers are sent.
  2. In `GET /api/download/:videoId`, `abortDownload()` calls `cleanup()` while `fs.createReadStream(targetFile)` is still open (`stream` is never `.destroy()`ed), causing `fs.unlinkSync` to fail with `EBUSY` on Windows and leak temp files.
  3. In `lib/services/ytdlp.js:46`, `if (!proc || proc.killed) return;` skips `taskkill /T /F /PID` when `AbortController` already set `proc.killed = true`, leaving `ffmpeg` grandchildren alive on Windows.
- **Concrete Fix:** Guard `giveUp()` with a per-attempt `settled` flag in `fetchAndProxyAudio` and destroy `proxyRes` on `res` close; track `activeReadStream` in `/api/download/:videoId` and call `activeReadStream.destroy()` before `cleanup()`; in `killChildProcess()`, check `proc.exitCode !== null` instead of `proc.killed` and run `taskkill /T /F` asynchronously without blocking the event loop.

### [STR-04] Unaborted Search `yt-dlp` Processes, `playlistJobs` WorkDir Leak & Waiter Cancellation Gap
- **Severity:** P1
- **Exact File Path + Line Range:** `lib/routes/search.js:64-100, 232-235, 320, 388, 465, 523, 568, 615`, `lib/routes/media.js:980-985`, `lib/services/playlistJobs.js:40-46`
- **Root Cause:**
  1. None of the routes in `lib/routes/search.js` pass an `AbortSignal` tied to `req.on('close')` to `runYtDlp()`, so cancelled user searches continue executing `yt-dlp` for 12–25 seconds.
  2. The `.catch()` handler on `runPlaylistJob(job)` in `lib/routes/media.js:980` sets `job.status = 'error'` without removing `job.workDir`.
  3. `acquireDownloadSlot()` in `playlistJobs.js` leaves cancelled job waiters queued until slots free up.
- **Concrete Fix:** Attach request-scoped `AbortController` signals to `runYtDlp` calls in `lib/routes/search.js`, remove `job.workDir` in `media.js:980`'s `.catch()`, and support signal cancellation in `acquireDownloadSlot()`.

### [STR-05] `fetchText()` Redirects Do Not Clear Outer Deadline Timer
- **Severity:** P1
- **Exact File Path + Line Range:** `lib/services/cache.js:81-150`
- **Root Cause:** On 3xx redirects (`line 118`), `fetchText` delegates to a recursive call without clearing `deadline` or marking the outer handle settled, so cumulative redirect latency exceeding `timeoutMs + 500` prematurely resolves `null` while the inner request keeps running.
- **Concrete Fix:** Clear `deadline` and mark the outer promise handed off before recursing in `fetchText()`, mirroring `downloadBinaryDirect` in `lib/services/ytdlp.js`.

### [STR-06] Conflicting Dual Android Projects (`mobile/android/` vs `mobile/android-apk-lite/`)
- **Severity:** P2
- **Exact File Path + Line Range:** `mobile/android/` (thin client `com.musicflow.mobile`) vs `mobile/android-apk-lite/` (standalone NanoHTTPD APK `com.musicflow.player`)
- **Root Cause:** Two parallel Android codebases share the repo with differing Gradle DSLs, dependencies, and patch levels, creating recurring drift.
- **Concrete Fix:** Designate `mobile/android-apk-lite/` as the canonical Android target and archive or deprecate `mobile/android/` after user confirmation.

### [STR-07] Backend Logic Duplicated Across Node (`lib/`) and Kotlin (`LocalServer.kt`)
- **Severity:** P2
- **Exact File Path + Line Range:** `lib/routes/*`, `lib/services/*` vs `mobile/android-apk-lite/app/src/main/java/com/musicflow/player/LocalServer.kt:1-1954`
- **Root Cause:** `LocalServer.kt` reimplements search, stream resolution, lyrics, user-data, and downloads in Kotlin via Invidious scraping and omits `/api/ai/*`, `/api/network-info`, and `/api/version`.
- **Concrete Fix:** Maintain a shared API contract document/test suite and mirror missing endpoints in `LocalServer.kt` during the Android phase.

### [STR-08] Unused `public/dist/` Build Pipeline (`npm run build:web`)
- **Severity:** P2
- **Exact File Path + Line Range:** `scripts/build-web.js:1-62`, `public/index.html:18, 2121`, `server.js:78`
- **Root Cause:** `npm run build:web` writes fingerprinted assets to `public/dist/asset-manifest.json`, but neither `server.js` nor `public/index.html` ever serves or references `public/dist/`.
- **Concrete Fix:** Either serve `public/dist/` in production when `asset-manifest.json` exists or clearly mark `build:web` as an optional asset verification/prebuild step.

### [STR-09] Synchronous `probeVideoStream` Blocks Event Loop; Windows `yt-dlp.exe` `EBUSY` Rename
- **Severity:** P2
- **Exact File Path + Line Range:** `lib/services/searchHelpers.js:335-363`, `lib/services/ytdlp.js:326`
- **Root Cause:** `probeVideoStream` uses `spawnSync` (blocking the single Node thread up to 20s per video download); `updateYtDlp` uses `fs.renameSync`, which fails with `EPERM`/`EBUSY` on Windows if `yt-dlp.exe` is currently running.
- **Concrete Fix:** Convert `probeVideoStream` to async `execFile` (`await probeVideoStreamAsync(...)`) and guard Windows in-use binary replacement by only updating when idle or using async retry/warning.

### [STR-10] Stale `.env.example` & Header Version Comments
- **Severity:** P3
- **Exact File Path + Line Range:** `.env.example:1-32`, `public/js/app.js:2`
- **Root Cause:** `.env.example` omits `MUSICFLOW_PIN`, `MUSICFLOW_DATA_DIR`, `MUSICFLOW_ALLOWED_ORIGINS`, `MUSICFLOW_ALLOWED_HOSTS`, `MUSICFLOW_INSECURE_TLS`, and `MUSICFLOW_RATE_LIMIT_MAX`; `public/js/app.js:2` still has `MusicFlow v3.0` banner comment.
- **Concrete Fix:** Document all supported env vars in `.env.example` and update stale comments.

---

## 3. Functional / Working Problems

### [FUN-01] `ChartsManager` Retry Button Crashes with `ReferenceError`
- **Severity:** P0
- **Exact File Path + Line Range:** `public/js/app.js:12024-12027`
- **Root Cause:** `ChartsManager` is scoped inside the top-level IIFE (`public/js/app.js:5`), so `onclick="ChartsManager.load('${chart}')"` throws `ReferenceError: ChartsManager is not defined` when clicked.
- **Concrete Fix:** Replace inline `onclick` with a delegated/direct `addEventListener('click', () => this.load(chart))`.

### [FUN-02] `streamViaPipeFallback` Can Run Before `whenYtDlpReady()` Completes
- **Severity:** P1
- **Exact File Path + Line Range:** `lib/routes/media.js:94-109, 446-455`
- **Root Cause:** When `/api/stream/:videoId` hits `audioUrlCache` during startup and the cached CDN URL returns 403, `fetchAndProxyAudio` falls back to `streamViaPipeFallback` before `whenYtDlpReady()` has resolved `ytDlpPath`.
- **Concrete Fix:** `await whenYtDlpReady()` at the start of `/api/stream/:videoId` (or inside `streamViaPipeFallback` before spawning).

### [FUN-03] Video Downloads Risk OOM in Android WebView & Bloating IndexedDB
- **Severity:** P1
- **Exact File Path + Line Range:** `public/js/app.js:5010-5032`
- **Root Cause:** `downloadSong()` stores even large MP4 videos into `DownloadedSongsManager` (IndexedDB) and calls `FileReader.readAsDataURL(blob)` to send base64 across the Android `JavascriptInterface`, risking OOM crashes on 1080p/4K downloads.
- **Concrete Fix:** Skip IndexedDB offline audio storage (and base64 bridge copy) for large video blobs (`isVideo`), or route Android downloads exclusively through `startNativeDownloadAdvanced` (already done at line 4856 when `MusicFlowAndroid` exists, leaving only desktop/mobile browser IndexedDB bloat).

### [FUN-04] Service Worker Cache-Bust Pollution & Delayed Static Asset Updates
- **Severity:** P1
- **Exact File Path + Line Range:** `public/sw.js:57-78, 88-111`, `public/js/app.js:3888`
- **Root Cause:** `fetchRecommendations(true)` appends `&t=${Date.now()}`, creating unmatchable cache entries in `sw.js`, while static assets (`/js/app.js`, `/css/style.css`) use Cache-First + background refresh so users only see updates on a subsequent load.
- **Concrete Fix:** Strip cache-buster `t` or skip SW caching when `t` is present, and ensure update toast triggers cleanly on SW install/activate.

### [FUN-05] `/api/suggestions` Runs Full `ytsearch5` Scrape Instead of Autocomplete & Ignores Abort
- **Severity:** P2
- **Exact File Path + Line Range:** `lib/routes/search.js:266-300`
- **Root Cause:** Typing in the search box spawns `yt-dlp ytsearch5:` without `AbortSignal`, taking 1–4 seconds per uncached prefix.
- **Concrete Fix:** Attach `req.on('close')` `AbortController` to `/api/suggestions` (and consider YouTube suggest endpoint with safe fallback in a future functional pass).

### [FUN-06] `/api/search` Ignores `limit` Query Parameter Sent by Frontend
- **Severity:** P2
- **Exact File Path + Line Range:** `lib/routes/search.js:49-121`, `public/js/app.js:11693, 11896, 12014, 12127`
- **Root Cause:** Frontend passes `&limit=1`, `&limit=15`, `&limit=25`, while `/api/search` hardcodes `ytsearch15:` and returns all deduplicated items.
- **Concrete Fix:** Honor clamped `limit` (`1..25`, default `15`) in `/api/search` without breaking existing callers.

### [FUN-07] `GeminiAI` Client Calls Lack Request Timeouts & `AiDiscoverManager._searchCache` Is Unbounded
- **Severity:** P2
- **Exact File Path + Line Range:** `public/js/app.js:11311, 11353, 11393, 11534, 11690-11701`
- **Root Cause:** `GeminiAI` `fetch()` calls have no `AbortController` timeout, and `AiDiscoverManager._searchCache` grows without eviction cap.
- **Concrete Fix:** Add `AbortController` timeouts to `GeminiAI` fetches (or route through `/api/ai/*`) and bound `_searchCache` (e.g., max 200 entries).

---

## 4. UI/UX & Performance Problems

### [UIX-01] Monolithic Unbundled `app.js` (498 KB) & `style.css` (249 KB, 769 `!important`)
- **Severity:** P2
- **Exact File Path + Line Range:** `public/js/app.js:1-12196` (`498,220` bytes), `public/css/style.css:1-8841` (`249,491` bytes, `769` `!important` occurrences)
- **Root Cause:** All frontend modules and styles live in two giant files loaded unminified, slowing parse/first-paint on mobile WebViews and making CSS overrides brittle.
- **Concrete Fix:** Split `app.js` and `style.css` into modular files with a real minifier/bundler in Phase 2, and wire `public/dist/` into production serving.

### [UIX-02] External Google Fonts & YouTube IFrame API Lack Local Fallbacks
- **Severity:** P2
- **Exact File Path + Line Range:** `public/index.html:17, 2120`, `index.html:30`
- **Root Cause:** `Inter` and `Plus Jakarta Sans` are fetched from `fonts.googleapis.com`; offline PWA/APK users fall back to system fonts.
- **Concrete Fix:** Bundle `Inter` `.woff2` files locally in `public/fonts/` with `@font-face` declarations in Phase 2.

### [UIX-03] Event Listener & Interval Accumulation in Long Sessions
- **Severity:** P2
- **Exact File Path + Line Range:** `public/js/app.js` (`331` `addEventListener` calls vs `16` `removeEventListener` calls; `8` `setInterval` calls at lines `867, 2602, 2746, 5529, 6473, 8219, 8270, 9428`)
- **Root Cause:** Repeated list renders attach fresh per-element listeners instead of container delegation in several sections, and multiple polling/animation intervals run concurrently.
- **Concrete Fix:** Migrate remaining per-row listeners (`renderSongList`, `updateQueueUI`, `renderPlaylistSelect`) to delegated container handlers in Phase 2.

### [UIX-04] Incomplete ARIA Labels on Icon-Only Buttons
- **Severity:** P3
- **Exact File Path + Line Range:** `public/index.html` (`325` `<button>` elements, only `84` `aria-label` attributes), `public/js/app.js:4322, 4169-4170`
- **Root Cause:** Many static and dynamically rendered icon-only buttons rely solely on `title` rather than `aria-label`.
- **Concrete Fix:** Add `aria-label` to all remaining icon-only buttons in `public/index.html` and dynamic renderers in Phase 2.

### [UIX-05] Incomplete Modal Focus Trapping & Interactive `<div>` Semantics
- **Severity:** P3
- **Exact File Path + Line Range:** `public/index.html`, `public/js/app.js:3241, 3429, 4163, 4316`
- **Root Cause:** While `showConfirmDialog` traps Tab/Esc, existing modals and clickable `<div>` cards/rows lack uniform focus trapping/restoration and keyboard `Enter`/`Space` activation.
- **Concrete Fix:** Introduce a shared modal controller and keyboard-accessible card/row semantics in Phase 2.

---

## Phase 1 Stabilization Scope (For Approval Before Editing)

Per Step 3 & Negative Constraints, **Phase 1 will fix ONLY P0/P1 backend, security, validation, and repo/deployment hygiene issues (plus the 3 P0/P1 XSS/crash bugs in `public/js/app.js` if approved, while NOT touching `public/css/style.css`, Android, or Desktop code)**:
1. `lib/middleware/security.js`: Restrict `isLocalLikeHost()` IPv4 check to `isPrivateIp(hostname)`; ensure `/MusicFlow.apk` / origin checks are safe.
2. `server.js`: Set `trust proxy` when `RUNNING_ON_CLOUD`; apply `hostGuardMiddleware` on `/MusicFlow.apk` (and `/api/download-apk`); add Express JSON parse & payload-too-large error handler returning JSON `400`/`413`.
3. `lib/store/userData.js`: Strip `__proto__`/`constructor`/`prototype` keys in `scrubSecrets()`; clean up failed `tmpFile` writes; add random suffix to `archiveSession` filenames.
4. `lib/services/cache.js`: Clear outer `deadline` timer on 3xx redirects in `fetchText()`.
5. `lib/services/gemini.js` & `lib/routes/ai.js`: Preserve upstream `401`/`403`/`429` status codes in `callGemini`, safely catch `JSON.parse` in `parseJsonSongArray()`, sanitize error messages, and propagate status codes cleanly.
6. `lib/services/ytdlp.js`: Fix `killChildProcess()` so `taskkill /T /F` still runs on Windows when `AbortController` marks `proc.killed = true` (checking `proc.exitCode === null`); use non-blocking `spawn` for `taskkill` and `crypto.randomUUID()` for update temp names.
7. `lib/services/playlistJobs.js` & `lib/routes/media.js` & `lib/routes/search.js` & `lib/zip.js`:
   - Guard `giveUp()` against double-firing in `fetchAndProxyAudio` and destroy `proxyRes` on client disconnect.
   - `await whenYtDlpReady()` before `streamViaPipeFallback`.
   - Destroy `fs.createReadStream` before `cleanup()` on aborted `/api/download/:videoId`; convert `probeVideoStream` to async so downloads never stall the event loop.
   - Attach request-abort `AbortController` to `runYtDlp` calls in `lib/routes/search.js` and honor optional `limit` param safely.
   - Clean up `job.workDir` on unexpected `runPlaylistJob` failure; add `stat.isFile()` and partial-file unlink in `lib/zip.js`.
8. `public/js/app.js` (security/crash fixes only, no styling changes): Escape `msg` in `AiDiscoverManager._showThinking()`, fix `ChartsManager` `ReferenceError`/XSS retry button, use `thumb(s)` in `DownloadedSongsManager.render`, and `esc(p.emoji)` in `MoodMixManager.renderPage`.
9. Repo/Deployment config hygiene: Clarify root `index.html` vs `public/index.html` and fix/replace broken `vercel.json`; ensure `.gitignore` explicitly covers `mobile/android-apk-lite/keystore.properties` and sensitive/generated local files (without deleting any files); update `.env.example` with all supported security env vars.
