# MusicFlow v4.0.0-OLEDPro — Project Overdrive Final Engineering Report

**Date:** 2026-12-23  
**Base Commit:** `f52fcb9` (`ui`)  
**Repository:** `musiccc` (MusicFlow `v4.0.0-OLEDPro`, `versionCode: 400`)

---

## Summary of Engineering Work

All source trees (frontend SPA, Node.js/Express backend, Windows `.NET 8` WebView2 desktop app + Inno Setup installer, and Android standalone Kotlin APK) were audited, hardened, upgraded, tested, and rebuilt cleanly.

Note: Proprietary Spotify APK code/assets were NOT extracted or reused. All features are independently engineered inside MusicFlow with zero advertisements.

---

## Changes Made in This Pass (`18` tracked files changed + `4` new files)

### 1. Audio DSP & Stereo Integrity (`public/index.html`, `public/js/app.js`, `test/audio-dsp.test.js`)
- Added **Left/Right Stereo Balance** control (`StereoPannerNode`, `-1.0` to `+1.0`, neutral `0.0`, Center reset button, persisted in `eqState`).
- Added **Mono Downmix** accessibility toggle using exact Mid/Side math (`width = 0` outputs `(L+R)/2` to both channels, smoothly ramped, taking precedence over 3D spatial widening, persisted in `eqState`).
- Neutral defaults (`balance = 0`, `spatial = false`, `mono = false`) preserve bit-exact stereo channel integrity.
- Reset to Flat now resets EQ bands, bass boost, stereo balance, mono downmix, and 3D spatial audio.

### 2. Frontend `MUSICFLOW_PIN` Authentication UI (`public/js/app.js`)
- Added same-origin `fetch` wrapper attaching `X-MusicFlow-Pin` exclusively on same-origin `/api/*` requests (never sent to external origins).
- On HTTP `401`, displays a single deduplicated in-app PIN unlock modal, stores the PIN device-local (`mf_serverPin`, never synced to `userData.json`), and retries the failed request.
- Updated `Storage.flushBeacon()` to use `fetch(..., { keepalive: true })` with `X-MusicFlow-Pin` when a PIN is configured (since `sendBeacon` cannot attach custom headers).

### 3. Corrupted Database Auto-Recovery (`lib/store/userData.js`, `test/userdata-recovery.test.js`)
- Hardened `readUserData()` so a corrupted `userData.json` no longer fails with HTTP `500`:
  - Quarantines the corrupt file as `userData.json.corrupt-<timestamp>` (preserving evidence).
  - Scans `data/backups/userData-*.json` newest-first for a valid JSON backup, restores it atomically, and flags `recoveredFromBackup`.
  - Falls back cleanly to `{ schemaVersion: 1, recoveredFromCorrupt: true }` if no valid backup exists.
- Preserved deep secret scrubbing (`geminiApiKey`) and prototype-pollution key filtering (`__proto__`, `constructor`, `prototype`).

### 4. Windows Desktop Native Enhancements (`desktop/MainForm.cs`, `desktop/installer/MusicFlow.iss`)
- Added **Win32 Global Media Keys** (`RegisterHotKey` / `WM_HOTKEY` with `MOD_NOREPEAT`) for `Play/Pause`, `Next`, `Previous`, and `Stop` (gracefully skipping if claimed by another app; cleanly unregistered on exit).
- Persisted `MinimizeToTrayOnClose` and `AllowLanAccess` tray preferences in `%LOCALAPPDATA%\MusicFlowLite\window.json`.
- Guarded `BringToFrontListener` with `IsHandleCreated && !IsDisposed`.
- Extended `CoreWebView2.ProcessFailed` recovery to handle `RenderProcessExited`, `RenderProcessUnresponsive`, and `BrowserProcessExited` with bounded retry protection.
- Updated `desktop/installer/MusicFlow.iss` to package directly from `release/windows/portable/` and compiled a real **per-user Windows Installer** using Inno Setup 6.7.3.

