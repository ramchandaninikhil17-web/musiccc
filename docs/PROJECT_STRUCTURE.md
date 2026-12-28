# PROJECT_STRUCTURE.md — Directory Tree & Folder Guide

This bundle preserves the original repository structure inside `project/`, alongside the AI documentation files at the bundle root.

## Top-Level Bundle Layout

```text
Universal_AI_Website_Bundle/
├── AI_README.md               # Comprehensive verified project overview & runbook
├── AI_INSTRUCTIONS.md         # Rules for any AI analyzing this bundle
├── PROJECT_STRUCTURE.md       # This directory tree and folder reference
├── ARCHITECTURE.md            # Component interactions, data flow & Mermaid diagrams
├── FILE_MANIFEST.md           # Complete categorized index of all included files & redactions
├── EXCLUDED_FILES.md          # Excluded directories/binaries/secrets and rationale
└── project/                   # Original repository source tree (sanitized)
    ├── .env.example           # Generated template of supported server env vars
    ├── .dockerignore          # Docker build context exclusions
    ├── .gitignore             # Git exclusions
    ├── CNAME                  # Custom domain (musicwalahnar.com) for GitHub Pages
    ├── Dockerfile             # Production Node 20 + Python 3 + ffmpeg + yt-dlp image
    ├── Procfile               # Process start command (`web: node server.js`)
    ├── railway.json           # Railway Docker deployment configuration
    ├── render.yaml            # Render Docker web service blueprint
    ├── vercel.json            # Vercel rewrite config (see DEPLOY_GUIDE.md for caveats)
    ├── package.json           # Node manifest (express, cors, ffmpeg-static)
    ├── package-lock.json      # Locked npm dependency tree
    ├── server.js              # Express API server, streaming, downloads, Gemini proxy (3,610 lines)
    ├── prepare-binaries.js    # Build/postinstall yt-dlp downloader & desktop builder
    ├── diagnose-video.js      # CLI diagnostic for YouTube video format/resolution issues
    ├── index.html             # Static GitHub Pages landing/download page (musicwalahnar.com)
    ├── MusicFlowLauncher.cs   # Lightweight .NET Framework C# launcher fallback
    ├── gradlew / gradlew.bat  # Root Gradle wrapper forwarders to mobile/android-apk-lite
    ├── start.bat / start.sh   # Windows / macOS / Linux launch scripts
    ├── restart-musicflow.bat  # Windows process-restart helper
    ├── create-desktop-shortcut.bat / create-shortcut.ps1  # Desktop/Start Menu shortcut & EXE builder
    ├── connect-phone.bat      # Displays LAN IP & configures `adb reverse tcp:3000 tcp:3000`
    ├── install-apk.bat        # Installs MusicFlow.apk onto connected Android device via ADB
    ├── launch-musicflow.ps1   # Hidden PowerShell launcher fallback
    ├── API.md / BUILD_APPS.md / CHANGELOG.md / CONTRIBUTING.md / DEPLOY_GUIDE.md / GETTING_STARTED.md / README.md
    ├── .github/
    │   └── workflows/
    │       └── deploy.yml     # GitHub Actions workflow deploying root static site to GitHub Pages
    ├── lib/
    │   └── zip.js             # Dependency-free stored-mode ZIP writer for playlist downloads
    ├── public/                # Primary Web App & PWA frontend served by Express
    │   ├── index.html         # Single-Page Application HTML shell (8 views + modals/orb/player)
    │   ├── manifest.json      # PWA web manifest
    │   ├── sw.js              # Service worker (app-shell cache + API SWR + stream bypass)
    │   ├── css/
    │   │   └── style.css      # Complete OLED/Glassmorphic design system & responsive styles
    │   ├── js/
    │   │   └── app.js         # Complete frontend logic (12,135 lines)
    │   └── icons/             # App icons (icon-192.png, icon-512.png, musicflow.ico)
    ├── desktop/               # Windows .NET 8 WebView2 Desktop Wrapper
    │   ├── MusicFlow.csproj   # .NET 8 WinForms + WebView2 project file
    │   ├── Program.cs         # Single-instance mutex & WinForms entry point
    │   ├── MainForm.cs        # WebView2 host, OLED splash, tray icon, fullscreen & reload
    │   ├── ServerManager.cs   # Discovers/spawns Node server (ports 3000-3010) & health polling
    │   └── JobObject.cs       # Win32 Job Object ensuring Node/yt-dlp exit on app close
    ├── mobile/
    │   ├── android/           # Thin-client Android WebView app (`com.musicflow.mobile`)
    │   │   ├── build.gradle / settings.gradle / gradle.properties / build.bat / gradlew.bat / README.md
    │   │   ├── gradle/wrapper/
    │   │   └── app/
    │   │       ├── build.gradle
    │   │       └── src/main/
    │   │           ├── AndroidManifest.xml
    │   │           ├── java/com/musicflow/mobile/  # MainActivity.kt, MusicFlowApp.kt, PlaybackService.kt
    │   │           └── res/                        # Layouts, drawables, mipmaps, values, xml
    │   └── android-apk-lite/  # Standalone Android APK (`com.musicflow.player`)
    │       ├── build.gradle.kts / settings.gradle.kts / gradle.properties / build.bat / gradlew.bat
    │       ├── keystore.properties  # [SANITIZED] Release signing config
    │       ├── README.md            # [SANITIZED] Build notes (note: describes Compose/Room, code uses NanoHTTPD+WebView)
    │       ├── gradle/wrapper/
    │       └── app/
    │           ├── build.gradle.kts     # [SANITIZED] App Gradle build & signing config
    │           ├── proguard-rules.pro   # R8/ProGuard keep rules
    │           └── src/main/
    │               ├── AndroidManifest.xml
    │               ├── assets/public/   # Bundled mirror of `public/` served by LocalServer.kt
    │               ├── java/com/musicflow/player/  # LocalServer.kt, MainActivity.kt, MusicFlowApp.kt, PlaybackService.kt
    │               └── res/                        # Layouts, drawables, mipmaps, values, values-night, xml
    ├── test/                  # Automated unit, static-wiring, logic, and E2E tests
    │   ├── run-all.sh         # Master test runner (runs JS + bash suites in isolated /tmp copy)
    │   ├── *.test.js          # 10 Node assert-based test suites
    │   ├── *.test.sh          # 2 Bash E2E download test suites
    │   ├── mutate.js / mutations.json / mutations-output.json  # Mutation-testing helper & fixtures
    │   └── fixtures/          # fake-yt-dlp.sh, smart-yt-dlp.sh
    └── CircleToSearch/        # Standalone Python Windows screen-capture & OCR/Lens overlay utility
        ├── main.py / overlay.py / capture.py / ocr_engine.py / toolbar.py / actions.py / config.py / utils.py
        ├── settings.json / requirements.txt / start.bat
        └── assets/icon.png
```

## Important Folder Ownership Summary

- **`project/public/`**: Authoritative source for the web player UI, styles, PWA manifest, and client-side JS.
- **`project/server.js` + `project/lib/`**: Authoritative Node.js/Express backend for streaming, searching, downloading, ZIP packaging, Gemini proxying, and JSON persistence.
- **`project/desktop/`**: Native Windows desktop shell wrapping `server.js` + `public/` in WebView2.
- **`project/mobile/android/`**: Companion Android client that connects to a running PC/cloud `server.js` instance.
- **`project/mobile/android-apk-lite/`**: Self-contained Android APK embedding `assets/public/` + an on-device Kotlin `NanoHTTPD` backend (`LocalServer.kt`).
- **`project/test/`**: Offline test suite verifying UI DOM wiring, ZIP creation, player logic, and server download endpoints.
- **`project/CircleToSearch/`**: Independent Python desktop utility residing in the same repo.
