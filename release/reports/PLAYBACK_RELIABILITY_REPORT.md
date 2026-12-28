# MusicFlow Zero-Interruption Engineering — Reliability, Streaming & Performance Report

**Date:** 2026-12-23  
**Base Commit:** `f52fcb9` (`ui`)  
**Release:** MusicFlow `v4.0.0-OLEDPro` (`versionCode: 400`, SW cache `musicflow-v4.2.2-final`)

---

## 1. Root Causes Identified & Eliminated

### Playback Engine & State Machine (`public/js/app.js`)
- **Missing state machine / false `PLAYING` state**: Replaced fragmented retry/stall flags with `window.PlaybackController` implementing all 9 states (`IDLE`, `INITIALIZING`, `LOADING`, `BUFFERING`, `PLAYING`, `PAUSED`, `RECOVERING`, `COMPLETED`, `FAILED`). `setPlayState(true)` now fires only on real `playing` / `YT.PlayerState.PLAYING` events.
- **Rapid track switching races**: Added monotonically increasing `sessionToken` checked across every async resolution, retry timer, probe, and fallback callback. Duplicate `playSong()` requests on the active track within 350 ms are suppressed.
- **Silent playback stalls & stuck loading**: Added a 2-second position-advance health monitor (`LOAD_TIMEOUT_MS = 16000`, `BUFFER_TIMEOUT_MS = 12000`, `STALL_MS = 8000`) plus bounded exponential backoff with jitter (`1s → 2.5s → 5s`, max 3 retries) and a 50-entry error ring buffer (`PlaybackController.getDiagnostics()`).
- **Split competing retries**: Consolidated `StreamWatchdog` and `onAudioError` under `PlaybackController` so retries never double-stack, and added a lightweight `Range: bytes=0-63` error classification probe to fail fast on non-retryable `404`/`403`/`422` errors.
- **Lost queue & position on reload**: Added `ResumeManager.saveQueueState()` / `restoreQueueState()` persisting queue (up to 150 items), index, `playOrderHistory`, `shuffleBag`, and resume position across reloads and Android process recreation.
- **Network / sleep / server recovery**: Wired `online`/`offline` events, Android `ConnectivityManager.NetworkCallback`, Windows `SystemEvents.PowerModeChanged` + `NetworkChange`, and Node server watchdog recovery into `PlaybackController` without burning retry budgets while offline.

### Downloads & Offline Library (`public/js/app.js`, `DownloadEngine.kt`, `lib/routes/media.js`)
- **Critical offline-wipe bug fixed**: `LocalFileManager.pruneOrphans()` previously deleted every IndexedDB key not in `localSongs` — wiping all `dl_*` offline downloads on every restart. It now preserves all `dl_*` keys.
- **No fake completion**: `DownloadedSongsManager.addTrack()` now returns `false` on storage failure instead of marking failed writes as offline. Android bridge no longer jumps to `100%` immediately when enqueuing a download; real progress/status flows through `window.onNativeDownloadUpdate(payload)`.
- **Integrity verification & atomic writes**: Both Node (`verifyMediaFile`), frontend (`downloadSong`), and Android (`DownloadEngine`) reject empty files, mismatched `Content-Length`, invalid `Content-Type`, and HTML/JSON/XML error pages. Android writes to `.part` → verifies → atomically commits via `MediaStore` `IS_PENDING` (API 29+) or temp-rename (API 24–28), with `StatFs` 25 MB free-space check, `Range` pause/resume, cancel, duplicate detection, and persistent download history.
- **Accurate container extension/MIME**: Android `DownloadEngine` and `LocalServer.handleDownload()` no longer mislabel M4A/WebM bytes as `.mp3` (`audio/mpeg`).
- **Download cancellation**: Clicking close on `#downloadBar` now aborts active fetch/Android downloads.

