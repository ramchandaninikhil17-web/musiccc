# EXCLUDED_FILES.md — Excluded Paths & Security Rationale

The following files and directories from the original repository (`musiccc`) were intentionally excluded from `Universal_AI_Website_Bundle.zip`. None of these are required to understand, audit, or develop the source code.

## 1. Dependencies, Caches & Build Artifacts

| Excluded Path / Pattern | Category | Reason for Exclusion |
| :--- | :--- | :--- |
| `node_modules/` | Dependencies | Installed from `package.json` / `package-lock.json` via `npm install` (1,019 items). |
| `.git/` | VCS History | Git object database and history (1,430 items); not needed for source analysis. |
| `.idea/` | IDE Settings | JetBrains / Android Studio local workspace caches (`workspace.xml`, `deviceStreaming.xml`, etc.). |
| `desktop/bin/`, `desktop/obj/`, `desktop/out/` | .NET Build Outputs | Compiled DLLs, intermediate NuGet/MSBuild caches, and `MusicFlow.exe` build outputs regenerated via `dotnet publish`. |
| `mobile/android/.gradle/`, `mobile/android/build/`, `mobile/android/app/build/` | Gradle Caches & Outputs | Generated Gradle state and compiled Android intermediates. |
| `mobile/android-apk-lite/.gradle/`, `mobile/android-apk-lite/build/`, `mobile/android-apk-lite/app/build/` | Gradle Caches & Outputs | Generated Gradle state, Kotlin compiler caches, and compiled APK intermediates. |
| `CircleToSearch/__pycache__/` | Python Cache | Compiled `.pyc` bytecode files generated at runtime. |
| `temp_downloads/` | Temp Directory | Runtime scratch folder used by `server.js` for playlist ZIP jobs. |

## 2. Large Binaries & Generated Release Packages

| Excluded Path / Pattern | Approximate Size / Count | Reason for Exclusion |
| :--- | :--- | :--- |
| `yt-dlp.exe`, `yt-dlp.exe.new-1796045697581` | ~47.2 MB (2 files) | External `yt-dlp` binary & update artifact; auto-downloaded by `prepare-binaries.js` / `server.js`. |
| `MusicFlow.exe` (root) | ~1.35 MB | Compiled Windows desktop executable; rebuilt from `desktop/` or `MusicFlowLauncher.cs`. |
| `MusicFlow.apk`, `public/MusicFlow.apk`, `app/release/`, `mobile/android-apk-lite/MusicFlow.apk`, `mobile/android-apk-lite/apk-output/`, `mobile/android-apk-lite/app/release/` | ~36 MB across compiled `.apk` / `.aab` files | Prebuilt Android APK and AAB packages; source and Gradle scripts to build them are included. |
| `test.mp3` | ~6.3 MB | Scratch audio file from manual download testing (also listed in `.gitignore`). |

## 3. Private User Data, Local Environment & Signing Secrets

| Excluded Path | Category | Reason for Exclusion |
| :--- | :--- | :--- |
| `data/userData.json` | Personal User Data | Contains user listening history, search history, playlists, local audio device name, daily diary, and `geminiApiKey` field. |
| `data/archives/session_*.json` (21 files) | Personal Session Snapshots | Archived snapshots of `userData.json`. |
| `mobile/android-apk-lite/release-key.jks` | Private Signing Keystore | Binary Java Keystore containing the Android release signing private key. |
| `mobile/android/local.properties`, `mobile/android-apk-lite/local.properties` | Machine-Specific Config | Auto-generated Android Studio files containing local filesystem SDK paths (git-ignored). |

## 4. Note on Sanitized Files

Instead of excluding build/config files that contained hardcoded keystore passwords, sanitized copies with placeholder tokens were included in `project/`:
- `project/mobile/android-apk-lite/keystore.properties`
- `project/mobile/android-apk-lite/app/build.gradle.kts`
- `project/mobile/android-apk-lite/README.md`

See `FILE_MANIFEST.md` for details on all included files and redactions.
