# Contributing

Thanks for helping improve MusicFlow! Here is how to set up the repo, run tests, and submit changes.

---

## Development Setup

1. **Clone the repository:**

   ```bash
   git clone https://github.com/ramchandaninikhil17-web/musiccc.git
   cd musiccc
   ```

2. **Install dependencies:**

   ```bash
   npm install
   ```

   This installs `express`, `cors`, and `ffmpeg-static`, and runs `prepare-binaries.js` to download `yt-dlp` if it is not already installed.

3. **Start the server:**

   ```bash
   npm start
   ```

   The server starts on `http://localhost:3000` (auto-incrementing up to `3010` if busy). Restart the server after backend changes; frontend changes in `public/` take effect on refresh.

---

## Running Tests

Tests use Node's built-in `assert` module — no extra test framework is required.

```bash
# Cross-platform Node test suites
npm test

# Full Linux shell + Node end-to-end suite (Linux / macOS / WSL / Git Bash)
bash test/run-all.sh

# Build fingerprinted production web assets (public/dist/)
npm run build:web
```

Run a single suite directly:

```bash
node test/dom-ids.test.js
node test/security.test.js
```

---

## Code Style & Conventions

- **No frameworks:** Frontend is vanilla HTML, CSS, and JavaScript. Backend is modular Express (`lib/`).
- **No external test runners:** Use Node's built-in `assert` and plain scripts.
- **Formatting:** 2-space indentation, semicolons, single quotes in JS.
- **Single version source:** Update `version.json` when bumping versions.
- **No secrets or binaries in Git:** Never commit `.env`, keystores, `keystore.properties`, `data/`, APKs, AABs, EXEs, ZIPs, or logs.

---

## Project Layout

| Path | Ownership |
| :--- | :--- |
| `server.js` | Express entry point and HTTP lifecycle |
| `lib/` | Backend config, security middleware, routes, services, `userData.js`, `zip.js` |
| `public/` | Web/PWA frontend (`index.html`, `css/style.css`, `js/app.js`, `icons/`, `sw.js`) |
| `desktop/` | Windows .NET 8 WebView2 desktop shell |
| `mobile/android-apk-lite/` | Standalone Android APK (`com.musicflow.player`) |
| `mobile/android/` | PC-connected Android thin client (`com.musicflow.mobile`) |
| `scripts/` | Build and diagnostic scripts |
| `test/` | Node suites, bash E2E scripts, fixtures |
| `docs/` | Guides, architecture, API reference, reports, audits, archive |

---

## Pull Request Guidelines

1. Create a feature/fix branch (do not push directly to `main`).
2. Keep commits small using `feat:`, `fix:`, `docs:`, or `chore:` prefixes.
3. Check `git diff --cached` for secrets before committing.
4. Run `npm test` (and `npm run build:web` for frontend edits) before opening a PR.
5. Update `README.md` and `CHANGELOG.md` when behavior changes.
