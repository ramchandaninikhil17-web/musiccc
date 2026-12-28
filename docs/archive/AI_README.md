# AI_README.md — MusicFlow Universal Project Overview

This bundle packages the complete source code, configuration, tests, and documentation of **MusicFlow** (repository `musiccc`), ready for AI auditing, debugging, UI/UX review, and development assistance.

> **Important:** All original project files live under [`project/`](project/) with their original relative paths preserved.

---

## 1. What the Project Does & Problem It Solves

**MusicFlow** is a multi-platform, ad-free music streaming and download suite (Web PWA, Node.js backend, Windows native desktop wrapper, and two Android apps). It solves:
- **Ad-free, zero-latency music streaming** without requiring user accounts or paid subscriptions.
- **Instant track transitions** via predictive queue preloading (`QueuePreloader`) and dual-buffer playback (`DualBufferEngine`).
- **Background screen-off playback** on mobile using Android `MediaSessionCompat` foreground services with `WakeLock` and `WifiLock`.
- **Rich audio & productivity features** in a single lightweight package: 10-band Web Audio DSP equalizer, synced LRC lyrics, Pomodoro Focus Flow with procedural ambient noise, local audio drag-and-drop playback, voice commands ("Hey Ruby"), and optional Gemini-powered AI music discovery.
- **Offline archiving** via single-track MP3/MP4 downloads and async playlist-to-ZIP batch downloads (`lib/zip.js`).

> **Note on `CircleToSearch/`:** The repository also tracks a standalone Python Windows utility in `project/CircleToSearch/` (a global-hotkey screen capture, OCR, and Google Lens / clipboard overlay tool). It is independent of MusicFlow's music player runtime, though tracked in the same Git repository.

---

## 2. Major Features (Verified in Source)

### Web Frontend (`project/public/`)
- **8 SPA Views** (`public/index.html`, `public/js/app.js`): Home, Search, Library, Mood Flow, Profile/Stats, Charts, Trending, and AI Discover.
- **Audio Engine & DSP:** Dual-buffer preloading, configurable crossfade, 10-band Web Audio graphic equalizer with presets and spatial/bass controls (`EqualizerManager`), playback speed control (`SpeedController`), output device selection (`AudioOutputManager`), and local file playback (`.mp3`, `.flac`, `.wav`, `.m4a` via `LocalFileManager` + `LocalAudioStore`).
- **Lyrics & Discovery:** Time-synced LRC & plain lyrics (`SyncedLyricsManager`), smart search ranking & autocomplete (`SuggestionEngine`, `QueryCleaner`), song/artist radio, mood mixing, charts, and trending.
- **UI & Multitasking:** OLED/accent theme studio (`ThemeStudioManager`), draggable edge-snapping Apple-style Floating Orb & Dynamic Island header (`DynamicIslandHeaderManager`), Canvas-rendered Picture-in-Picture mini-player (`PiP`), Pomodoro timer + procedural ambient sound mixer (Rain, Café, Ocean, White Noise), Sleep Timer with 30s fade-out, Voice Assistant ("Hey Ruby", `VoiceAssistant`), and keyboard shortcuts.
- **Optional Gemini AI:** Client-supplied Gemini API key (`localStorage` key `mf_geminiApiKey`, sent via `X-Gemini-Key` header) powering AI Trending Discovery, Smart Radio, Song Info, and Playlist Generation (`GeminiAI`).
- **PWA Support:** `manifest.json` + `sw.js` (stale-while-revalidate for search/recommendations; cache-first for app shell; bypasses `/api/stream`, `/api/download`, `/api/playlist-download`, and `Range` requests).

### Backend (`project/server.js`)
- **YouTube Extraction & Streaming:** Uses `yt-dlp` (auto-downloaded if missing via `ensureYtDlp()` / `prepare-binaries.js`) and `ffmpeg` (`ffmpeg-static` or system `ffmpeg` / `FFMPEG_PATH`) to resolve, stream (with HTTP `Range` support and fallback tiers), inspect formats, and transcode/mux tracks.
- **Playlist ZIP Downloads:** Async job manager (`POST /api/playlist-download`, status polling, cancellation, and streaming `application/zip` output) built with dependency-free stored-mode ZIP writer `lib/zip.js`.
- **Smart Scoring & Caching:** In-memory LRU cache (30-min TTL, 500-entry cap) for search/suggestions/recommendations, plus smart ranking favoring official uploads/topic channels and filtering karaoke/slowed/reaction uploads.
- **Gemini AI Proxy:** Proxies requests to Google's `generativelanguage.googleapis.com` (`gemini-2.0-flash`) using the client's `X-Gemini-Key` header so no API key is ever hardcoded in server or APK code.

