# MusicFlow

<p align="center">
  <img src="public/icons/icon-512.png" alt="MusicFlow Logo" width="110" height="110" />
</p>

<p align="center">
  <strong>A self-hosted web music player with a Node.js backend, Windows WebView2 desktop shell, and standalone Android APK.</strong>
</p>

<p align="center">
  <a href="https://github.com/ramchandaninikhil17-web/musiccc"><img src="https://img.shields.io/badge/GitHub-Source_Code-181717?style=for-the-badge&logo=github" alt="GitHub Repository" /></a>
  <a href="https://github.com/ramchandaninikhil17-web/musiccc/releases"><img src="https://img.shields.io/badge/Releases-APK_%26_EXE-06B6D4?style=for-the-badge" alt="GitHub Releases" /></a>
  <a href="https://github.com/ramchandaninikhil17-web/musiccc/actions"><img src="https://img.shields.io/badge/CI-GitHub_Actions-2088FF?style=for-the-badge&logo=githubactions&logoColor=white" alt="GitHub Actions" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue?style=for-the-badge" alt="MIT License" /></a>
</p>

---

## Screenshots

> Add real screenshots to `docs/screenshots/` (e.g., Home screen, Fullscreen player with synced lyrics, and Android app) and embed them here.

---

## Downloads & Links