### 5. Android Standalone Security & Real JVM Unit Tests (`mobile/android-apk-lite/`)
- Added shared pure-JVM [`SecurityPolicy.kt`](file:///c:/Users/ramch/Downloads/prooo/musiccc/mobile/android-apk-lite/app/src/main/java/com/musicflow/player/SecurityPolicy.kt) enforcing strict loopback host validation, exact scheme/host/port origin matching, safe artwork URL validation (blocking `file://`, `javascript:`, arbitrary hosts), and power-of-2 bitmap `inSampleSize` downsampling (max 512×512).
- Updated `LocalServer.kt` and `PlaybackService.kt` to use `SecurityPolicy`; capped artwork downloads at 2 MB, guarded `executor.execute` during teardown, and deduplicated `buildPlaybackState()`.
- Added JUnit 4 dependency and [`SecurityPolicyTest.kt`](file:///c:/Users/ramch/Downloads/prooo/musiccc/mobile/android-apk-lite/app/src/test/java/com/musicflow/player/SecurityPolicyTest.kt) (4/4 passing in `testDebugUnitTest`).
- Gradle `syncWebAssets` automatically synced updated `public/{index.html,js/app.js,sw.js}` into APK assets.

### 6. Retained Verified Fixes from Working Tree
- `desktop/ServerManager.cs`: `NODE_ENV=production` and bundled `FFMPEG_PATH` injection.
- `lib/routes/ai.js`: HTTP error status clamping (`400..599`).
- `lib/routes/media.js`: request-scoped abort signals and Windows `EBUSY`/`EPERM` temp-file cleanup retries.
- `lib/routes/search.js`: cache hit guard for larger `limit` queries.
- `lib/services/ytdlp.js`: case-insensitive Windows path check and safe `.old` rollback swap during `updateYtDlp()`.
- `mobile/android-apk-lite/app/src/main/java/com/musicflow/player/MainActivity.kt`: Scoped Storage `MediaStore` downloads on Android 10+ and leak/partial-file fixes.

---

## Verification Results

| Check | Result |
|---|---|
| `node --check` (16 JS files) | **16/16 passed** |
| `npm test` (14 Node suites, incl. `audio-dsp.test.js` & `userdata-recovery.test.js`) | **14/14 passed** |
| `npm run build:web` | **Passed** (`app.351ca98fcf.js`, `style.dc337da2ed.css`) |
| `python -m py_compile CircleToSearch/*.py` | **Passed** |
| Live HTTP API, Security, PIN, Ad-Free & Corrupt-DB Smoke Tests | **15/15 passed** |
| Server Cold Boot & Idle RSS | **599 ms**, **69.2 MB RSS** |
| Android Standalone `testDebugUnitTest` (`SecurityPolicyTest`) | **4/4 passed** (`0` skipped, `0` failed) |
| Android Standalone `lintDebug` | **Passed** (`0` errors) |
| Android Standalone `assembleDebug` & `assembleRelease` | **BUILD SUCCESSFUL** |
| Windows Desktop `dotnet publish` (self-contained `win-x64`) | **0 errors, 0 warnings** |
| Windows Inno Setup Installer (`ISCC.exe`) | **Successful compile** (72.1 s) |
| Windows Portable ZIP Integrity | **879 entries, all required files present** |
| Windows Portable Runtime Smoke Test (`portable/node.exe` + `server.js`) | **200 OK** (`ytDlpReady: true`) |

---

## Verified Release Deliverables

| Deliverable | Path | Size |
|---|---|---|
| Windows Installer (per-user, no admin) | `release/windows/MusicFlow-Setup-4.0.0.exe` | `139,157,663` B (~132.7 MB) |
| Windows Desktop Executable (self-contained .NET 8) | `release/windows/MusicFlow.exe` | `162,831,823` B (~155.3 MB) |
| Windows Portable Bundle ZIP | `release/windows/MusicFlow-v4.0.0-Windows-x64-Portable.zip` | `154,972,528` B (~147.8 MB) |
| Android Standalone Debug APK | `release/android/MusicFlow-Standalone-v4.0.0-debug.apk` | `4,943,131` B (~4.7 MB) |
| Android Standalone Release APK (unsigned, R8-shrunk) | `release/android/MusicFlow-Standalone-v4.0.0-release-unsigned.apk` | `1,431,645` B (~1.37 MB) |
| Android PC Client Debug APK (unchanged) | `release/android/MusicFlow-PCClient-v3.0-debug.apk` | `3,559,437` B (~3.4 MB) |
| Android PC Client Release APK (debug-signed, unchanged) | `release/android/MusicFlow-PCClient-v3.0-release-debugsigned.apk` | `2,812,664` B (~2.7 MB) |
