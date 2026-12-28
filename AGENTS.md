# AGENTS.md — Permanent Repository Rules for MusicFlow

Follow these rules strictly in every task and session:

## Permanent Repo Rules

1. **Never commit secrets, build outputs, logs, or temporary files.**
   - Forbidden in Git: `.env` (except `.env.example`), API keys, tokens, passwords, cookies, `*.jks`, `*.keystore`, `keystore.properties`, `google-services.json`, `*.pem`, `*.p12`, `*.pfx`, `data/`, `temp_downloads/`, `*.log`, `*.apk`, `*.aab`, `*.exe`, `*.zip`, `public/dist/`, `test.mp3`.
   - Keep real signing files and personal data local only and git-ignored.
   - Distribute compiled APKs/EXEs via **GitHub Releases**, never committed to the repo.
2. **Check the diff for secrets before every commit.**
   - Run `git diff --cached` (or a secret-pattern check) before committing. Never print secret values in logs, chat, or commit messages.
3. **Small commits with clear messages.**
   - Use Conventional Commits prefixes: `feat:`, `fix:`, `docs:`, `chore:`.
   - Keep unrelated changes in separate commits.
4. **Update `README.md` and `CHANGELOG.md` when behavior changes.**
   - Keep claims strictly verified against the actual source code.
5. **Run tests and start the app before saying a task is done.**
   - Run `npm test` (and `npm run build:web` when changing frontend code).
   - Start `node server.js` and verify `/health` responds before claiming completion.
6. **Ask the user before:**
   - Deleting files
   - Adding new dependencies
   - Rewriting Git history (`filter-repo`, `rebase`, etc.)
   - Force-pushing
   - Pushing directly to `main`

## Architecture & Coding Conventions

- **Read actual source files** before changing behavior (`server.js`, `lib/`, `public/js/app.js`, `desktop/`, `mobile/android-apk-lite/app/src/main/java/com/musicflow/player/`).
- **No unnecessary frameworks:** Frontend is vanilla HTML/CSS/JS; backend is Express (`lib/`); `lib/zip.js` is dependency-free; tests use Node's built-in `assert`.
- **Single version source:** `version.json` is the source of truth (read by `lib/config.js` and Android `app/build.gradle.kts`).
- **Keep DOM IDs aligned:** `test/dom-ids.test.js` checks `public/index.html` vs `public/js/app.js`.
- **No hardcoded keys in frontend or APK:** Gemini keys are user-supplied in browser `localStorage` and sent via `X-Gemini-Key` / `x-goog-api-key` headers; backend strips/scrubs `geminiApiKey` from `userData.json`.
- **Android assets:** Gradle's `syncWebAssets` task copies `public/` into `mobile/android-apk-lite/app/src/main/assets/public/` before `preBuild`.