### Android Standalone (`mobile/android-apk-lite/`)
- **Critical background-control bug fixed**: `MainActivity.onPause()` previously unregistered `webViewCommandReceiver`, silently breaking notification controls, lock-screen controls, headset unplug, and incoming-call audio focus whenever the app left the foreground. Moved registration lifecycle to `onCreate()` / `onDestroy()`.
- **Dead back-navigation wired**: `setupBackNavigation()` existed but was never called from `onCreate()`. Now called.
- **Unconditional battery drain removed**: Removed permanent `FLAG_KEEP_SCREEN_ON`.
- **Single-threaded executor bottleneck fixed**: Split `serverExecutor`, `artworkExecutor`, `updateExecutor`, and `DownloadEngine`'s dedicated 2-thread pool so downloads never block startup, album art, or updates.
- **Startup & renderer hardening**: Replaced blind `Thread.sleep(250)` with `/api/health` readiness polling and bind retries; added API-24-safe `onRenderProcessGone()` WebView recovery.
- **Streaming engine (`StreamHealth.kt` + `LocalServer.kt`)**:
  - Tuned OkHttp pools (`5s/8s` API, `10s/30s` stream vs old `45s/600s`) with shared `ConnectionPool` and clean `stop()` / `onNetworkChanged()` cancellation + pool eviction.
  - Added `HostHealthRegistry` circuit breaker (exponential cooldown `30s..300s`, latency scoring) so dead Invidious/Piped hosts are skipped immediately after failure.
  - Removed dead default hosts (`invidious.lunar.icu` expired TLS, `invidious.slipfox.xyz` HTML 200). `refreshInvidiousInstances()` now requires `api == true` and prioritizes healthy API instances first.
  - Added URL `expire=` checking in cache and candidate selection, `PushbackInputStream` magic-byte sniffing blocking HTML/JSON/XML masquerading as audio, double `Content-Length` NanoHTTPD header fix, and `FilterInputStream` closing/tracking `activeStreams`.
  - Fixed `jsonError()` so `502`/`503`/`504`/`429`/`422`/`403` return accurate HTTP status codes with `retryable` boolean instead of collapsing into HTTP `500`.
  - Replaced fragile `ytInitialData` `;</script>` substring split with brace-matched `StreamHealth.extractJsonObject()`.
  - Synchronized `userData` SharedPreferences access with `userDataLock` and added `data_backup` corrupt-JSON recovery.
- **`PlaybackService.kt`**: Full state mapping (`STATE_PLAYING`, `STATE_CONNECTING`, `STATE_BUFFERING`, `STATE_PAUSED`, `STATE_ERROR`, `STATE_STOPPED`), artwork race guard, `STOP_FOREGROUND_DETACH` on pause, keep-alive foreground playback on `onTaskRemoved()` while playing, and audio-focus routing through `PlaybackController`.

### Node.js Backend (`lib/services/streamHealth.js`, `lib/routes/media.js`, `lib/services/cache.js`, `lib/routes/system.js`, `lib/services/ytdlp.js`, `lib/services/playlistJobs.js`, `server.js`)
- Added `streamHealth.js` (URL expiry, Content-Type validation, magic-byte sniffing, file verification, `yt-dlp` error classification, `HostHealthTracker`, `SingleFlight` deduplication, `streamMetrics`, disk-space check).
- Upgraded `fetchAndProxyAudio()` with `12s` first-byte timeout, URL expiry eviction, Content-Type + first-chunk sniffing, backpressure handling, `Cache-Control: no-store`, and exact `activeStreams` tracking.
- Upgraded `streamViaPipeFallback()` to sniff first bytes and emit accurate `Content-Type` (`audio/webm`, `audio/mp4`, `audio/mpeg`, `audio/ogg`, `audio/flac`) instead of hardcoding `audio/mp4`, with `18s` first-byte watchdog.
- Added `SingleFlight` deduplication on `/api/stream/:videoId` so concurrent play/preload requests share one `yt-dlp -g` call, and fast-fail non-retryable errors (`404`/`403`).
- Added `/api/stream-health` and enriched `/api/health` with memory RSS, active streams/downloads, free disk bytes, cache stats, and stream error counters.
- Added `SIGTERM`/`SIGINT` graceful shutdown and runtime file cleanup in `server.js`.
- Verified disk space (`25 MB` floor) and output integrity before serving `/api/download/:videoId` or packing playlist ZIP entries.
- Cleaned stale `yt-dlp.exe.new-*` temp binaries on startup even when binary is already present.

