# FILE_MANIFEST.md — Complete File Inventory & Security Redactions

Total files in `project/`: **173** (plus **6** root AI documentation files = **179** total files in archive).

## Security Redactions & Sanitization

The original repository files on disk were **not modified**. In the staged archive copy, the following security measures were applied:

1. **Sanitized in `project/` (secret literals replaced with placeholders):**
   - `project/mobile/android-apk-lite/keystore.properties` — replaced `storePassword` and `keyPassword` values with `<REDACTED_KEYSTORE_PASSWORD>` and `<REDACTED_KEY_PASSWORD>`.
   - `project/mobile/android-apk-lite/app/build.gradle.kts` — replaced hardcoded release signing password literals with `System.getenv(...) ?: "<REDACTED_...>"`.
   - `project/mobile/android-apk-lite/README.md` — replaced documented keystore/key password literals with `<REDACTED_KEYSTORE_PASSWORD>` and `<REDACTED_KEY_PASSWORD>`.
2. **Excluded sensitive/personal files:**
   - `mobile/android-apk-lite/release-key.jks` (private Android signing keystore).
   - `mobile/android/local.properties` and `mobile/android-apk-lite/local.properties` (local SDK path).
   - `data/userData.json` and `data/archives/session_*.json` (personal listening/search history, device label, and `geminiApiKey` field).
3. **Added safe environment template:**
   - `project/.env.example` — documents supported `process.env` variables with safe defaults/placeholders.

---

## 1. AI Bundle Documentation (Root) (6 files)

| File Path | Size | Purpose |
| :--- | :--- | :--- |
| `AI_README.md` | Generated | Verified overview, tech stack, setup, tests, and limitations |
| `AI_INSTRUCTIONS.md` | Generated | Rules for any AI reviewing this bundle |
| `PROJECT_STRUCTURE.md` | Generated | Full repository directory tree and ownership guide |
| `ARCHITECTURE.md` | Generated | System architecture, data flow, and Mermaid diagrams |
| `FILE_MANIFEST.md` | Generated | Categorized index of every included file and security redactions |
| `EXCLUDED_FILES.md` | Generated | Summary of excluded caches, binaries, and sensitive files |

## 2. Backend & Root Node.js / Utilities (7 files)

| File Path | Size | Purpose |
| :--- | :--- | :--- |
| `project/.env.example` | 1,043 B | Generated safe environment variable template (no real secrets) |
| `project/diagnose-video.js` | 6,963 B | CLI tool to test `yt-dlp` format/resolution extraction across clients |
| `project/lib/zip.js` | 7,312 B | Dependency-free stored-mode ZIP writer for playlist downloads |
| `project/package.json` | 484 B | Node.js project manifest (`express`, `cors`, `ffmpeg-static`) |
| `project/package-lock.json` | 39,194 B | Locked npm dependency tree |
| `project/prepare-binaries.js` | 6,168 B | Downloads `yt-dlp` binary and optionally compiles Windows launcher |
| `project/server.js` | 1,40,604 B | Complete Express API server, streaming, downloads, Gemini proxy, and JSON persistence |

## 3. Web Frontend & PWA (`project/public/`) (8 files)

| File Path | Size | Purpose |
| :--- | :--- | :--- |
| `project/public/css/style.css` | 2,47,952 B | Complete OLED/Glassmorphic CSS design system |
| `project/public/icons/icon-192.png` | 5,181 B | App icon / favicon asset |
| `project/public/icons/icon-512.png` | 25,096 B | App icon / favicon asset |
| `project/public/icons/musicflow.ico` | 39,656 B | App icon / favicon asset |
| `project/public/index.html` | 1,34,593 B | Main MusicFlow SPA HTML shell (8 views, player bar, modals, orb) |
| `project/public/js/app.js` | 4,94,283 B | Complete frontend application logic (player, DSP EQ, lyrics, voice, orb, PiP, Gemini) |
| `project/public/manifest.json` | 544 B | PWA web app manifest |
| `project/public/sw.js` | 3,007 B | PWA Service Worker |

