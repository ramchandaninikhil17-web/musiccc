# MusicFlow — Fix Prompts (`AUDIT/FIX_PROMPTS.md`)

Clusters are ordered so foundational fixes (versioning, security, modularization) unblock platform builds and final test/CI verification.

---

## Cluster 1 — Shared Version Config, Backend Security & Reliability (`B-01..B-18`, `B-19..B-21`)
- **Goal:** Modularize `server.js` (<150 lines) without changing API behavior, close SSRF/CORS/TLS/validation/Gemini-header/process-leak gaps, support `MUSICFLOW_DATA_DIR` and `MUSICFLOW_PIN`, and introduce single-source `version.json`.
- **Exact Files:** `version.json`, `package.json`, `server.js`, `src/**`, `lib/zip.js`, `prepare-binaries.js`, `Dockerfile`, `.dockerignore`, `vercel.json`
- **Issue IDs:** `B-01`, `B-02`, `B-03`, `B-04`, `B-05`, `B-06`, `B-07`, `B-08`, `B-09`, `B-10`, `B-11`, `B-12`, `B-13`, `B-14`, `B-15`, `B-16`, `B-17`, `B-18`, `B-19`, `B-20`, `B-21`, `D-02`, `D-04`
- **Steps:**
  1. Create `version.json` (`{"version":"4.0.0-OLEDPro","semver":"4.0.0","versionCode":400}`) and wire `GET /api/version`.
  2. Extract `src/config.js`, `src/middleware/security.js`, `src/store/userData.js`, `src/services/{ytdlp,cache,gemini,playlistJobs}.js`, `src/routes/*.js`. Keep `server.js` < 150 lines and export `app` for smoke tests.
  3. Enforce strict Host guard (reject malformed `[...]` hosts, optionally require `X-MusicFlow-Pin` if `MUSICFLOW_PIN` is set), remove manual `'Access-Control-Allow-Origin': '*'` overrides on stream/download, add per-route rate limiting and `isYouTubeId` / input validation everywhere.
  4. Enforce HTTPS + non-private IP DNS lookup in `fetchAndProxyAudio`, remove `--no-check-certificates` (gate behind `MUSICFLOW_INSECURE_TLS=1` default OFF), move Gemini key to `x-goog-api-key` header, add request `AbortController`s + timeouts + child process cleanup on client abort, fix `updateYtDlp` cooldown/lockout, support `MUSICFLOW_DATA_DIR`, and harden `lib/zip.js` + `Dockerfile`/`.dockerignore`.
- **Do Not Touch:** `public/`, `mobile/`, `desktop/`, `test/*.test.js` (except adding `test/security.test.js`).
- **Acceptance Criteria:** `node --check` passes on all `.js` files; `npm start` serves `/api/health` and `/api/version`; `node test/security.test.js` passes (421 bad Host, no CORS for foreign Origin, rate-limit 429, bad-id 400, key scrubbing, ZIP traversal rejection).
- **Tests Before/After:** `node test/zip.test.js`, `node test/security.test.js`.
- **Rollback:** `git reset --hard HEAD`

---

## Cluster 2 — Frontend Crash Fixes, XSS, Offline & Modularization (`F-01..F-21`)
- **Goal:** Eliminate all `ReferenceError` runtime crashes, resolve the `DualBufferEngine`/`CrossfadeManager` collision, fix XSS/memory leaks/SW offline fallback, fix 67 broken `rgba()` CSS values, modularize `public/js/app.js` + `public/css/style.css`, and upgrade accessibility + UX dialogs.
- **Exact Files:** `public/index.html`, `public/js/**`, `public/css/**`, `public/sw.js`, `scripts/build-web.js`, `index.html`
- **Issue IDs:** `F-01`, `F-02`, `F-03`, `F-04`, `F-05`, `F-06`, `F-07`, `F-08`, `F-09`, `F-10`, `F-11`, `F-12`, `F-13`, `F-14`, `F-15`, `F-16`, `F-17`, `F-18`, `F-19`, `F-20`, `F-21`
- **Steps:**
  1. Fix `syncBridgePlaybackState`, `syncBridgeMetadata`, `syncBridgeQueue`, `updateTrackUI`, `seekTo`, `queueIndex`/`updateQueueBadge`, `setPlaybackSpeed`, `isRepeat`, and `downloadSong(currentSong, false, 'video')`.
  2. Remove conflicting duplicate `#audioPlayer` bindings by unifying crossfade on `CrossfadeManager` (eliminating `DualBufferEngine` swap loss of EQ/Watchdog).
  3. Fix downloaded track branch parity (`else if`), cache/revoke `blob:` URLs, guard `YouTubeDirectPlayer` when offline, fix `PomodoroManager` interval/node cleanup, fix `startVolChange` `touchcancel`, and return `503` JSON fallback in `sw.js`.
  4. Escape all dynamic `innerHTML` writes with `esc()`/`escId()`, replace blocking `confirm()` with async `<div role="alertdialog">`, add offline banner + `online` sync flush, fix 67 `rgba(29, 185, 84, )` rules and HTML encoding glitch, add `aria-label`s, modal focus traps/`Escape` handling, >=44px touch targets, and `prefers-reduced-motion`.
  5. Split `app.js` into logical modules under `public/js/modules/` (with a deterministic `scripts/build-web.js` bundle/concat step keeping `public/js/app.js` and `dom-ids.test.js` compatible).