### Windows Desktop (`desktop/ServerManager.cs`, `desktop/MainForm.cs`)
- Added `ServerManager` background health watchdog (5s poll, double-check confirmation, bounded exponential-backoff restart up to 4 attempts) detecting exited or hung Node processes and notifying WebView2 via `PlaybackController.onServerRecovered()`.
- Hooked `SystemEvents.PowerModeChanged` (sleep/wake), `NetworkChange.NetworkAvailabilityChanged`, and `NetworkAddressChanged`.
- Routed global `VK_MEDIA_STOP` through `PlaybackController.stop()`.

---

## 2. Streaming Error Diagnosis (Live Network Probe, 2026-12-23)

| Source | Status | Latency | Content-Type | Notes |
|---|---|---|---|---|
| `yt-dlp.exe` (`2026.12.12`) | OK (`206`) | 10.2 s cold / 44 ms seek | `audio/mp4` | Valid `ftypdash` AAC stream (`3,449,447` B) |
| `yt.chocolatemoo53.com` | `200` / `206` | 2.0 s API / 6.5 s Android | `application/json` / `audio/mp4` | Only `api=true` healthy Invidious host from `api.invidious.io` |
| `invidious.lunar.icu` | `CERT_HAS_EXPIRED` | 1.5 s | — | Removed from default list |
| `invidious.slipfox.xyz` | `200` HTML challenge | 1.9 s | `text/html` (990 B) | Removed from default list; blocked by `StreamHealth` |
| `invidious.tiekoetter.com` | `403` | 1.7 s | `text/html` | Auto-cooled by `HostHealthRegistry` |
| `invidious.nerdvpn.de` | `403` | 2.2 s | `application/json` | Auto-cooled by `HostHealthRegistry` |
| `inv.nadeko.net` | `403` | 3.4 s | `text/plain` | Auto-cooled by `HostHealthRegistry` |
| `invidious.private.coffee` | `502` | 3.2 s | empty | Removed from default list |
| `inv.tux.pizza` | Timeout | >5 s | — | Removed from default list |
| `pipedapi.kavin.rocks` | `525` | 3.5 s | empty | SSL handshake failure |
| `api.piped.private.coffee` | `200` (`audioStreams: 0`) | 4.3 s | `application/json` | Valid JSON, zero audio streams; skipped by candidate validator |
| `musiccc-59kv.onrender.com` | Timeout | >5 s | — | Sleeping free-tier cloud fallback (kept last) |

---

## 3. Automated & Live Verification Results