## 4. Windows Desktop Wrapper (`project/desktop/` & Launcher) (10 files)

| File Path | Size | Purpose |
| :--- | :--- | :--- |
| `project/create-desktop-shortcut.bat` | 265 B | Batch wrapper invoking `create-shortcut.ps1` |
| `project/create-shortcut.ps1` | 6,920 B | Builds `MusicFlow.exe` and creates Desktop/Start Menu shortcuts |
| `project/desktop/JobObject.cs` | 3,905 B | Win32 Job Object ensuring child processes terminate with desktop window |
| `project/desktop/MainForm.cs` | 21,501 B | WebView2 host, OLED splash, tray icon, and fullscreen handling |
| `project/desktop/MusicFlow.csproj` | 1,252 B | .NET 8 WinForms + WebView2 project file |
| `project/desktop/Program.cs` | 822 B | Single-instance mutex and desktop entry point |
| `project/desktop/ServerManager.cs` | 11,409 B | Node server lifecycle manager and `/api/health` port discovery |
| `project/launch-musicflow.ps1` | 3,679 B | Hidden PowerShell launcher fallback |
| `project/MusicFlowLauncher.cs` | 10,649 B | Fallback C# (.NET Framework) Windows launcher |
| `project/restart-musicflow.bat` | 1,166 B | Windows helper to stop and relaunch MusicFlow |

## 5. Android Thin Client (`project/mobile/android/`) (41 files)

| File Path | Size | Purpose |
| :--- | :--- | :--- |
| `project/mobile/android/app/build.gradle` | 1,298 B | Android thin-client project configuration or Kotlin source |
| `project/mobile/android/app/src/main/AndroidManifest.xml` | 2,175 B | Android thin-client project configuration or Kotlin source |
| `project/mobile/android/app/src/main/java/com/musicflow/mobile/MainActivity.kt` | 31,322 B | Thin-client WebView activity connecting to PC/cloud server |
| `project/mobile/android/app/src/main/java/com/musicflow/mobile/MusicFlowApp.kt` | 1,203 B | Android thin-client project configuration or Kotlin source |
| `project/mobile/android/app/src/main/java/com/musicflow/mobile/PlaybackService.kt` | 9,758 B | Foreground MediaSession service for thin-client Android app |
| `project/mobile/android/app/src/main/res/drawable/bg_chip.xml` | 296 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/drawable/bg_fab.xml` | 255 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/drawable/bg_input.xml` | 296 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/drawable/ic_next.xml` | 344 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/drawable/ic_notification.xml` | 530 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/drawable/ic_offline.xml` | 755 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/drawable/ic_pause.xml` | 339 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/drawable/ic_play.xml` | 322 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/drawable/ic_previous.xml` | 336 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/drawable/ic_settings.xml` | 1,182 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/drawable/splash_background.xml` | 381 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/drawable/splash_logo.png` | 25,096 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/layout/activity_main.xml` | 8,426 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/mipmap-hdpi/ic_launcher.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/mipmap-hdpi/ic_launcher_round.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/mipmap-mdpi/ic_launcher.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/mipmap-mdpi/ic_launcher_round.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/mipmap-xhdpi/ic_launcher.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/mipmap-xhdpi/ic_launcher_round.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/mipmap-xxhdpi/ic_launcher.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/mipmap-xxhdpi/ic_launcher_round.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/values/colors.xml` | 438 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/values/strings.xml` | 1,365 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/values/themes.xml` | 1,014 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/xml/file_paths.xml` | 153 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/app/src/main/res/xml/network_security_config.xml` | 293 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android/build.bat` | 2,221 B | Android thin-client project configuration or Kotlin source |
| `project/mobile/android/build.gradle` | 267 B | Android thin-client project configuration or Kotlin source |
| `project/mobile/android/gradle.properties` | 165 B | Android thin-client project configuration or Kotlin source |
| `project/mobile/android/gradle/wrapper/gradle-wrapper.jar` | 43,504 B | Gradle wrapper runtime/config for reproducible Android builds |
| `project/mobile/android/gradle/wrapper/gradle-wrapper.properties` | 257 B | Gradle wrapper runtime/config for reproducible Android builds |
| `project/mobile/android/gradlew.bat` | 2,559 B | Android thin-client project configuration or Kotlin source |
| `project/mobile/android/README.md` | 523 B | Android thin-client project configuration or Kotlin source |
| `project/mobile/android/settings.gradle` | 477 B | Android thin-client project configuration or Kotlin source |

