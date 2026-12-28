# MusicFlow v4.0.0-OLEDPro — Build Report

**Date:** 2026-12-18

---

## 1. Android Standalone (`mobile/android-apk-lite/`)
- **Package ID:** `com.musicflow.player`
- **Version:** `4.0.0-OLEDPro` (`versionCode 400`)
- **SDK:** `minSdk 24`, `compileSdk 35`, `targetSdk 35`
- **Toolchain:** JDK `21.0.12.1`, Android SDK (`C:\Users\ramch\AppData\Local\Android\Sdk`)
- **Command:** `.\gradlew.bat lintDebug testDebugUnitTest assembleDebug assembleRelease --no-daemon`
- **Status:** **BUILD SUCCESSFUL** (4m 38s, 97 tasks)
- **Web Asset Sync:** `syncWebAssets` ran automatically before `preBuild`, syncing `public/` → `src/main/assets/public/`.
- **Artifacts:**
  - `release/android/MusicFlow-Standalone-v4.0.0-debug.apk` — `4,940,820` bytes (debug-signed)
  - `release/android/MusicFlow-Standalone-v4.0.0-release-unsigned.apk` — `1,428,689` bytes (R8 minified + resource shrunk, **unsigned** because `KEYSTORE_PASSWORD` environment variable was not set)

## 2. Android PC-Connected Client (`mobile/android/`)
- **Package ID:** `com.musicflow.mobile`
- **Version:** `3.0` (`versionCode 1`)
- **SDK:** `minSdk 24`, `compileSdk 34`, `targetSdk 34`
- **Command:** `.\gradlew.bat assembleDebug assembleRelease --no-daemon`
- **Status:** **BUILD SUCCESSFUL** (5m 04s, 84 tasks)
- **Artifacts:**
  - `release/android/MusicFlow-PCClient-v3.0-debug.apk` — `3,559,437` bytes (debug-signed)
  - `release/android/MusicFlow-PCClient-v3.0-release-debugsigned.apk` — `2,812,664` bytes (**signed with debug key** per `mobile/android/app/build.gradle`; NOT production-signed)

## 3. Windows Desktop (`desktop/`)
- **Project:** `desktop/MusicFlow.csproj` (`net8.0-windows`, WinForms + WebView2 `1.0.2903.40`)
- **Version:** `4.0.0`
- **Command:** `dotnet publish desktop\MusicFlow.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -o release\windows\portable`
- **Status:** **SUCCEEDED** (0 warnings, 0 errors, 17s)
- **Portable Bundle Contents (`release/windows/portable/`, `349.1 MB` after removing duplicate `node_modules/ffmpeg-static/ffmpeg.exe`):**
  - `MusicFlow.exe` (`162,827,727` bytes — self-contained .NET 8 single-file executable)
  - `node.exe` (`91,380,224` bytes)
  - `ffmpeg.exe` (`82,797,568` bytes — `6.1.1-essentials_build`)
  - `yt-dlp.exe` (`23,676,803` bytes — `2026.12.12`)
  - `server.js`, `version.json`, `package.json`, `package-lock.json`, `README-PORTABLE.txt`
  - `lib/`, `public/` (excluding duplicate `MusicFlow.apk`), `node_modules/`
- **Artifacts:**
  - `release/windows/MusicFlow.exe` — `162,827,727` bytes (requires adjacent portable files)
  - `release/windows/MusicFlow-v4.0.0-Windows-x64-Portable.zip` — `154,962,294` bytes (`879` entries)

## 4. Installer Status
- Inno Setup (`iscc`), NSIS (`makensis`), and WiX (`wix`/`candle`) are **not installed** in this environment, so a `.exe` setup installer could not be compiled.
- The existing Inno Setup script [`desktop/installer/MusicFlow.iss`](file:///c:/Users/ramch/Downloads/prooo/musiccc/desktop/installer/MusicFlow.iss) remains ready for compiling on a machine with Inno Setup 6 installed.