| Check | Result |
|---|---|
| `node --check` (10 modified/new JS files) | **10/10 passed** |
| `npm test` (15 Node suites incl. `playback-reliability.test.js` 57 checks) | **15/15 passed** |
| `npm run build:web` | **Passed** (`app.0086535bc9.js`, `style.dc337da2ed.css`) |
| Android `testDebugUnitTest` (`SecurityPolicyTest` 4/4, `StreamHealthTest` 5/5) | **9/9 passed** (`0` failed, `0` skipped) |
| Android `lintDebug` | **Passed** (`0` errors; caught & fixed API-24 `didCrash()` guard) |
| Android `assembleDebug` & `assembleRelease` (R8) | **BUILD SUCCESSFUL** |
| Node Live Streaming E2E (`dQw4w9WgXcQ`) | **206 `audio/mp4` (`ftypdash`)**, `44 ms` cached mid-seek, SingleFlight concurrent `206` OK |
| Node Live Unavailable Video (`zzzzzzzzzzz`) | **404 `application/json`** (`code: UNAVAILABLE`, `retryable: false`, `6.5 s`) |
| Node Live MP3 Download (`jNQXAC9IVRw`) | **200 `audio/mpeg`**, `306,089` B exact match, `ID3v2.4`, `0` temp leftovers after `600 ms` |
| Android Emulator (`emulator-5554`, DNS `8.8.8.8,1.1.1.1`) Install & Launch | **Success**, `LocalServer ready=true`, `PlaybackService` connected, `0` crashes (`AndroidRuntime:E`/`LocalServer:E`/`DownloadEngine:E`/`PlaybackService:E`) |
| Android Emulator Cold / Warm Launch (`MusicFlow-Final.apk`) | `4.95 s` post-install launch (`WaitTime: 4946`), `16.1 s` cold under emulator CPU load, `2.84 s` hot bring-to-front |
| Android Emulator Live Search (`/api/search?q=lofi`) | **200 OK** (`7,167` B JSON results) |
| Android Emulator Prefetch & Cache Hit (`/api/prefetch/dQw4w9WgXcQ`) | **200 `warming` (`158 ms`)** → `audioCacheEntries: 1`, `yt.chocolatemoo53.com` `lastLatencyMs: 1630 ms` (single healthy host fast-return) |
| Android Emulator Live Audio Stream (`/api/stream/dQw4w9WgXcQ`, Range `0-1023`) | **206 `audio/mp4` (`1,989 ms`)**, `1,024` B, `ftypdash`, `0` leaked streams |
| Android Emulator Mid-Stream Seek (Range `100000-101023`) | **206 `audio/mp4` (`1,729 ms`)**, `1,024` B |
| Android Emulator Download Probe (`/api/download/jNQXAC9IVRw?format=audio`, Range `0-4095`) | **206 `audio/mp4` (`3,822 ms`)**, `309,197` B total, `ftypdash` header verified |
| Android Emulator Playlist Batch Export (`/api/playlist-download`) | **501 Not Implemented** (honest fallback notice; single-track offline download supported on Android) |
| Android Emulator Density & Size Change (`720x1600`, `320 dpi`) | **`PID_BEFORE=7308 PID_AFTER=7308`** — zero restart, `stream-health` `200 OK` (`172 ms`), host stats & cache preserved |
| Android Emulator Invalid Stream ID (`/api/stream/bad` / `zzzzzzzzzzz`) | `/api/stream/bad`: **400 Bad Request**; `/api/stream/zzzzzzzzzzz` hit 25 s client probe timeout while exhausting remaining fallback hosts (no fake audio returned) |
| Android Visual QA Screenshots (`1080x2400`) | Home, Library, and Search visually verified: zero top header gap, centered header buttons, single-line `PLAY PERSONALIZED MIX` CTA, crisp `#playDownloadedBtn` border matching `#playLikedBtn`, unclipped Library & Search placeholders, Search mic button fully inside bar, vertical Lyrics Finder banner |
| Android Emulator Backgrounding (`KEYCODE_HOME`) | **200 OK** `/api/health` alive |
| Windows `dotnet publish` (`win-x64` self-contained) | **0 errors, 0 warnings** |
| Windows Portable Runtime Smoke Test (`node.exe server.js`) | **200 OK**, `ytDlpReady: true`, **`56.1 MB` RSS** |
| Windows `MusicFlow.exe` Live Launch & JobObject Teardown | **Alive (`86.2 MB` WS)**, `node.exe` **`61.4 MB` RSS**, **`0` orphan children** after stop |
| Windows Inno Setup Installer (`MusicFlow-Setup-4.0.0.exe`) | **Successful compile** (`139,176,669` B) |
| Windows Portable ZIP (`MusicFlow-v4.0.0-Windows-x64-Portable.zip`) | **889 entries**, all required files verified |

---

## 4. Performance Measurements

| Metric | Measurement |
|---|---|
| Node Server HTTP Cold Bind | `20 ms` |
| Node Server Idle RSS (portable) | `56.1 MB` |
| Node Server Active Desktop Child RSS | `61.4 MB` |
| Windows `MusicFlow.exe` Working Set (6s after launch) | `86.2 MB` |
| Node Cached Mid-File Range Seek | `44 ms` |
| Android App PSS (`MusicFlow-Final.apk`, emulator, WebView + LocalServer + Service) | `84.7 MB` (`TOTAL PSS: 84,657 KB`, `Java Heap: 4.8 MB`, `Native Heap: 23.1 MB`, `1` Activity, `1` WebView) |
| Android Final Signed Universal APK (`MusicFlow-Final.apk`) | `1,510,248` B (~1.44 MB, `NATIVE_SO_COUNT=0`, R8 + resource shrink) |