## 6. Android Standalone APK (`project/mobile/android-apk-lite/`) (53 files)

| File Path | Size | Purpose |
| :--- | :--- | :--- |
| `project/mobile/android-apk-lite/.gitignore` | 158 B | Android standalone APK project configuration or Kotlin source |
| `project/mobile/android-apk-lite/app/build.gradle.kts` | 2,795 B | [SANITIZED] Standalone Android module Gradle config (signing passwords redacted) |
| `project/mobile/android-apk-lite/app/proguard-rules.pro` | 356 B | Android standalone APK project configuration or Kotlin source |
| `project/mobile/android-apk-lite/app/src/main/AndroidManifest.xml` | 3,817 B | Android standalone APK project configuration or Kotlin source |
| `project/mobile/android-apk-lite/app/src/main/assets/public/css/style.css` | 2,47,952 B | Bundled Android APK mirror of `public/` web asset |
| `project/mobile/android-apk-lite/app/src/main/assets/public/icons/icon-192.png` | 5,181 B | Bundled Android APK mirror of `public/` web asset |
| `project/mobile/android-apk-lite/app/src/main/assets/public/icons/icon-512.png` | 25,096 B | Bundled Android APK mirror of `public/` web asset |
| `project/mobile/android-apk-lite/app/src/main/assets/public/icons/musicflow.ico` | 39,656 B | Bundled Android APK mirror of `public/` web asset |
| `project/mobile/android-apk-lite/app/src/main/assets/public/index.html` | 1,34,593 B | Bundled Android APK mirror of `public/` web asset |
| `project/mobile/android-apk-lite/app/src/main/assets/public/js/app.js` | 4,94,283 B | Bundled Android APK mirror of `public/` web asset |
| `project/mobile/android-apk-lite/app/src/main/assets/public/manifest.json` | 544 B | Bundled Android APK mirror of `public/` web asset |
| `project/mobile/android-apk-lite/app/src/main/assets/public/sw.js` | 3,007 B | Bundled Android APK mirror of `public/` web asset |
| `project/mobile/android-apk-lite/app/src/main/java/com/musicflow/player/LocalServer.kt` | 88,599 B | Embedded NanoHTTPD server implementing MusicFlow APIs on-device |
| `project/mobile/android-apk-lite/app/src/main/java/com/musicflow/player/MainActivity.kt` | 63,750 B | Standalone WebView activity with JS bridge, speech recognition, TTS, and download muxing |
| `project/mobile/android-apk-lite/app/src/main/java/com/musicflow/player/MusicFlowApp.kt` | 1,596 B | Android standalone APK project configuration or Kotlin source |
| `project/mobile/android-apk-lite/app/src/main/java/com/musicflow/player/PlaybackService.kt` | 13,653 B | Foreground MediaSession service with WakeLock/WifiLock |
| `project/mobile/android-apk-lite/app/src/main/res/drawable/bg_chip.xml` | 296 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/drawable/bg_fab.xml` | 255 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/drawable/bg_input.xml` | 296 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/drawable/bg_retry_button.xml` | 221 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/drawable/ic_next.xml` | 344 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/drawable/ic_notification.xml` | 530 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/drawable/ic_offline.xml` | 755 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/drawable/ic_pause.xml` | 339 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/drawable/ic_play.xml` | 322 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/drawable/ic_previous.xml` | 336 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/drawable/ic_settings.xml` | 1,182 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/drawable/splash_background.xml` | 381 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/layout/activity_main.xml` | 2,335 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/mipmap-hdpi/ic_launcher.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/mipmap-hdpi/ic_launcher_round.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/mipmap-mdpi/ic_launcher.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/mipmap-mdpi/ic_launcher_round.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/mipmap-xhdpi/ic_launcher.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/mipmap-xhdpi/ic_launcher_round.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/mipmap-xxhdpi/ic_launcher.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/mipmap-xxhdpi/ic_launcher_round.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png` | 5,181 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/values/colors.xml` | 438 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/values/strings.xml` | 196 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/values/themes.xml` | 1,014 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/xml/file_paths.xml` | 353 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/app/src/main/res/xml/network_security_config.xml` | 293 B | Android resource (layout, drawable, mipmap, values, or xml) |
| `project/mobile/android-apk-lite/build.bat` | 3,269 B | Android standalone APK project configuration or Kotlin source |
| `project/mobile/android-apk-lite/build.gradle.kts` | 194 B | Android standalone APK project configuration or Kotlin source |
| `project/mobile/android-apk-lite/gradle.properties` | 261 B | Android standalone APK project configuration or Kotlin source |
| `project/mobile/android-apk-lite/gradle/wrapper/gradle-wrapper.jar` | 43,504 B | Gradle wrapper runtime/config for reproducible Android builds |
| `project/mobile/android-apk-lite/gradle/wrapper/gradle-wrapper.properties` | 250 B | Gradle wrapper runtime/config for reproducible Android builds |
| `project/mobile/android-apk-lite/gradlew.bat` | 2,667 B | Android standalone APK project configuration or Kotlin source |
| `project/mobile/android-apk-lite/keystore.properties` | 263 B | [SANITIZED] Release keystore config (passwords redacted) |
| `project/mobile/android-apk-lite/README.md` | 2,835 B | [SANITIZED] Android module docs (keystore passwords redacted) |
| `project/mobile/android-apk-lite/settings.gradle.kts` | 379 B | Android standalone APK project configuration or Kotlin source |

