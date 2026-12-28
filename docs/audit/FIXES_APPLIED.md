# FIXES_APPLIED.md — what changed in this zip (round 1)

Verified by running (Node, real HTTP calls): ✔ · Needs a build on your machine (no Android SDK / .NET here): ⚠

## project/server.js ✔
- CORS allow-list (own origin + loopback; extra via `MUSICFLOW_ALLOWED_ORIGINS`) and a Host-header guard on `/api` against DNS rebinding
  (public DNS names refused unless on Render/Railway/Fly/Vercel/Heroku; extra via `MUSICFLOW_ALLOWED_HOSTS`).
- `geminiApiKey` is never returned, saved, or archived; an old key on disk is scrubbed on next save.
- `/api/network-info`: real bound port, correct cloud detection, no fake `https://127.0.0.1` cloudUrl.
- `/api/check-update`: numeric version compare (client newer/empty ⇒ no update).
- `/api/update-ytdlp`: one at a time, 60 s cooldown.
- Startup banner shows the real version.

## project/public/ (and the copy in android-apk-lite/app/src/main/assets/public/, kept identical) ✔
- `sw.js`: cache name v4.0; precache URLs match what the page requests; **all `/api/*`, `/health`, `/MusicFlow.apk` bypass the cache** (were served stale).
- `app.js`: client version 4.0.0-OLEDPro; update prompt only when `hasUpdate` is true; Gemini key stored device-local only (`Storage.setLocal`).

## Android (android-apk-lite) ⚠
- `LocalServer.kt`: listens on 127.0.0.1 only; version 4.0.0-OLEDPro / 400; `hasUpdate=false`.
- `MainActivity.kt`: proper host/port check for the JS-bridge page; only http(s)/mailto handed to other apps; permission requests granted only to localhost;
  update APK allowed only from the on-device server or `https://musicwalahnar.com`, no SSL-redirect following.
- `AndroidManifest.xml`: `REQUEST_INSTALL_PACKAGES` added, `allowBackup=false`, `usesCleartextTraffic=false`.
- `network_security_config.xml`: cleartext only for 127.0.0.1/localhost, system CAs only.
- `file_paths.xml`: `external-files-path` root so the update APK can be shared with the installer.
- `app/build.gradle.kts`: signing from env vars only (no placeholder passwords).  `proguard-rules.pro`: Gson/OkHttp/NanoHTTPD rules.
- `build.bat`: no hard-coded user path, syncs the whole `public/` folder, checks release-signing env first.

## Desktop ⚠
- `MainForm.cs`: DevTools only in Debug. `MusicFlow.csproj`: version 4.0.0.

## Repo
- Versions unified to 4.0.0-OLEDPro (package.json, csproj, root `index.html`, server, client, Kotlin).
- `.gitignore`: data/, keystores, keystore.properties, .env, APK/AAB. `.gitattributes` added. All `.bat/.ps1` converted to CRLF.
- Added: `AUDIT_REPORT.md`, `FIXES_APPLIED.md`, `prompts/`.

## NOT changed on purpose (needs your decision) — see AUDIT_REPORT.md
`--no-check-certificates` (S11), LAN access without a login (S1), test suites (B10), splitting `app.js`/`server.js`, one-click EXE packaging, deleting duplicate launchers/apps.

## First things to do on your machine
1. `cd project && npm install && node test/zip.test.js && node test/dom-ids.test.js && npm start`
2. `cd mobile/android-apk-lite && build.bat debug` — if Kotlin/Gradle reports an error in the edited lines, paste it to your AI with `prompts/04`.
3. Install the debug APK, open the app, run a search + play, then try the update button. Then test a **release** build.
4. `git log --all -- '*.jks' 'keystore.properties' 'data/userData.json'` — if anything shows up, rotate those secrets.