- **Windows Installer (1-file standalone):** [Download `MusicFlow-Setup-4.0.0.exe` (132.7 MB)](https://github.com/ramchandaninikhil17-web/musiccc/releases/download/v4.0.0-OLEDPro/MusicFlow-Setup-4.0.0.exe)
- **Windows Portable ZIP:** [Download `MusicFlow-v4.0.0-Windows-x64-Portable.zip` (147.8 MB)](https://github.com/ramchandaninikhil17-web/musiccc/releases/download/v4.0.0-OLEDPro/MusicFlow-v4.0.0-Windows-x64-Portable.zip)
- **Android Standalone APK:** [Download `MusicFlow-Final.apk` (2.4 MB)](https://github.com/ramchandaninikhil17-web/musiccc/releases/download/v4.0.0-OLEDPro/MusicFlow-Final.apk)
- **Full feature list & platform matrix:** [FEATURES.md](FEATURES.md)
- **All releases:** [GitHub Releases](https://github.com/ramchandaninikhil17-web/musiccc/releases/tag/v4.0.0-OLEDPro)
- **CI Status:** [GitHub Actions](https://github.com/ramchandaninikhil17-web/musiccc/actions)
- **Issues & Bug Reports:** [GitHub Issues](https://github.com/ramchandaninikhil17-web/musiccc/issues)
- **Self-hosted Web App:** Run locally with the Quick Start below, or deploy with Docker on Render/Railway ([docs/DEPLOY_GUIDE.md](docs/DEPLOY_GUIDE.md)).

---

## Quick Start

```bash
git clone https://github.com/ramchandaninikhil17-web/musiccc.git
cd musiccc
npm install
npm start
```

Open **http://localhost:3000** in your browser.

- **Windows:** Double-click `start.bat` (or run `npm start`).
- **macOS / Linux:** Run `chmod +x start.sh && ./start.sh` (or `npm start`).
- **Docker:** `docker build -t musicflow . && docker run -p 3000:3000 musicflow`
- **Tests:** `npm test`
- **Web bundle:** `npm run build:web`

---

## Main Features

Verified in this repository (`v4.0.0-OLEDPro`, `versionCode 400`):

- **Web App / PWA (`public/`):** Home, Search, Library, Mood Flow, Profile/Stats, Charts, Trending, and AI Discover views, plus `manifest.json` and `sw.js`.
- **Audio & Playback:** Dual-buffer preloading, 0–10s crossfade, 10-band Web Audio EQ with presets, stereo balance & mono accessibility downmix, playback speed, output device selection, sleep timer, and drag-and-drop local audio (`.mp3`, `.flac`, `.wav`, `.m4a`).
- **Lyrics & Discovery:** Synced LRC & plain lyrics via LRCLIB, autocomplete/search history, mood mixing, charts, trending, and song radio.
- **Downloads:** Single-track audio/video downloads (`yt-dlp` + `ffmpeg`) and async playlist-to-ZIP archives (dependency-free `lib/zip.js`).
- **Productivity & Extras:** Theme/accent studio (including OLED mode), floating orb player, Canvas Picture-in-Picture mini-player, Pomodoro Focus Flow with ambient sounds, and optional voice commands.
- **Optional Gemini AI:** User-supplied key stored only in browser `localStorage` (`mf_geminiApiKey`) and sent via `X-Gemini-Key` / `x-goog-api-key` headers. Never saved on disk or inside the APK.
- **Security Controls:** Host-header DNS-rebinding guard (`421`), strict CORS allow-list, HTTPS-only SSRF blocking, TLS verification on by default, optional `MUSICFLOW_PIN` LAN lock, prototype-pollution filtering, and corrupt `userData.json` quarantine + backup recovery.

### Platform Support

| Platform | Implementation | Status |
| :--- | :--- | :--- |
| **Web (Chrome, Edge, Firefox, Safari)** | `public/` + `server.js` | Primary target |
| **Docker (Linux / Render / Railway)** | `Dockerfile`, `render.yaml`, `railway.json` | Supported |
| **Windows Desktop** | `desktop/` (.NET 8 WinForms + WebView2 + Inno Setup) | Native wrapper |
| **Android Standalone APK** | `mobile/android-apk-lite/` (Kotlin + NanoHTTPD + WebView + `MediaSessionCompat`) | Native wrapper |
| **Android Thin Client** | `mobile/android/` (connects to PC/cloud server) | Secondary target |
| **macOS / Linux Desktop** | Run the Node.js server + browser | Web app only (no native `.dmg`/`.AppImage`) |

---

## Requirements

- **Node.js 18+** and **npm**
- **`yt-dlp`:** Auto-downloaded by `prepare-binaries.js` during `npm install` (or found on `PATH`). Requires internet access on first run.
- **`ffmpeg`:** Installed via `ffmpeg-static`, or system `ffmpeg` / `FFMPEG_PATH`.
- **Python 3:** Needed in Linux/Docker for standalone `yt-dlp` execution (included in `Dockerfile`) and optional `tools/CircleToSearch/`.
- **Optional builds:** .NET 8 SDK + WebView2 Runtime (Windows desktop); JDK 17/21 + Android SDK `compileSdk 35` (Android APK); Bash + `ffmpeg` + `unzip` (`test/run-all.sh`).

---

## Environment Variables

Copy [.env.example](.env.example) to `.env` as a reference. Note: `server.js` reads `process.env` directly (no `dotenv` package). Export variables in your shell, pass `-e` to Docker, or set them in your host dashboard.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` | `3000` | Server port (auto-increments up to `PORT+10` if busy) |
| `HOST` | `0.0.0.0` | Bind address (`127.0.0.1` for local-only) |
| `NODE_ENV` | `development` | `production` on servers, `test` in tests |
| `FFMPEG_PATH` | *(auto)* | Custom `ffmpeg` binary path |
| `MUSICFLOW_DATA_DIR` | `./data` | Storage folder for `userData.json` and backups |
| `MUSICFLOW_PIN` | *(unset)* | Optional PIN required via `X-MusicFlow-Pin` for `/api/*` |
| `MUSICFLOW_ALLOWED_ORIGINS` | *(unset)* | Extra comma-separated CORS origins |
| `MUSICFLOW_ALLOWED_HOSTS` | *(unset)* | Extra comma-separated allowed `Host` headers |
| `MUSICFLOW_NO_AUTOUPDATE` | `0` | Set `1` to disable background `yt-dlp` updates |
| `MUSICFLOW_INSECURE_TLS` | `0` | Keep `0` (TLS verification ON) |
| `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD` | *(unset)* | Android release signing only (never hardcode) |

---

## Folder Structure

```text
musiccc/
├── server.js               # Express entry point
├── lib/                    # Backend config, security, routes, services, store, zip writer
├── public/                 # Web/PWA frontend
├── desktop/                # Windows .NET 8 WebView2 wrapper & Inno Setup script
├── mobile/                 # Android standalone APK & thin client
├── scripts/                # Build and diagnostic helpers
├── test/                   # Node tests, Linux bash E2E scripts, fixtures
├── docs/                   # Guides, API, architecture, reports (start at docs/README.md)
├── tools/CircleToSearch/   # Optional standalone Python Windows OCR utility
├── Dockerfile              # Production container
├── render.yaml             # Render Docker blueprint
├── railway.json            # Railway Docker config
├── start.bat / start.sh    # Quick-start launchers
├── gradlew / gradlew.bat   # Root forwarders to mobile/android-apk-lite
├── version.json            # Single version source (4.0.0-OLEDPro, code 400)
├── .env.example            # Safe env variable template
├── AGENTS.md               # Permanent repository rules
├── CONTRIBUTING.md         # Contribution guide
├── SECURITY.md             # Security policy & vulnerability reporting
├── CODE_OF_CONDUCT.md      # Community standards
├── CHANGELOG.md            # Version history
└── LICENSE                 # MIT License
```

---

## Common Errors & Fixes

- **`yt-dlp` download failed / video errors:** Run `npm run build` with internet access or install `yt-dlp` globally. Diagnose video resolution with `node scripts/diagnose-video.js <url-or-id>`.
- **Port 3000 already in use:** MusicFlow automatically walks up to `3010`; or set `PORT=3005`.
- **360p-only downloads / merge errors:** Confirm `ffmpeg -version` works, or set `FFMPEG_PATH`.
- **HTTP 421 / CORS blocked:** Use `http://localhost:<port>` or `http://127.0.0.1:<port>`, or add your domain/IP to `MUSICFLOW_ALLOWED_HOSTS` and `MUSICFLOW_ALLOWED_ORIGINS`.
- **Vercel fails:** Vercel serverless lacks persistent `yt-dlp`, Python 3, and `ffmpeg`. Use Docker on Render or Railway ([docs/DEPLOY_GUIDE.md](docs/DEPLOY_GUIDE.md)).
- **Android release APK is unsigned:** Set `KEYSTORE_PASSWORD`, `KEY_ALIAS`, and `KEY_PASSWORD` in your environment with a local `mobile/android-apk-lite/release-key.jks` ([mobile/android-apk-lite/README.md](mobile/android-apk-lite/README.md)).

---

## Documentation & Contributing

- Feature guide & standalone downloads: [FEATURES.md](FEATURES.md)
- Documentation hub: [docs/README.md](docs/README.md)
- Contributing guide: [CONTRIBUTING.md](CONTRIBUTING.md)
- Security policy: [SECURITY.md](SECURITY.md)
- Code of conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- Repository rules: [AGENTS.md](AGENTS.md)

## License

MIT License — see [LICENSE](LICENSE).

**Third-Party Notices:** `express` (**MIT**), `cors` (**MIT**), `ffmpeg-static` (**GPL-3.0-or-later**), external `yt-dlp` (**The Unlicense**). Review FFmpeg's GPL-3.0 terms if redistributing packaged binaries containing `ffmpeg`.