## 7. Automated Tests & Fixtures (`project/test/`) (19 files)

| File Path | Size | Purpose |
| :--- | :--- | :--- |
| `project/test/api-download.test.sh` | 11,381 B | Automated test suite |
| `project/test/browse-discovery.test.js` | 20,684 B | Automated test suite |
| `project/test/client-download.test.js` | 11,651 B | Automated test suite |
| `project/test/crossfade.test.js` | 19,447 B | Automated test suite |
| `project/test/dom-ids.test.js` | 5,744 B | Automated test suite |
| `project/test/fixtures/fake-yt-dlp.sh` | 2,374 B | Mock `yt-dlp` fixture for offline tests |
| `project/test/fixtures/smart-yt-dlp.sh` | 6,788 B | Mock `yt-dlp` fixture for offline tests |
| `project/test/mutate.js` | 3,244 B | Test helper or mutation-testing data |
| `project/test/mutations.json` | 10,444 B | Test helper or mutation-testing data |
| `project/test/mutations-output.json` | 11,663 B | Test helper or mutation-testing data |
| `project/test/output-device.test.js` | 60,969 B | Automated test suite |
| `project/test/playlist-remove.test.js` | 19,285 B | Automated test suite |
| `project/test/queue-reorder.test.js` | 22,636 B | Automated test suite |
| `project/test/run-all.sh` | 2,548 B | Master test runner executing JS and Bash test suites |
| `project/test/search-suggest.test.js` | 27,549 B | Automated test suite |
| `project/test/ui-features.test.js` | 21,869 B | Automated test suite |
| `project/test/video-download.test.sh` | 11,939 B | Automated test suite |
| `project/test/voice.test.js` | 87,880 B | Automated test suite |
| `project/test/zip.test.js` | 8,509 B | Automated test suite |

## 8. Companion Utility (`project/CircleToSearch/`) (12 files)