---

## 5. Final Release Deliverables & Installation

| Deliverable | Path | Size |
|---|---|---|
| Android Final Universal APK (**ONLY RELEASE APK, SIGNED, R8**) | `release/android/MusicFlow-Final.apk` | `1,510,248` B |
| Windows Installer (per-user, no admin) | `release/windows/MusicFlow-Setup-4.0.0.exe` | `139,176,669` B |
| Windows Desktop Executable (.NET 8) | `release/windows/MusicFlow.exe` | `162,840,015` B |
| Windows Portable Bundle ZIP | `release/windows/MusicFlow-v4.0.0-Windows-x64-Portable.zip` | `154,988,444` B |

- **Android Install**: Install **`release/android/MusicFlow-Final.apk`** (the sole file in `release/android/`; zipaligned, v2+v3 signed with original release keystore `SHA-256: 3e213c95bbf828515a0c76cf97cedecbd6e8fc161474460d06c1e9efbc1bf3b7`, file SHA-256 `6831A26333449151EE6C8671F3563093BE3C3B241AC8447EE41EDD34CE52E902`, universal pure Kotlin/JVM + WebView with `0` native `.so` splits, R8-minified, `1,510,248` B). Verified live on `emulator-5554` with `0` crashes. Also synced to `MusicFlow.apk`, `public/MusicFlow.apk`, and `mobile/android-apk-lite/MusicFlow.apk`.
- **Windows Install**: Run `release/windows/MusicFlow-Setup-4.0.0.exe` (recommended, per-user, no admin required), or extract `release/windows/MusicFlow-v4.0.0-Windows-x64-Portable.zip` and run `MusicFlow.exe`.

---

## 6. Known Limitations & Remaining Test Gaps

1. **Release APK Signing & Single-APK Policy (Resolved)**: All old debug, intermediate, unsigned, and `.idsig` artifacts were removed from `release/android/`. Only `release/android/MusicFlow-Final.apk` remains, zipaligned and v2+v3 signed using `mobile/android-apk-lite/keystore.properties` + `release-key.jks` (matching the original release certificate `3e213c95...`).
2. **Third-Party Provider Dependency**: Standalone Android streaming relies on external Invidious/Piped instances and public fallback services; live probes on 2026-12-23 showed only `yt.chocolatemoo53.com` healthy among Invidious API hosts. If that instance goes down or rate-limits, playback falls back to Piped, Render Cloud, or the client-side YouTube IFrame Player. Invalid video IDs (`zzzzzzzzzzz`) still take >20 s if fallback hosts time out sequentially.
3. **Edge Cases Not Executed Automatically in This Environment**: Physical Bluetooth/headphone disconnect, incoming phone calls, real device reboot, low-memory OOM kill, multi-hour soak playback, OS-level APK upgrade over an older signed build, end-to-end physical audio speaker output verification (emulator launched `-no-audio`), full offline file write + replay on real device storage, and Linux Bash E2E scripts (`test/run-all.sh`). Note that code paths for `ACTION_AUDIO_BECOMING_NOISY`, `AudioFocusRequest`, `onRenderProcessGone`, `START_STICKY`, and `ConnectivityManager.NetworkCallback` were implemented and statically/unit/build-verified.
4. **Windows `MusicFlow.exe` Packaging**: Requires its sibling portable files (`node.exe`, `server.js`, `lib/`, `public/`, `node_modules/`, `yt-dlp.exe`, `ffmpeg.exe`). Use `MusicFlow-Setup-4.0.0.exe` or extract the portable ZIP.
5. **Android Compiler Warnings**: Non-fatal deprecation warnings remain (`NanoHTTPD.parms`, `statusBarColor`/`navigationBarColor`, `databaseEnabled`, `FLAG_HANDLES_MEDIA_BUTTONS`).