- **Do Not Touch:** `server.js`, `mobile/`, `desktop/`.
- **Acceptance Criteria:** `node test/dom-ids.test.js`, `node test/playlist-remove.test.js`, `node test/queue-reorder.test.js`, `node test/browse-discovery.test.js` all pass; XSS injection test passes; zero console errors when loading and interacting in headless/browser check.
- **Tests Before/After:** `node --check` on all frontend JS + `node test/dom-ids.test.js`.
- **Rollback:** `git reset --hard HEAD`

---

## Cluster 3 — Android Standalone & Thin Client Fixes (`A-01..A-20`)
- **Goal:** Fix Android build portability, R8 ProGuard rules, security gaps in `LocalServer.kt` & `MainActivity.kt`, scoped storage downloads, and `PlaybackService` audio lifecycle.
- **Exact Files:** `mobile/android-apk-lite/**`, `mobile/android/**`
- **Issue IDs:** `A-01`, `A-02`, `A-03`, `A-04`, `A-05`, `A-06`, `A-07`, `A-08`, `A-09`, `A-10`, `A-11`, `A-12`, `A-13`, `A-14`, `A-15`, `A-16`, `A-17`, `A-18`, `A-19`, `A-20`
- **Steps:**
  1. Remove hardcoded `org.gradle.java.home` in `gradle.properties` and `gradlew.bat`, add Unix `gradlew`, add `syncWebAssets` task in `app/build.gradle.kts`, read `version.json`, prune unused Media3 dependencies, update `targetSdk` to 35, and fix `build.bat` so debug builds don't overwrite root `MusicFlow.apk`.
  2. Fix `proguard-rules.pro` (`fi.iki.elonen.**` and `android.support.v4.media.**`).
  3. Harden `LocalServer.kt`: loopback Host guard + strict CORS, JSON merge + `geminiApiKey` scrubbing in `/api/user-data`, path traversal check in `serveStaticFile`, bounded LRU cache with TTL, OkHttp `.use {}` + timeouts + chunked responses, 404 JSON/text parity.
  4. Harden `MainActivity.kt`: strict `scheme == "http" && port == LOCAL_PORT` in navigation/permission checks, `RECEIVER_NOT_EXPORTED` + package-scoped `WEBVIEW_COMMAND`, `followRedirects(false)` + `Content-Type` + `canRequestPackageInstalls()` check in updater, `MIXED_CONTENT_NEVER_ALLOW`, `allowFileAccess = false`, `onRenderProcessGone`, `onJsConfirm`, `OnBackPressedCallback`, `MediaStore` downloads for API 29+, `JSONObject.quote`, runtime permission rationale + `onRequestPermissionsResult`.
  5. Harden `PlaybackService.kt`: AudioFocus, `ACTION_AUDIO_BECOMING_NOISY`, explicit play/pause JS calls, `onTaskRemoved`, WakeLock/WifiLock release in `onDestroy`, `START_NOT_STICKY`. Sync security fixes to `mobile/android/`.
- **Do Not Touch:** `keystore.properties` (keep untracked), `release-key.jks`, `server.js`, `public/`.
- **Acceptance Criteria:** `gradlew.bat lintDebug testDebugUnitTest assembleDebug` succeeds cleanly on this machine.
- **Tests Before/After:** Gradle lint/unit/debug build before & after.
- **Rollback:** `git reset --hard HEAD`

---