| File Path | Size | Purpose |
| :--- | :--- | :--- |
| `project/CircleToSearch/actions.py` | 8,477 B | Python screen-capture / OCR / toolbar module or asset |
| `project/CircleToSearch/assets/icon.png` | 522 B | Python screen-capture / OCR / toolbar module or asset |
| `project/CircleToSearch/capture.py` | 1,863 B | Python screen-capture / OCR / toolbar module or asset |
| `project/CircleToSearch/config.py` | 1,780 B | Python screen-capture / OCR / toolbar module or asset |
| `project/CircleToSearch/main.py` | 9,482 B | Standalone Python hotkey/tray entry point for screen capture & OCR utility |
| `project/CircleToSearch/ocr_engine.py` | 5,823 B | Python screen-capture / OCR / toolbar module or asset |
| `project/CircleToSearch/overlay.py` | 15,674 B | Python screen-capture / OCR / toolbar module or asset |
| `project/CircleToSearch/requirements.txt` | 80 B | Python screen-capture / OCR / toolbar module or asset |
| `project/CircleToSearch/settings.json` | 209 B | Python screen-capture / OCR / toolbar module or asset |
| `project/CircleToSearch/start.bat` | 1,687 B | Python screen-capture / OCR / toolbar module or asset |
| `project/CircleToSearch/toolbar.py` | 8,684 B | Python screen-capture / OCR / toolbar module or asset |
| `project/CircleToSearch/utils.py` | 5,188 B | Python screen-capture / OCR / toolbar module or asset |

## 9. Deployment, CI, Scripts & Project Docs (23 files)

| File Path | Size | Purpose |
| :--- | :--- | :--- |
| `project/.dockerignore` | 192 B | Docker build context exclusions |
| `project/.github/workflows/deploy.yml` | 748 B | GitHub Actions workflow deploying root static site to GitHub Pages |
| `project/.gitignore` | 718 B | Git ignore rules for binaries, caches, and user data |
| `project/API.md` | 8,110 B | Backend HTTP API endpoint reference |
| `project/BUILD_APPS.md` | 3,123 B | Build and connection guide for Android, Desktop, and Cloud |
| `project/CHANGELOG.md` | 5,273 B | Version history and feature/fix changelog |
| `project/CNAME` | 17 B | Custom domain (`musicwalahnar.com`) for GitHub Pages |
| `project/connect-phone.bat` | 1,769 B | Windows helper displaying LAN IP and setting `adb reverse` |
| `project/CONTRIBUTING.md` | 3,961 B | Developer setup, test commands, and coding conventions |
| `project/DEPLOY_GUIDE.md` | 3,616 B | Cloud hosting guide (Render/Railway Docker vs Vercel limitations) |
| `project/Dockerfile` | 1,002 B | Production Node 20 + Python 3 + ffmpeg + yt-dlp container definition |
| `project/GETTING_STARTED.md` | 5,564 B | User and developer quick-start guide |
| `project/gradlew` | 223 B | Root Unix Gradle forwarder to `mobile/android-apk-lite` |
| `project/gradlew.bat` | 167 B | Root Windows Gradle forwarder to `mobile/android-apk-lite` |
| `project/index.html` | 44,655 B | Static GitHub Pages landing/download page (distinct from `public/index.html`) |
| `project/install-apk.bat` | 1,757 B | ADB helper to install `MusicFlow.apk` on Android devices |
| `project/Procfile` | 21 B | Process start command for PaaS hosts |
| `project/railway.json` | 309 B | Railway Docker deployment config |
| `project/README.md` | 5,315 B | Main repository README |
| `project/render.yaml` | 291 B | Render Docker blueprint config |
| `project/start.bat` | 1,478 B | Windows quick-start launcher |
| `project/start.sh` | 2,329 B | macOS/Linux quick-start launcher |
| `project/vercel.json` | 162 B | Vercel routing config (legacy/incomplete for streaming; see `DEPLOY_GUIDE.md`) |