### Desktop Wrappers (`project/desktop/` & `project/MusicFlowLauncher.cs`)
- **`desktop/` (Primary .NET 8 WebView2 App):** WinForms + `Microsoft.Web.WebView2` (`MainForm.cs`, `ServerManager.cs`, `JobObject.cs`, `Program.cs`). Enforces single instance via mutex, discovers or spawns `node server.js` (probing `data/runtime.json` and ports `3000`–`3010`), attaches child processes to a Windows `JobObject` (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), and renders an OLED splash + tray icon.
- **`MusicFlowLauncher.cs` (Fallback C# Launcher):** Framework `.NET` (`csc.exe`) launcher that discovers/starts `server.js` and opens Edge/Chrome in `--app=` mode.

### Mobile Apps (`project/mobile/`)
- **`mobile/android/` (`com.musicflow.mobile`):** WebView client connecting to a PC/cloud MusicFlow server over Wi-Fi, USB `adb reverse` (`127.0.0.1:3000`), or emulator (`10.0.2.2:3000`), paired with `PlaybackService.kt` for lock-screen `MediaSessionCompat` controls.
- **`mobile/android-apk-lite/` (`com.musicflow.player`):** Standalone Android APK embedding a copy of `public/` in `app/src/main/assets/public/` and running an on-device HTTP server (`LocalServer.kt` using `NanoHTTPD` + `OkHttp` + `Gson`) with YouTube/Invidious scraping, LRCLIB lyrics, `SharedPreferences` persistence, native Android `SpeechRecognizer`/`TextToSpeech`, `MediaCodec`/`MediaMuxer`, and `PlaybackService.kt` (`MediaSessionCompat`, `WakeLock`, `WifiLock`).

---

## 3. Technologies Detected

| Layer | Technologies |
| :--- | :--- |
| **Backend** | Node.js (>=18), Express `^4.21.0`, `cors ^2.8.5`, `ffmpeg-static ^5.3.0`, `yt-dlp` CLI, native `http`/`https`/`zlib`/`child_process` |
| **Frontend** | Vanilla HTML5, CSS3 (OLED/Glassmorphic CSS custom properties), ES6+ JavaScript, Web Audio API, IndexedDB, Service Worker (PWA), Canvas PiP, MediaSession API |
| **Desktop (Windows)** | C# / .NET 8 (`net8.0-windows`) WinForms + `Microsoft.Web.WebView2` (`1.0.2903.40`), Win32 Job Objects, plus .NET Framework `csc.exe` launcher & PowerShell/Batch scripts |
| **Mobile (Android)** | Kotlin (JVM 17, compileSdk 34, minSdk 24), AndroidX, WebKit, NanoHTTPD `2.3.1`, OkHttp `4.12.0`, Gson `2.11.0`, AndroidX Media (`1.7.0`) & Media3 (`1.3.1`), Palette (`1.0.0`), Gradle (Groovy & Kotlin DSL) |
| **Companion Utility (`CircleToSearch`)** | Python 3, `mss`, `Pillow`, `keyboard`, `pystray`, `pywin32`, `pyperclip` |
| **Deployment / CI** | Docker (`node:20-slim` + Python 3 + `ffmpeg`), Render (`render.yaml`), Railway (`railway.json`), Procfile, GitHub Actions (`.github/workflows/deploy.yml` for GitHub Pages landing page) |
| **Testing** | Node.js built-in `assert`, Bash (`run-all.sh`, `api-download.test.sh`, `video-download.test.sh`), stubbed `yt-dlp` fixtures |

---

## 4. How the Application Starts & Connects

1. **Web / Node Server:** `npm start` (or `start.bat` / `start.sh` / `MusicFlow.exe`) runs `node server.js`.
2. `server.js` binds to `HOST` (`0.0.0.0`) on `PORT` (`3000`, incrementing up to `3010` if busy), writes `data/runtime.json`, serves `public/` as static assets, and asynchronously resolves/downloads `yt-dlp` (`whenYtDlpReady()`).
3. The browser loads `public/index.html` + `public/js/app.js`, registers `sw.js`, restores `localStorage` (`mf_*`), hydrates from `GET /api/user-data`, and syncs updates back via debounced `POST /api/user-data`.
4. **Root `index.html`:** Served by GitHub Pages (`musicwalahnar.com`, configured via `CNAME` and `.github/workflows/deploy.yml`) as a static download/marketing landing page—separate from `public/index.html` (the live app SPA).

---

## 5. How to Run Locally & Run Tests

### Prerequisites
- **Node.js 18+** (required by `package.json` `engines`)
- **Internet access on first run** (to download `yt-dlp` via `prepare-binaries.js` / `server.js` if not on `PATH`)
- Optional: **.NET 8 SDK** (to rebuild `desktop/MusicFlow.csproj`), **JDK 17/21 + Android SDK** (to build `mobile/android*`), **Git Bash / WSL / Linux** (to run shell-based tests)

### Local Run Commands
```bash
cd project
npm install        # Installs Express, cors, ffmpeg-static and runs prepare-binaries.js
npm start          # Starts Node server on http://localhost:3000 (alias: npm run dev)
```
Helper diagnostics:
```bash
node diagnose-video.js [youtube-url-or-id]
```

### Running Tests
The suite uses Node's built-in `assert` module and Bash scripts (no external test runner):
```bash
# Run all suites (Unix / Git Bash / WSL)
bash test/run-all.sh

# Or run individual Node unit/logic tests on any OS
node test/zip.test.js
node test/dom-ids.test.js
node test/ui-features.test.js
node test/playlist-remove.test.js
node test/queue-reorder.test.js
node test/crossfade.test.js
node test/search-suggest.test.js
node test/browse-discovery.test.js
node test/voice.test.js
node test/output-device.test.js
```
> `test/run-all.sh` copies `server.js`, `lib/`, and `public/` into `/tmp/mf-client` and stubs `yt-dlp` with `test/fixtures/fake-yt-dlp.sh` so real user data and running servers are untouched.

---

## 6. Environment Variables

See `project/.env.example` for all supported variables (note: `server.js` reads `process.env` directly and does not load `.env` via `dotenv`):

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` | `3000` | HTTP server port (auto-increments up to `PORT+10` on `EADDRINUSE`) |
| `HOST` | `0.0.0.0` | Network interface to bind |
| `NODE_ENV` | `development` | Set to `test` to skip background `yt-dlp` auto-update |
| `FFMPEG_PATH` / `MUSICFLOW_FFMPEG` | *(auto)* | Explicit override path to `ffmpeg` binary |
| `MUSICFLOW_NO_AUTOUPDATE` | *(unset)* | Set to `1` to disable `yt-dlp` background self-updates |
| `RENDER` / `RENDER_EXTERNAL_URL` / `RAILWAY_ENVIRONMENT` / `RAILWAY_STATIC_URL` / `VERCEL` / `FLY_APP_NAME` | *(host-injected)* | Cloud platform detection for `/api/network-info` |

---

## 7. Known Limitations & Verified Observations

1. **No Database / No Multi-User Auth:** User state is stored globally in a single `data/userData.json` file on the server (and `localStorage` in the browser / `SharedPreferences` on Android). There is no user authentication or per-user isolation.
2. **Vercel Serverless Incompatibility:** `vercel.json` exists in the repo, but `DEPLOY_GUIDE.md` explicitly documents that Vercel/Netlify static serverless hosts fail because streaming requires persistent `yt-dlp`, Python 3, and `ffmpeg` (Docker on Render/Railway is the supported cloud path).
3. **`mobile/android-apk-lite/README.md` vs. Actual Implementation:** `mobile/android-apk-lite/README.md` describes an architecture using Jetpack Compose Material 3, Room Database, DataStore, and WorkManager, whereas the actual Kotlin code in `mobile/android-apk-lite/app/src/main/java/com/musicflow/player/` implements `NanoHTTPD` (`LocalServer.kt`), `WebView` (`MainActivity.kt`), and `MediaSessionCompat` (`PlaybackService.kt`) with `SharedPreferences` (while `build.gradle.kts` includes Media3 dependencies). Always trust the `.kt` source files over the README.
4. **Sanitized Release Keystore Credentials:** The original `mobile/android-apk-lite/keystore.properties`, `app/build.gradle.kts`, and `README.md` contained literal keystore passwords, and `release-key.jks` was excluded from this bundle. Passwords have been replaced with `<REDACTED_KEYSTORE_PASSWORD>` / `<REDACTED_KEY_PASSWORD>` placeholders.
5. **Dual Frontend Copy:** `mobile/android-apk-lite/app/src/main/assets/public/` contains a bundled copy of `public/` (synced by `mobile/android-apk-lite/build.bat`). Both are kept so the Android project builds standalone, while `public/` is the primary web source.
6. **Hardcoded Local Paths in Build Scripts:** `mobile/android-apk-lite/build.bat` and `mobile/android/build.bat` contain Windows-specific JDK/`ANDROID_HOME` fallback paths that may need adjustment on other machines.
