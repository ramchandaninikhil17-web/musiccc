# MusicFlow

<p align="center">
  <img src="public/icons/icon-512.png" alt="MusicFlow Logo" width="110" height="110" />
</p>

<p align="center">
  <strong>A self-hosted web music player with Node.js backend, Windows WebView2 desktop shell, and standalone Android APK.</strong>
</p>

<p align="center">
  <a href="https://musicwalahnar.com"><img src="https://img.shields.io/badge/Website-musicwalahnar.com-10B981?style=for-the-badge" alt="Live Website" /></a>
  <a href="https://github.com/ramchandaninikhil17-web/musiccc/releases"><img src="https://img.shields.io/badge/Releases-Download_APK_%26_EXE-06B6D4?style=for-the-badge" alt="GitHub Releases" /></a>
  <img src="https://img.shields.io/badge/Version-4.0.0--OLEDPro-8B5CF6?style=for-the-badge" alt="Version 4.0.0-OLEDPro" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue?style=for-the-badge" alt="MIT License" /></a>
</p>

---

## Screenshots

> Screenshots have not been added yet. To add them, place real PNG/JPG images in `docs/screenshots/` and link them here (for example: Web player home screen, Fullscreen player with synced lyrics, and Android app).

---

## Live Demo & Downloads

- **Landing page / website:** [https://musicwalahnar.com](https://musicwalahnar.com) (hosted via GitHub Pages from root `index.html`; streaming requires a running Node.js/Docker server or the standalone Android APK).
- **Android APK & Windows EXE:** Download from [GitHub Releases](https://github.com/ramchandaninikhil17-web/musiccc/releases) — prebuilt binaries are intentionally not stored in Git source control.
- **Self-host with Docker:** See [docs/DEPLOY_GUIDE.md](docs/DEPLOY_GUIDE.md) for Render and Railway deployment guides.

---

## Main Features

All features below are implemented in this repository:

- **Web SPA (`public/`):** Home, Search, Library, Mood Flow, Profile/Stats, Charts, Trending, and AI Discover views, with PWA manifest and service worker (`manifest.json`, `sw.js`).
- **Playback & Audio DSP:** Dual-buffer preloading, configurable crossfade (0–10s), 10-band Web Audio equalizer with presets, playback speed control, audio output device selector, sleep timer, and drag-and-drop local audio playback (`.mp3`, `.flac`, `.wav`, `.m4a`).
- **Lyrics & Discovery:** Synced LRC and plain lyrics via LRCLIB, search autocomplete and history, mood mixing, charts, trending, and song radio.
- **Downloads:** Single-track audio/video downloads via `yt-dlp` and `ffmpeg`, plus async playlist-to-ZIP batch downloads using dependency-free `lib/zip.js`.
- **Extras:** Theme/accent studio (including OLED mode), floating orb/capsule player, Canvas Picture-in-Picture mini-player, Pomodoro Focus Flow timer with synthesized ambient sounds, and optional voice commands (`SpeechRecognition`).
- **Optional Gemini AI:** Users can enter their own Gemini API key in the UI. It is stored only in browser `localStorage` (`mf_geminiApiKey`) and sent per request via the `X-Gemini-Key` header — never saved on disk or committed to Git.
- **Multi-platform clients:**
  - **Windows Desktop (`desktop/`):** .NET 8 WinForms + WebView2 wrapper that starts/connects to `node server.js` and keeps user data in `%LOCALAPPDATA%\MusicFlow`.
  - **Android Standalone APK (`mobile/android-apk-lite/`):** Kotlin/WebView app with an embedded `127.0.0.1` NanoHTTPD server (`LocalServer.kt`), foreground `MediaSessionCompat` playback service (`PlaybackService.kt`), and offline download manager (`DownloadEngine.kt`).
  - **Android Thin Client (`mobile/android/`):** Secondary WebView client that connects to a PC or cloud MusicFlow server.

---

## Quick Start

```bash
git clone https://github.com/ramchandaninikhil17-web/musiccc.git
cd musiccc
npm install
npm start
```

Open **http://localhost:3000** in your browser.

On **Windows**, you can also double-click `start.bat`.  
On **macOS / Linux**, you can run `chmod +x start.sh && ./start.sh`.

Run the automated test suite:

```bash
npm test
```

Build the hashed production web bundle (`public/dist/`):

```bash
npm run build:web
```

Build and run with Docker:

```bash
docker build -t musicflow .
docker run -p 3000:3000 musicflow
```

---

## Requirements

### Node.js Server (Required)
- **Node.js 18+** (from `package.json` `engines`)
- **npm** (included with Node.js)
- **yt-dlp:** Automatically downloaded by `prepare-binaries.js` during `npm install` (or uses `yt-dlp` from your `PATH`). Needs internet access on first run.
- **ffmpeg:** Provided via the `ffmpeg-static` npm package, or falls back to system `ffmpeg` / `FFMPEG_PATH`.
- **Python 3:** Required inside Linux/Docker images for standalone `yt-dlp` zipapp execution (included automatically in `Dockerfile`), and for the optional `tools/CircleToSearch/` utility.

### Optional Platform Builds
- **Windows desktop shell (`desktop/`):** .NET 8 SDK + Microsoft Edge WebView2 Runtime (preinstalled on Windows 11 and most Windows 10 PCs).
- **Android APK (`mobile/android-apk-lite/`):** JDK 17 or 21 + Android SDK (`compileSdk 35`, `minSdk 24`, `targetSdk 35`).
- **Linux E2E bash tests (`test/run-all.sh`):** Bash, `ffmpeg`, and `unzip`.

---

## Environment Variables (`.env` Setup)

Copy `.env.example` to `.env` as a reference:

```bash
cp .env.example .env
```

> **Important:** `server.js` reads variables directly from `process.env` — it does **not** use the `dotenv` package. Export variables in your shell, pass them to `docker run -e ...`, or set them in your hosting provider's dashboard (Render / Railway).

Common variables (see [.env.example](.env.example) for the full list):

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` | `3000` | HTTP server port (auto-increments up to `PORT+10` if busy) |
| `HOST` | `0.0.0.0` | Network interface (`127.0.0.1` for local-only) |
| `NODE_ENV` | `development` | Set to `production` on servers or `test` during tests |
| `FFMPEG_PATH` / `MUSICFLOW_FFMPEG` | *(auto)* | Custom path to `ffmpeg` binary |
| `MUSICFLOW_DATA_DIR` | `./data` | Directory for `userData.json`, archives, and backups |
| `MUSICFLOW_PIN` | *(unset)* | Optional PIN required via `X-MusicFlow-Pin` for `/api/*` |
| `MUSICFLOW_ALLOWED_ORIGINS` | *(unset)* | Comma-separated extra CORS origins |
| `MUSICFLOW_ALLOWED_HOSTS` | *(unset)* | Comma-separated extra allowed `Host` headers |
| `MUSICFLOW_NO_AUTOUPDATE` | `0` | Set to `1` to disable background `yt-dlp` updates |
| `MUSICFLOW_INSECURE_TLS` | `0` | Leave `0` (TLS verification ON) |
| `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD` | *(unset)* | Used only by Android release builds in Gradle |

**Do not commit `.env`, `*.jks`, `*.keystore`, `keystore.properties`, `google-services.json`, or `data/`.**

---

## Folder Structure

```text
musiccc/
├── server.js               # Express entry point
├── lib/                    # Backend config, security middleware, routes, services, store, zip writer
├── public/                 # Web/PWA frontend (index.html, css/, js/, icons/, sw.js, manifest.json)
├── desktop/                # Windows .NET 8 WebView2 desktop wrapper & Inno Setup installer
├── mobile/
│   ├── android-apk-lite/   # Standalone Android APK project (com.musicflow.player)
│   └── android/            # PC-connected Android thin client (com.musicflow.mobile)
├── scripts/                # Build and helper scripts (build-web.js, diagnose-video.js, *.bat, *.ps1)
├── test/                   # Node test suites, Linux bash E2E scripts, and fixtures
├── docs/                   # Guides, architecture, API docs, reports, audits, and archived docs
├── tools/CircleToSearch/   # Standalone optional Python Windows screen-OCR utility
├── index.html              # GitHub Pages static landing page (musicwalahnar.com)
├── Dockerfile              # Production container (Node 20 + Python 3 + ffmpeg + yt-dlp)
├── render.yaml             # Render deployment blueprint
├── railway.json            # Railway deployment config
├── Procfile                # Process command for PaaS hosts
├── start.bat / start.sh    # Quick-start launchers
├── restart-musicflow.bat   # Windows server restart helper
├── gradlew / gradlew.bat   # Root forwarders to mobile/android-apk-lite Gradle wrapper
├── version.json            # Single source of truth for version (4.0.0-OLEDPro, code 400)
├── .env.example            # Safe environment variable template
├── AGENTS.md               # Permanent repository rules for contributors & AI agents
├── CHANGELOG.md            # Version history
├── CONTRIBUTING.md         # Contribution guide
└── LICENSE                 # MIT License
```

---

## Common Errors & Fixes

- **`yt-dlp` failed to download or YouTube returns errors:**
  - Make sure you have internet access and run `npm run build` (which runs `prepare-binaries.js`), or install `yt-dlp` system-wide.
  - Check video resolution issues with `node scripts/diagnose-video.js <youtube-url-or-id>`.
- **Port 3000 is already in use:**
  - MusicFlow automatically tries ports `3000`–`3010` and prints the active URL in the terminal. You can also set `PORT=3005`.
- **Downloads only output 360p or fail to merge audio/video:**
  - Verify `ffmpeg` works (`ffmpeg -version`). If not, install `ffmpeg` or set `FFMPEG_PATH`.
- **421 Misdirected Request / CORS blocked on `/api/*`:**
  - Access the app via `http://localhost:<port>` or `http://127.0.0.1:<port>`. If hosting under a custom domain or LAN IP, add it to `MUSICFLOW_ALLOWED_HOSTS` / `MUSICFLOW_ALLOWED_ORIGINS`.
- **Vercel deployment fails:**
  - Vercel serverless functions do not provide persistent `yt-dlp`, Python 3, or `ffmpeg`. Deploy with Docker on **Render** or **Railway** instead (see [docs/DEPLOY_GUIDE.md](docs/DEPLOY_GUIDE.md)).
- **Android release build is unsigned:**
  - Set `KEYSTORE_PASSWORD`, `KEY_ALIAS`, and `KEY_PASSWORD` in your environment and place `release-key.jks` locally at `mobile/android-apk-lite/release-key.jks` (see [mobile/android-apk-lite/README.md](mobile/android-apk-lite/README.md)).

---

## How to Contribute

See [CONTRIBUTING.md](CONTRIBUTING.md) for code style, test instructions, and pull request guidelines. Check [AGENTS.md](AGENTS.md) for permanent repository rules.

For detailed guides, browse `docs/`:
- [docs/GETTING_STARTED.md](docs/GETTING_STARTED.md)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- [docs/API.md](docs/API.md)
- [docs/BUILD_APPS.md](docs/BUILD_APPS.md)
- [docs/DEPLOY_GUIDE.md](docs/DEPLOY_GUIDE.md)

---

## License

MusicFlow's source code is licensed under the **MIT License** — see [LICENSE](LICENSE).

### Third-Party Notices

Direct npm runtime dependencies (from `package.json`):
- `express` — **MIT**
- `cors` — **MIT**
- `ffmpeg-static` — **GPL-3.0-or-later** (bundles static FFmpeg binaries; downloaded at install time)

External tool fetched at install time:
- `yt-dlp` — **The Unlicense**

If you redistribute packaged builds containing FFmpeg binaries, review the GPL-3.0 obligations of `ffmpeg-static`.
