# MusicFlow — Complete Features, Downloads & Platform Guide

> **Version:** `4.0.0-OLEDPro` (`versionCode 400`)  
> **Source Code:** [github.com/ramchandaninikhil17-web/musiccc](https://github.com/ramchandaninikhil17-web/musiccc)  
> **License:** [MIT](LICENSE) (see third-party notices at bottom)

Every feature and status below is verified against the actual source code in this repository. Planned or incomplete features are clearly separated from working ones.

---

## Downloads — Standalone Windows EXE & Android APK

Official **`v4.0.0-OLEDPro`** release: **[GitHub Releases](https://github.com/ramchandaninikhil17-web/musiccc/releases/tag/v4.0.0-OLEDPro)**

| Platform | Direct Download | Size | Standalone? | What you need |
| :--- | :--- | :--- | :--- | :--- |
| **Windows Installer (Recommended)** | **[Download `MusicFlow-Setup-4.0.0.exe`](https://github.com/ramchandaninikhil17-web/musiccc/releases/download/v4.0.0-OLEDPro/MusicFlow-Setup-4.0.0.exe)** | 132.7 MB | **Yes — 1-file install** | Bundles `MusicFlow.exe`, `node.exe`, `ffmpeg.exe`, `yt-dlp.exe`, `server.js`, `lib/`, `public/`, and `node_modules/`. Install once and run — **no Node.js, Python, or extra downloads needed**. |
| **Windows Portable Bundle** | **[Download `MusicFlow-v4.0.0-Windows-x64-Portable.zip`](https://github.com/ramchandaninikhil17-web/musiccc/releases/download/v4.0.0-OLEDPro/MusicFlow-v4.0.0-Windows-x64-Portable.zip)** | 147.8 MB | **Yes — extract & run** | Same all-in-one bundle without an installer. Extract the ZIP and run `MusicFlow.exe` from inside that folder (do not copy `MusicFlow.exe` alone without its folder files). |
| **Android Standalone APK** | **[Download `MusicFlow-Final.apk`](https://github.com/ramchandaninikhil17-web/musiccc/releases/download/v4.0.0-OLEDPro/MusicFlow-Final.apk)** | 2.4 MB | **Yes — 1-APK install** | Includes the bundled UI plus an embedded on-device `127.0.0.1` server (`LocalServer.kt`). **No PC or external server needed.** |
| **Web / Self-Hosted** | Run from source or Docker | — | Server required | See [README.md](README.md) (`npm install && npm start` or `Dockerfile`). |

**Windows 1-step setup:** Click **[`MusicFlow-Setup-4.0.0.exe`](https://github.com/ramchandaninikhil17-web/musiccc/releases/download/v4.0.0-OLEDPro/MusicFlow-Setup-4.0.0.exe)**, run it (per-user install, no admin required), open MusicFlow, and play.

**Android 1-step setup:** Click **[`MusicFlow-Final.apk`](https://github.com/ramchandaninikhil17-web/musiccc/releases/download/v4.0.0-OLEDPro/MusicFlow-Final.apk)**, allow "Install from this source" when Android prompts, tap Install, and play on Wi-Fi or mobile data.

---

## Why MusicFlow Is Special

- **No account & no ads in the app:** Opens directly to music search and playback — no sign-up, no subscription wall, and no built-in ad SDKs.
- **Truly standalone mobile & desktop packages:** The Android APK runs its own embedded loopback server (`NanoHTTPD` on `127.0.0.1`), and the Windows Setup EXE / Portable ZIP bundles `node.exe`, `yt-dlp.exe`, and `ffmpeg.exe` together.
- **Local-first privacy:** Playlists, likes, history, and settings stay on your own device/server (`data/userData.json` on PC/server, `SharedPreferences` on Android).
- **Audio tools built in:** 10-band Web Audio equalizer with 8 presets, bass boost, left/right stereo balance, mono accessibility downmix, crossfade (0–10s), playback speed, and sleep timer.
- **Synced lyrics & downloads:** Time-synced LRC lyrics via LRCLIB, single-track audio/video downloads, and async playlist-to-ZIP batch downloads using a dependency-free ZIP writer (`lib/zip.js`).
- **Hardened security defaults:** Host-header DNS-rebinding protection (`421`), strict CORS allow-list, HTTPS-only SSRF blocking, TLS verification enabled by default, optional LAN PIN lock (`MUSICFLOW_PIN`), and automatic quarantine + backup recovery for corrupted user data.

---

## Status Legend

- **Working** — Implemented in source and covered by tests/builds (note environment caveats where shown).
- **Partial** — Implemented with verified limitations or external/device caveats.
- **Planned** — Not yet implemented; listed honestly for roadmap clarity.

---

## 1. Music Discovery

| Feature name | What it does | Supported platforms | Status |
| :--- | :--- | :--- | :--- |
| Full-text Search | Searches tracks via `GET /api/search` (yt-dlp on server; InnerTube/JioSaavn/fallback on Android) with smart ranking favoring official uploads | Web, Windows, Android | Working |
| Search Autocomplete | Live query suggestions via `GET /api/suggestions` with debouncing and remote Google Suggest fallback | Web, Windows, Android | Working |
| Direct YouTube Link Resolver | Paste a YouTube URL or 11-char ID (`/api/resolve-link`) to preview, play, or download | Web, Windows, Android | Working |
| Smart Search & Batch Search | Ranked best-match lookup (`/api/smart-search`) and parallel multi-query import up to 40 tracks (`/api/batch-search`) | Web, Windows | Working |
| Trending Music | Region-filtered trending songs via `/api/trending` (with search fallback on Android) | Web, Windows, Android | Working |
| Charts | Music chart views via `/api/charts` (with search fallback on Android) | Web, Windows, Android | Working |
| Home Recommendations | Personalized recommendation feed (`/api/recommendations`) cached locally | Web, Windows, Android | Working |
| Browse Tabs | Browse switcher for Mood, Genre, Activity, and Language categories | Web, Windows, Android | Working |
| Song & Artist Radio | Generates related tracks via `/api/song-radio/:videoId` and `/api/artist-radio` | Web, Windows, Android | Working |
| Mood Flow Mix | Assembles energy/mood-based mixes via `POST /api/mood-mix` and `POST /api/smart-playlist` | Web, Windows, Android | Working |
| Lyrics Search | Find songs by lyric snippets via `GET /api/lyrics-search` | Web, Windows, Android | Working |

---

## 2. Music Player

| Feature name | What it does | Supported platforms | Status |
| :--- | :--- | :--- | :--- |
| Play / Pause / Resume / Seek | Core audio playback with synchronized progress bar, scrubber, and duration display | Web, Windows, Android | Working |
| Next / Previous | Queue navigation with play-order history for accurate Previous behavior | Web, Windows, Android | Working |
| Shuffle | Non-repeating shuffle bag across the active queue | Web, Windows, Android | Working |
| Repeat Modes | Off, Repeat All, and Repeat One | Web, Windows, Android | Working |
| Up Next Queue | View, play next, add, remove, and drag-to-reorder tracks | Web, Windows, Android | Working |
| Auto-Queue | Automatically appends related tracks when the queue ends | Web, Windows, Android | Working |
| Dual-Buffer Preloading | Pre-resolves upcoming tracks in the background via `QueuePreloader` and `DualBufferEngine` | Web, Windows, Android | Working |
| Error Recovery & Fallback | Stream health checks, bounded retry, pipe/serverless fallback tiers (server), `YouTubeDirectPlayer` fallback, and Retry/Skip toast actions | Web, Windows, Android | Working |
| Fullscreen & Mini Player | Persistent bottom mini-player plus fullscreen player with artwork, lyrics, queue, and controls | Web, Windows, Android | Working |

---

## 3. Personal Library

| Feature name | What it does | Supported platforms | Status |
| :--- | :--- | :--- | :--- |
| Favorites / Liked Songs | Like and dislike tracks with instant persistence | Web, Windows, Android | Working |
| Custom Playlists | Create, edit, rename, add/remove tracks, batch import, and delete playlists | Web, Windows, Android | Working |
| Recently Played & History | Records listening history, play counts, and Daily Listening Diary stats | Web, Windows, Android | Working |
| Search History | Case-insensitive deduplicated history (capped at 20), per-item delete (`×`), and clear all — only finalized searches saved | Web, Windows, Android | Working |
| Library Filter | Instant filtering across playlists, liked tracks, and local songs | Web, Windows, Android | Working |
| Corrupt DB Auto-Recovery | Quarantines corrupt `userData.json` and restores the newest valid daily backup on both read **and** save | Web, Windows | Working |
| Multi-User Cloud Account Sync | Separate logins with per-user cloud-synced libraries across devices | — | Planned |

---

## 4. Audio Experience

| Feature name | What it does | Supported platforms | Status |
| :--- | :--- | :--- | :--- |
| Audio Quality Selection | High/low streaming quality toggle (and JioSaavn 320 kbps AAC path on Android standalone) | Web, Windows, Android | Working |
| Background Playback | Foreground `PlaybackService.kt` with `MediaSessionCompat`, notification controls, `WakeLock`, `WifiLock`, and `ACTION_AUDIO_BECOMING_NOISY` headset-unplug handling | Android | Partial *(compiles & passes unit/lint checks; verify on your physical device)* |
| Crossfade | Configurable 0–10 second crossfade between tracks | Web, Windows, Android | Working |
| 10-Band Graphic Equalizer | Web Audio DSP equalizer with 8 presets: Flat, Bass Boost, Vocal Enhancer, Treble Boost, Rock, Pop, EDM, Acoustic | Web, Windows, Android | Working |
| Bass Boost & 3D Spatial Audio | Adjustable bass boost and mid/side spatial widening | Web, Windows, Android | Working |
| Stereo Balance & Mono Downmix | Left/right `StereoPannerNode` balance (`-1` to `+1` with Center reset) and exact `(L+R)/2` mono accessibility toggle | Web, Windows, Android | Working |
| Playback Speed Control | Adjustable playback speed controller | Web, Windows, Android | Working |
| Audio Output Device Picker | Switch browser audio output device (`AudioOutputManager` via `setSinkId`) | Web (Chromium), Windows | Partial *(requires browser `setSinkId` support)* |
| Volume & Mute Controls | Fine volume slider, mute toggle, and keyboard arrows | Web, Windows, Android | Working |
| Sleep Timer | Timed playback stop with gradual fade-out | Web, Windows, Android | Working |

---

## 5. Downloads & Offline

| Feature name | What it does | Supported platforms | Status |
| :--- | :--- | :--- | :--- |
| Single-Track Audio Download | Downloads tracks via `GET /api/download/:videoId` (`yt-dlp` + `ffmpeg`, MP3) | Web, Windows | Working |
| Single-Track Video Download | Multi-resolution video download/muxing via `yt-dlp` + `ffmpeg` | Web, Windows | Working |
| Playlist ZIP Batch Download | Async job manager (`POST /api/playlist-download`) with progress polling, cancel, and streaming stored-mode ZIP via dependency-free `lib/zip.js` | Web, Windows | Working |
| Android Offline Downloads | On-device `DownloadEngine.kt` using `MediaStore` (Android 10+) and app-private storage | Android | Partial *(compiles cleanly; verify end-to-end on physical phone)* |
| Local Audio File Playback | Drag-and-drop `.mp3`, `.flac`, `.wav`, and `.m4a` playback in-browser via `LocalAudioStore` (IndexedDB) | Web, Windows, Android | Working |
| PWA App Shell Caching | Service worker (`sw.js`) caches shell/icons and provides offline fallback while bypassing live `/api/*` and audio streams | Web | Working |

---

## 6. Smart Features

| Feature name | What it does | Supported platforms | Status |
| :--- | :--- | :--- | :--- |
| Time-Synced LRC Lyrics | Fetches synced and plain lyrics via LRCLIB (`/api/lyrics/:videoId`) with auto-scroll and tap-to-seek | Web, Windows, Android | Working |
| Dynamic Artwork & Ambient Glow | Extracts dominant colors from album art to tint player UI (Canvas + Android `Palette`) | Web, Windows, Android | Working |
| Track Info & Stats | Duration, channel, play counts, top artists, and daily listening diary | Web, Windows, Android | Working |
| Optional Gemini AI Discovery | AI Trending Discovery, Smart Radio, Song Info, and Playlist Generation using the user's own Gemini key (`/api/ai/*`) | Web, Windows, Android | Partial *(requires user to supply their own Gemini API key)* |
| Voice Commands ("Hey Ruby") | Browser `SpeechRecognition` / Android native speech commands for play, pause, volume, liked songs, shuffle, and search | Web (supported browsers), Android | Partial *(hides mic button cleanly when browser lacks `SpeechRecognition`)* |
| Focus Flow (Pomodoro + Ambient) | Pomodoro countdown timer with procedural Web Audio Rain, Café, Ocean, and White Noise mixer | Web, Windows, Android | Working |
| Canvas Picture-in-Picture | Pop-out floating mini-player rendered on Canvas | Web (Chromium), Windows | Partial *(limited support in Firefox)* |
| Floating Orb & Dynamic Capsule | Draggable edge-snapping quick player control orb (hidden on narrow mobile screens) | Web, Windows | Working |

---

## 7. Cross-Platform

| Feature name | What it does | Supported platforms | Status |
| :--- | :--- | :--- | :--- |
| Web SPA & PWA | Full player served by `node server.js` in Chrome, Edge, Firefox, and Safari | Web | Working |
| Docker Self-Hosting | Production `node:20-slim` container with Python 3, `ffmpeg`, and `yt-dlp` (`Dockerfile`, `render.yaml`, `railway.json`) | Linux / Cloud Docker | Working *(config verified; live cloud host not currently active)* |
| Windows Desktop App | .NET 8 WinForms + WebView2 wrapper with tray icon, single-instance lock, Win32 JobObject cleanup, global media keys, and `%LOCALAPPDATA%\MusicFlow` storage | Windows 10/11 | Working *(Release build verified: 0 warnings, 0 errors)* |
| Windows Setup Installer | Per-user Inno Setup installer (`desktop/installer/MusicFlow.iss`) bundling app + Node + FFmpeg + `yt-dlp` | Windows 10/11 | Working *(local artifact built)* |
| Android Standalone APK | Self-contained Kotlin app (`com.musicflow.player`, `minSdk 24`, `targetSdk 35`) with embedded `127.0.0.1` server | Android 7.0+ | Partial *(CI lint & unit tests pass; release APK needs signing env vars; untested on physical device in this environment)* |
| Android Thin Client | Secondary WebView client (`com.musicflow.mobile`, v3.0) connecting to PC (`adb reverse` USB or HTTPS) | Android 7.0+ | Partial *(release build currently uses debug signing — do not distribute as production)* |
| macOS / Linux Native Desktop | Native `.dmg` / `.AppImage` package | macOS, Linux | Planned *(use `npm start` or `start.sh` in browser today)* |
| CircleToSearch Utility | Standalone optional Python Windows screen-capture/OCR helper under `tools/CircleToSearch/` | Windows (Python 3) | Partial *(independent tool, syntax-checked via `py_compile`)* |

---

## 8. User Experience

| Feature name | What it does | Supported platforms | Status |
| :--- | :--- | :--- | :--- |
| Responsive Layouts | Mobile bottom navigation, tablet/desktop sidebar, and touch targets `>= 44px` on coarse pointers | Web, Windows, Android | Working |
| Themes & OLED Mode | Dark Obsidian, OLED pitch-black, and Light modes with accent colors | Web, Windows, Android | Working |
| Accessibility | `aria-label` controls, `role="dialog"`, `aria-live="polite"`, `:focus-visible`, mono downmix, and `prefers-reduced-motion` support | Web, Windows, Android | Working |
| Keyboard Shortcuts | `Space`, `N`, `B`, `←`/`→`, `↑`/`↓`, `M`, `H`, `J`, `S`, `R`, `Q`, `L`, `D`, `P`, `F`, `/`, `Esc`, `?` | Web, Windows | Working |
| Global Windows Media Keys | Win32 `RegisterHotKey` for Play/Pause, Next, Previous, and Stop | Windows Desktop | Working |
| Offline / Network Banner | Displays offline status and flushes queued settings on reconnect | Web, Windows, Android | Working |

---

## 9. Performance

| Feature name | What it does | Supported platforms | Status |
| :--- | :--- | :--- | :--- |
| Bounded In-Memory Caching | TTL-bounded caches for search (500), lyrics search (150), audio URLs (200, expiry-aware), and formats (300) | Web/Server, Android | Working |
| Single-Flight Stream Resolution | Deduplicates concurrent resolution requests for the same track | Web/Server | Working |
| Fingerprinted Production Assets | `npm run build:web` writes hashed bundles to `public/dist/` | Web | Working *(source `public/index.html` still loads `app.js`/`style.css` directly for compatibility)* |
| Android R8 Minification | `isMinifyEnabled = true` and `isShrinkResources = true` with ProGuard rules for Gson/OkHttp/NanoHTTPD | Android Release | Working |
| Split Frontend JS/CSS Modules | Breaking monolithic `public/js/app.js` and `public/css/style.css` into ES modules | Web | Planned |

---

## 10. Privacy & Security

| Feature name | What it does | Supported platforms | Status |
| :--- | :--- | :--- | :--- |
| Host-Header DNS-Rebinding Guard | Rejects unauthorized `Host` headers with HTTP `421` (IPv6-safe) | Server, Android `LocalServer.kt` | Working |
| Strict CORS Allow-List | Only allows same-origin/loopback (plus `MUSICFLOW_ALLOWED_ORIGINS`) | Server, Android `LocalServer.kt` | Working |
| SSRF Protection | HTTPS-only outbound fetches with DNS private/loopback IP blocking | Server | Working |
| TLS Verification ON by Default | Certificate validation stays enabled unless `MUSICFLOW_INSECURE_TLS=1` | Server | Working |
| Optional LAN PIN Lock | `MUSICFLOW_PIN` protects `/api/*` via `X-MusicFlow-Pin` header with timing-safe comparison and in-app unlock prompt | Server, Web UI | Working |
| Secret Scrubbing & Pollution Guard | Strips `geminiApiKey`, `__proto__`, `constructor`, and `prototype` on read, write, and archive | Server, Android | Working |
| Gemini Key Header Proxy | User's key is sent via `x-goog-api-key` / `X-Gemini-Key` header (never URL query string or hardcoded in repo) | Server, Web | Working |
| XSS Escaping | Escapes dynamic strings via `esc()`, `escId()`, and safe `thumb()` URL checks | Web, Android | Working |
| WebView & Manifest Hardening | `allowBackup=false`, `usesCleartextTraffic=false`, `allowFileAccess=false`, `MIXED_CONTENT_NEVER_ALLOW`, system CAs only, loopback-only embedded server | Android | Working |
| Android Permissions | `INTERNET`, `ACCESS_NETWORK_STATE`, `FOREGROUND_SERVICE` / `MEDIA_PLAYBACK`, `WAKE_LOCK`, `POST_NOTIFICATIONS` (optional), `RECORD_AUDIO` (only for voice), media/storage (scoped on Android 10+), `REQUEST_INSTALL_PACKAGES` (update prompt) | Android | Working |
| Desktop DevTools Guard | WebView2 DevTools disabled in Release builds (`#if DEBUG` only) | Windows Desktop | Working |
| Zip-Slip & Upload Safety | `lib/zip.js` sanitizes entry paths; `express.json` caps payloads at 2 MB; rate limiters on search/stream/download/AI/update routes | Server | Working |
| Dependency Security Gate | `proxy-addr` (Critical) and `body-parser` (High) patched; CI runs `npm audit --omit=dev --audit-level=high` | Repository CI | Working *(2 moderate advisories remain in `qs@6.15.5` under `express@4.22.2`)* |
| No Tracking / Analytics SDKs | Zero third-party ad networks or telemetry trackers in code | All | Working |

---

## 11. Integrations

| Integration / Service | Purpose | Used in | Status |
| :--- | :--- | :--- | :--- |
| `yt-dlp` (CLI) | Search, metadata, stream extraction, and audio/video downloads | Node server & Windows bundle | Working *(auto-downloaded; depends on YouTube compatibility)* |
| `ffmpeg` (`ffmpeg-static` / system) | Audio transcoding and high-res video+audio muxing | Node server & Windows bundle | Working |
| YouTube InnerTube / Web Player | Direct on-device search & playback resolution | Android standalone | Partial *(depends on upstream changes)* |
| JioSaavn API & CDN | Direct 320 kbps AAC track resolver on standalone Android | Android standalone | Partial *(depends on upstream availability)* |
| Invidious / Piped Public Instances | Fallback stream providers when primary extraction fails | Server fallback & Android | Partial *(public instance uptime varies)* |
| LRCLIB API | Synced LRC and plain lyrics | Web, Windows, Android | Working *(depends on upstream uptime)* |
| Google Suggest | Live search autocomplete suggestions | Server, Android | Working |
| Google Gemini API (Optional) | AI Trending, Smart Radio, Song Info, Playlist Generation | Web, Windows, Android | Partial *(user provides own API key)* |
| GitHub Releases | Distribution of compiled APK and Windows EXE/ZIP packages | Releases page | Working (`v4.0.0-OLEDPro` published) |

---

## 12. Feature Availability Matrix

| Area | Web (Node.js) | Windows Desktop | Android Standalone APK | Android Thin Client |
| :--- | :--- | :--- | :--- | :--- |
| **Search, Autocomplete & Recommendations** | Working | Working | Working | Working (via server) |
| **Play / Pause / Seek / Queue / Shuffle / Repeat** | Working | Working | Working | Working (via server) |
| **10-Band EQ, Balance, Mono & Crossfade** | Working | Working | Working | Working |
| **Synced LRC Lyrics (LRCLIB)** | Working | Working | Working | Working (via server) |
| **Favorites, Playlists & History** | Working | Working | Working | Working (via server) |
| **Single-Track Audio Download** | Working | Working | Partial *(device verify)* | Working (via server) |
| **Video Download (MP4 muxing)** | Working | Working | Partial *(device verify)* | Working (via server) |
| **Playlist-to-ZIP Batch Download** | Working | Working | Not supported | Working (via server) |
| **Local File Drag-and-Drop Playback** | Working | Working | Working | Working |
| **Background Screen-Off Notification Controls** | MediaSession (browser) | Tray + global media keys | Partial *(device verify)* | Partial *(device verify)* |
| **Optional Gemini AI (User Key)** | Working | Working | Working | Working (via server) |
| **1-File Standalone Install (no extra setup)** | N/A (run server) | Yes (`Setup-4.0.0.exe`) | Yes (`MusicFlow-Final.apk`) | No (needs PC/cloud server) |
| **Multi-User Auth / Accounts** | Planned | Planned | Planned | Planned |
| **Native macOS / Linux Installer** | Planned | — | — | — |

---

## Third-Party Notices

- `express` — **MIT**
- `cors` — **MIT**
- `ffmpeg-static` — **GPL-3.0-or-later** (bundles static FFmpeg binaries)
- `yt-dlp` — **The Unlicense**
- MusicFlow source code — **MIT** ([LICENSE](LICENSE))

For setup commands, see [README.md](README.md). For contributor and security guidelines, see [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).
