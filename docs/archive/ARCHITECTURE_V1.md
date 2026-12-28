# ARCHITECTURE.md — MusicFlow System Architecture & Data Flow

MusicFlow uses a **shared-SPA, dual-backend** architecture: the exact same vanilla HTML/CSS/JS single-page application (`public/`) runs either against the **Node.js/Express backend** (`server.js` for web, cloud, Windows desktop, and thin Android client) or against an **embedded Kotlin HTTP server** (`LocalServer.kt` inside the standalone Android APK).

---

## 1. High-Level System Architecture

```mermaid
flowchart TD
    subgraph Clients["Client Surfaces"]
        Web["Browser / PWA<br/>(public/index.html + app.js)"]
        Desktop["Windows Desktop App<br/>(desktop/ WebView2 + JobObject)"]
        AndroidThin["Android Thin Client<br/>(mobile/android/ MainActivity.kt)"]
        AndroidLite["Android Standalone APK<br/>(mobile/android-apk-lite/ MainActivity.kt)"]
    end

    subgraph NodeBackend["Node.js Backend (server.js)"]
        Express["Express API + Static Server<br/>(Ports 3000-3010)"]
        Zip["lib/zip.js<br/>(Stored-Mode ZIP Writer)"]
        YtDlp["yt-dlp Binary"]
        Ffmpeg["ffmpeg (ffmpeg-static / system)"]
        JsonStore["data/userData.json<br/>data/archives/ + data/runtime.json"]
    end

    subgraph AndroidBackend["On-Device Android Backend (LocalServer.kt)"]
        Nano["NanoHTTPD (:8765)"]
        OkHttp["OkHttp Client"]
        Prefs["Android SharedPreferences"]
        MediaSvc["PlaybackService.kt<br/>(MediaSessionCompat + WakeLock)"]
    end

    subgraph External["External Services"]
        YouTube["YouTube / Invidious"]
        LRCLIB["LRCLIB Lyrics API"]
        Gemini["Google Gemini API<br/>(gemini-2.0-flash)"]
    end

    Web --> Express
    Desktop -->|Spawns & monitors| Express
    Desktop -->|Loads localhost:PORT| Web
    AndroidThin -->|Wi-Fi / adb reverse| Express
    AndroidLite -->|Loads assets/public| Nano
    AndroidLite -->|JS Bridge| MediaSvc

    Express --> Zip
    Express --> YtDlp
    Express --> Ffmpeg
    Express --> JsonStore
    Express -->|X-Gemini-Key| Gemini
    YtDlp --> YouTube
    Express --> LRCLIB

    Nano --> OkHttp
    Nano --> Prefs
    OkHttp --> YouTube
    OkHttp --> LRCLIB
```

---

## 2. Frontend Architecture (`public/index.html`, `public/js/app.js`, `public/css/style.css`)

The frontend is an unbundled ES6+ IIFE inside `public/js/app.js` (~12,135 lines) wired directly to DOM IDs in `public/index.html` (validated by `test/dom-ids.test.js`).

### Views & Navigation
`public/index.html` renders all 8 SPA `<section class="page">` views and toggles their visibility via sidebar/mobile navigation (`#pageHome`, `#pageSearch`, `#pageLibrary`, `#pageMood`, `#pageProfile`, `#pageCharts`, `#pageTrending`, `#pageAiDiscover`).

### Core Client Subsystems in `public/js/app.js`
- **Persistence (`Storage` & `IndexedDBCache`):**
  - Reads/writes `localStorage` keys prefixed with `mf_` immediately for instant UI responsiveness.
  - Debounces (500ms) and serializes updates via promise chaining to `POST /api/user-data` (and `navigator.sendBeacon` on page unload). Device-only keys use `Storage.setLocal()` to avoid unnecessary server syncs.
  - `IndexedDBCache` stores offline/cached audio buffers and metadata locally in the browser.
- **Playback & Preloading (`DualBufferEngine`, `QueuePreloader`, `StreamWatchdog`, `YouTubeDirectPlayer`):**
  - Manages `<audio>` playback, gapless pre-buffering of upcoming queue tracks (`QueuePreloader`), crossfade transitions, stall recovery (`StreamWatchdog`), and MediaSession lock-screen metadata/controls.
- **Audio DSP (`EqualizerManager`, `AudioOutputManager`, `SpeedController`, `LocalFileManager`):**
  - Connects media elements through a Web Audio API `AudioContext` graph (10-band peaking `BiquadFilterNode`s, bass/spatial processing, master gain) and supports `setSinkId()` output device selection plus drag-and-drop local files.
- **Overlays & Productivity:**
  - `SyncedLyricsManager` (auto-scrolling LRC lyrics with tap-to-seek), `DynamicIslandHeaderManager` & draggable Floating Orb, Canvas-based Picture-in-Picture mini-player, Pomodoro Focus timer + procedural Web Audio ambient sound generator, `SleepTimerManager` (30s fade-out), `ThemeStudioManager`, `DailyDiaryManager`, and `VoiceAssistant` ("Hey Ruby" wake-word & command parser).
- **AI Discovery (`GeminiAI`, `AiDiscoverManager`, `AiSmartRadio`, `AiSongInfo`):**
  - Stores user-entered Gemini API key in `Storage` (`geminiApiKey`) and sends it in the `X-Gemini-Key` header to `/api/ai/*` backend proxy endpoints.

---

## 3. Node.js Backend Architecture (`server.js` & `lib/zip.js`)

`server.js` (3,610 lines) is a single-process Express 4 server with:

### Boot & Binary Management
1. Resolves `ffmpeg` (`FFMPEG_PATH` / `MUSICFLOW_FFMPEG` -> `ffmpeg-static` -> system `PATH`).
2. Binds `PORT` (default `3000`), stepping up to `PORT+10` on `EADDRINUSE`, and writes `data/runtime.json` so `desktop/ServerManager.cs` and `MusicFlowLauncher.cs` can locate the active port.
3. Runs `whenYtDlpReady()` (90s timeout guard) to locate root `yt-dlp(.exe)`, check `PATH`, or download the official release directly via `https`, then optionally checks for background updates (`maybeAutoUpdateYtDlp` unless `NODE_ENV=test` or `MUSICFLOW_NO_AUTOUPDATE=1`).

### API Endpoints (`server.js`)
- **Health & Meta:** `GET /health`, `GET /api/health`, `GET /api/network-info`, `GET /api/app-version`, `GET /api/check-update`, `GET /MusicFlow.apk`, `GET /api/download-apk`, `POST /api/update-ytdlp`.
- **Search & Discovery (500-entry / 30-min LRU cache):** `GET /api/search`, `GET /api/smart-search` (ranked scoring), `POST /api/batch-search` (up to 40 queries, concurrency 4), `GET /api/suggestions`, `GET /api/recommendations`, `GET /api/resolve-link`, `POST /api/mood-mix`, `POST /api/smart-playlist`, `GET /api/song-radio/:videoId`, `GET /api/artist-radio`, `GET /api/trending`, `GET /api/charts`.
- **Info, Diagnostics & Streaming:** `GET /api/info/:videoId`, `GET /api/formats/:videoId`, `GET /api/diagnose/:videoId`, `GET /api/diagnose-tier3/:videoId`, `GET /api/stream/:videoId` (Range-capable proxied stream with multi-tier extraction fallback).
- **Lyrics:** `GET /api/lyrics/:videoId`, `GET /api/lyrics-search`.
- **Downloads & Playlist ZIP:** `GET /api/download/:videoId` (slot-limited), `POST /api/playlist-download` (async job up to 50 tracks), `GET /api/playlist-download/:jobId` (progress polling), `POST /api/playlist-download/:jobId/cancel`, `GET /api/playlist-download/:jobId/file` (streams ZIP built by `lib/zip.js`).
- **User Data & Sessions:** `GET /api/user-data`, `POST /api/user-data` (serialized shallow merge + atomic temp-file rename to `data/userData.json`), `POST /api/archive-session` (writes `data/archives/session_*.json`).
- **Gemini AI Proxy:** `POST /api/ai/generate`, `GET /api/ai/trending-discovery`, `GET /api/ai/smart-radio`, `GET /api/ai/song-info`, `POST /api/ai/playlist-gen`.
- **Fallbacks:** Unknown `/api/*` routes return JSON `404`; non-HTML asset extensions return `404` plain text; other GET routes serve `public/index.html` for SPA routing.

---

## 4. Stream & Playlist Download Request Flows

```mermaid
sequenceDiagram
    participant UI as public/js/app.js
    participant API as server.js
    participant YTD as yt-dlp / ffmpeg
    participant ZIP as lib/zip.js

    Note over UI,API: Audio Streaming Flow
    UI->>API: GET /api/stream/:videoId?quality=high (Range header)
    API->>YTD: Extract direct audio URL (default client, no forced PO-token client)
    YTD-->>API: Audio stream URL / stdout pipe
    API-->>UI: 200 / 206 Binary Audio Stream

    Note over UI,ZIP: Playlist ZIP Download Flow
    UI->>API: POST /api/playlist-download { name, tracks[] }
    API-->>UI: 200 { jobId, total, skipped }
    loop Every poll interval
        UI->>API: GET /api/playlist-download/:jobId
        API-->>UI: { status, completed, failed, current }
    end
    API->>YTD: Download & transcode tracks to temp_downloads/ (concurrency 2)
    API->>ZIP: writeStoredZip(entries, outPath)
    UI->>API: GET /api/playlist-download/:jobId/file
    API-->>UI: application/zip attachment
```

---

## 5. Windows Desktop & Android Architectures

### Windows Desktop (`desktop/`)
- `Program.cs` acquires `Local\MusicFlowLiteDesktop` mutex (signaling `Local\MusicFlowLiteBringToFront` if already open).
- `MainForm.cs` displays an immediate OLED splash panel, calls `ServerManager.EnsureRunningAsync()` (which probes `data/runtime.json` and ports `3000`–`3010`, or runs `npm install` + `node server.js` inside a `JobObject`), and navigates WebView2 to `http://localhost:<port>/?autoplay=1`.

### Android Standalone (`mobile/android-apk-lite/`)
- `MainActivity.kt` starts `LocalServer` (NanoHTTPD on port `8765`) and binds `PlaybackService` (MediaSessionCompat + `PARTIAL_WAKE_LOCK` + `WIFI_MODE_FULL_HIGH_PERF`).
- `WebView` loads `http://127.0.0.1:8765/`, so `public/js/app.js` executes unmodified against `LocalServer.kt` routes (`/api/search`, `/api/stream/`, `/api/lyrics/`, `/api/user-data`, etc.) backed by YouTube scraping, Invidious instances, LRCLIB, and Android `SharedPreferences`.
- Native bridge methods allow WebView JS to drive Android `SpeechRecognizer`, TTS, MediaSession notifications, and native downloads.

### Android Thin Client (`mobile/android/`)
- Connects a WebView to a user-selected PC LAN IP, USB `adb reverse` (`127.0.0.1:3000`), or emulator host (`10.0.2.2:3000`) running `server.js`, with `PlaybackService.kt` providing lock-screen media controls.
