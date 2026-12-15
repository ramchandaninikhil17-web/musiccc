# 04 — Android (android-apk-lite) fix prompt
```
Work only in project/mobile/android-apk-lite/. Read AUDIT_REPORT.md first (I already changed: loopback-only server, navigation
guard, permission origin check, update-source allow-list, manifest/network config, FileProvider root, signing, ProGuard).
FIRST: verify those edits compile (`gradlew assembleDebug`) and fix any compile error without weakening the security intent.

1. Build: add the missing `gradlew` shell script, upgrade AGP/Gradle/Kotlin to current stable, targetSdk/compileSdk to the
   current Play requirement, add a Gradle task `syncWebAssets` that copies ../../public (excluding *.apk) into assets before
   every build so the web copy can never drift. Remove unused dependencies (check Media3, palette) with evidence.
   Put version in one place (project/version.json) and read it in build.gradle.kts.
2. Runtime: request POST_NOTIFICATIONS and RECORD_AUDIO at the moment of use with a rationale; handle denial gracefully.
   Foreground service: correct type, notification channel, audio focus (duck/pause on calls), headset unplug, Bluetooth
   controls, resume after process death, WakeLock/WifiLock released in every path (check PlaybackService onTaskRemoved/onDestroy).
3. WebView: remove allowFileAccess/mixed-content-allow unless proven needed, implement onJsConfirm/onJsAlert, handle back
   button/history, onRenderProcessGone (recreate WebView), keep screen state on rotation (configChanges already set — verify),
   keep the splash short, offline screen with retry.
4. LocalServer.kt: audit every route against server.js for parity (list differences), bound all caches, timeouts on every OkHttp
   call, close every response body, never log URLs with tokens, validate every path param, protect against path traversal in
   serveStaticFile, and make /api/user-data omit/ignore geminiApiKey (store the key in EncryptedSharedPreferences).
5. 1-click update: verify the FileProvider flow end to end on Android 8, 11, 13, 14 (emulators), show progress, verify SHA-256
   published next to the APK before launching the installer.
6. Release: R8 on, signed via env vars (KEYSTORE_PASSWORD, KEY_PASSWORD, KEY_ALIAS), output
   apk-output/MusicFlow-<version>.apk + .sha256, and a BUILD_REPORT.md. Test the RELEASE apk (not just debug) with the smoke list:
   cold start, search, play, background 10 min, screen off, lock-screen controls, download mp3, playlist zip, lyrics, mic
   command, offline start, rotate, update flow.
Never commit keystores or passwords. Do not run adb install on a real device without telling me first.
```
