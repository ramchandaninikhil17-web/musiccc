# MusicFlow v4.0.0-OLEDPro — Known Limitations & External Blockers

**Date:** 2026-12-23

---

## Release & Signing Limitations
1. **Standalone Release APK is Unsigned**: `KEYSTORE_PASSWORD` is not set in the environment, so `release/android/MusicFlow-Standalone-v4.0.0-release-unsigned.apk` is R8-minified and resource-shrunk (`1.37 MB`) but unsigned. Sign it with your original release keystore (`apksigner` or Gradle `KEYSTORE_PASSWORD`/`KEY_PASSWORD`/`KEY_ALIAS` env vars) before installing or upgrading existing installations.
2. **PC-Connected Release APK is Debug-Signed**: `mobile/android/app/build.gradle` binds `release` to `signingConfigs.debug`. It was not rebuilt in this pass and remains explicitly labeled `release-debugsigned.apk`.
3. **Windows `MusicFlow.exe` Needs Accompanying Portable Files**: Although `.NET 8` is self-contained inside `MusicFlow.exe`, it relies on `node.exe`, `server.js`, `lib/`, `public/`, `node_modules/`, `yt-dlp.exe`, and `ffmpeg.exe` in the same folder. Use `release/windows/MusicFlow-Setup-4.0.0.exe` (recommended) or extract `MusicFlow-v4.0.0-Windows-x64-Portable.zip`.

## Testing Limitations
4. **No Connected Android Device / Emulator**: `adb devices` reported zero attached devices, so on-device installation, playback, lock-screen controls, MediaStore saving, notification actions, and restart persistence could not be executed in this environment.
5. **Linux Bash E2E Scripts Not Run on Windows**: `test/run-all.sh`, `test/api-download.test.sh`, and `test/video-download.test.sh` target Linux (`ubuntu-latest` CI workflow).
6. **External Provider Dependency**: YouTube extraction (`yt-dlp`), public Invidious instances (Android standalone fallback), LRCLIB lyrics, and Google Gemini AI depend on third-party uptime, network access, and API changes outside MusicFlow's control.

## Platform & Architectural Limitations
7. **PC-Connected Android Wi-Fi Cleartext Blocked**: `mobile/android/app/src/main/res/xml/network_security_config.xml` restricts cleartext HTTP to `127.0.0.1`, `localhost`, and `10.0.2.2` for security. Use USB mode (`adb reverse tcp:3000 tcp:3000` → `http://127.0.0.1:3000`) or an HTTPS cloud URL.
8. **WebView2 Runtime**: Windows desktop uses Microsoft Edge WebView2 Runtime (preinstalled on Windows 11 and most Windows 10 PCs). If absent, MusicFlow opens in the default browser and remains hosted in the system tray.
9. **Dual Backends & Monolithic Frontend**: `LocalServer.kt` (Android standalone) and `server.js`/`lib/` (Node + yt-dlp) remain separate implementations, and `public/js/app.js` / `public/css/style.css` remain large single files (`npm run build:web` writes hashed bundles to `public/dist/`, while `public/index.html` loads `/js/app.js` and `/css/style.css` directly for compatibility with tests and offline SW).
10. **Google Fonts Offline Fallback**: `Inter` and `Fraunces` are linked from Google Fonts; offline users fall back to system fonts.
11. **Git History Hygiene**: Prior audit reports note earlier commits before `77bea92` contained sensitive files (`keystore.properties`, `data/userData.json`). History rewriting was intentionally NOT performed to protect repository history.
12. **Android Compiler Deprecation Warnings**: Kotlin compiles cleanly with `0` errors; existing deprecation warnings remain (NanoHTTPD `parms`, `FLAG_HANDLES_MEDIA_BUTTONS`/`FLAG_HANDLES_TRANSPORT_CONTROLS`).