## Cluster 4 — Windows Desktop EXE, Scripts & CircleToSearch (`D-01..D-08`, `D-10..D-17`)
- **Goal:** Make the Windows desktop app default to `127.0.0.1` with opt-in LAN sharing, write to `%LOCALAPPDATA%\MusicFlow`, fix WebView2/JobObject/process leaks, add logging + Inno Setup `.iss` script, clean up duplicate launchers, and fix `restart-musicflow.bat`, Pages deploy, and `CircleToSearch`.
- **Exact Files:** `desktop/**`, `create-shortcut.ps1`, `prepare-binaries.js`, `restart-musicflow.bat`, `start.bat`, `start.sh`, `connect-phone.bat`, `.github/workflows/deploy.yml`, `CircleToSearch/**`
- **Issue IDs:** `D-01`, `D-02`, `D-03`, `D-04`, `D-05`, `D-06`, `D-07`, `D-08`, `D-10`, `D-11`, `D-12`, `D-13`, `D-14`, `D-15`, `D-16`, `D-17`
- **Steps:**
  1. Fix `.github/workflows/deploy.yml` to upload only `_site/` static landing files (`index.html`, `CNAME`).
  2. Update `desktop/ServerManager.cs` & `MainForm.cs`: default `HOST=127.0.0.1` + tray toggle `"Allow phones on my Wi-Fi"`, pass `MUSICFLOW_DATA_DIR=%LOCALAPPDATA%\MusicFlow`, restrict `IsLocalhostUri` to exact active port + `http`, check WebView2 runtime upfront, fix JobObject/timeout cleanup, add rotating file logger to `%LOCALAPPDATA%\MusicFlow\logs\app.log`, fix `_allowClose` minimize-to-tray option, and support self-contained `MusicFlow.csproj` + `desktop/installer/MusicFlow.iss` Inno Setup script.
  3. Retire duplicate `MusicFlowLauncher.cs` and `launch-musicflow.ps1` once `create-shortcut.ps1` and `prepare-binaries.js` exclusively use `desktop/`.
  4. Fix `restart-musicflow.bat` to only kill MusicFlow's `server.js` node PID, update banners/ports in `start.bat`/`start.sh`/`connect-phone.bat`, and fix `CircleToSearch` PowerShell env var quoting, clipboard `try/finally`, `%APPDATA%` config path, and `_original_photo` leak.
- **Do Not Touch:** `public/`, `mobile/`.
- **Acceptance Criteria:** `dotnet build desktop/MusicFlow.csproj -c Release` succeeds; `python -m py_compile CircleToSearch/*.py` passes; `restart-musicflow.bat` no longer runs blanket `taskkill` on all `node.exe`.
- **Tests Before/After:** `dotnet build desktop/MusicFlow.csproj -c Release`.
- **Rollback:** `git reset --hard HEAD`

---

## Cluster 5 — Test Suites, Cross-Platform Runner & CI (`T-01`, `D-09`)
- **Goal:** Bring all 11+ Node test suites to 100% pass on Windows and Linux, add security/XSS/smoke tests, and add `.github/workflows/ci.yml`.
- **Exact Files:** `test/**`, `.github/workflows/ci.yml`, `package.json`
- **Issue IDs:** `T-01`, `D-09`
- **Steps:**
  1. Audit and fix each failing assertion in `crossfade.test.js`, `output-device.test.js`, `search-suggest.test.js`, `ui-features.test.js`, `voice.test.js`, `zip.test.js` (cross-platform zip integrity check when `unzip` isn't on Windows PATH), and `client-download.test.js` (auto-boot ephemeral server if port 3000 isn't already running, or keep `run-all.sh` compatibility).
  2. Add `test/security.test.js` (bad Host 421, foreign Origin CORS, PIN auth, rate limit 429, bad ID 400, geminiApiKey scrubbing, XSS payload escaping).
  3. Add `.github/workflows/ci.yml` covering `node --check`, all Node tests on `ubuntu-latest` + `windows-latest`, `bash test/run-all.sh` on Ubuntu, `dotnet build`, and Android `gradlew lintDebug testDebugUnitTest`.
- **Do Not Touch:** Production behavior except genuine bugs uncovered by failing tests.
- **Acceptance Criteria:** Every `node test/*.test.js` exits `0` on Windows; `npm test` runs all suites and passes.
- **Tests Before/After:** Run all `node test/*.test.js` before and after.
- **Rollback:** `git reset --hard HEAD`
