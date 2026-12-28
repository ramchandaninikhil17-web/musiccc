# MusicFlow Standalone Android App (`com.musicflow.player`)

This is the standalone Android APK project for **MusicFlow** (`v4.0.0-OLEDPro`, `versionCode 400`).

> **Note:** Earlier versions of this README described a Jetpack Compose / Room / WorkManager rewrite. The actual Kotlin source code in `app/src/main/java/com/musicflow/player/` uses:
> - **Embedded HTTP server:** NanoHTTPD (`LocalServer.kt`) bound to `127.0.0.1`
> - **UI:** Bundled web frontend (`public/` synced automatically into `app/src/main/assets/public/` by the Gradle `syncWebAssets` task before `preBuild`) rendered inside Android `WebView` (`MainActivity.kt`)
> - **Background playback:** Foreground `PlaybackService.kt` with `MediaSessionCompat`, `AudioFocus`, `ACTION_AUDIO_BECOMING_NOISY`, `WakeLock`, and `WifiLock`
> - **Networking & JSON:** OkHttp `4.12.0` + Gson `2.11.0` + AndroidX Palette `1.0.0`
> - **Offline downloads:** `DownloadEngine.kt` with MediaStore (Android 10+) and app-private storage
> - **Stream resilience:** `HyperStreamEngine.kt`, `StreamHealth.kt`, `SecurityPolicy.kt`

---

## Prerequisites

- **JDK 21 LTS** (or JDK 17)
- **Android SDK** (`compileSdk 35`, `minSdk 24`, `targetSdk 35`)

## Build Commands

From the repository root (using the forwarder) or inside `mobile/android-apk-lite`:

```bash
# Run JVM unit tests
./gradlew testDebugUnitTest

# Run lint checks
./gradlew lintDebug

# Build debug APK
./gradlew assembleDebug

# Build release APK (requires signing env vars below for a signed APK)
./gradlew assembleRelease

# Build release App Bundle (AAB)
./gradlew bundleRelease
```

On Windows, you can also run `mobile\android-apk-lite\build.bat debug` or `build.bat release`.

## Release Signing (Environment Variables Only)

Never hardcode keystore passwords in `build.gradle.kts`, `README.md`, or commit `keystore.properties` / `*.jks` files.

Set these environment variables before running a signed release build:

```bash
export KEYSTORE_PASSWORD="your-keystore-password"
export KEY_ALIAS="musicflow"
export KEY_PASSWORD="your-key-password"
```

Place your keystore file locally at `mobile/android-apk-lite/release-key.jks` (git-ignored). If `KEYSTORE_PASSWORD` is unset, Gradle builds an **unsigned** release APK.

## Install via ADB

```bash
adb install -r mobile/android-apk-lite/app/build/outputs/apk/debug/app-debug.apk
```
