# 07 — FINAL "perfect APK" prompt (DRAFT — send me your updated zip and I will tailor it)
```
You are releasing MusicFlow Lite for Android as a production-grade, sideloadable APK.
Pre-conditions: prompts 01-04 are done, all tests green, `gradlew assembleDebug` passes.

Do, in order, and stop to report after each step:
1. `gradlew clean lintRelease testReleaseUnitTest` — fix every error and every lint warning you can justify fixing; list the rest.
2. Verify permissions list is minimal (remove any not used) and each has a runtime rationale in the UI.
3. Build release with R8 + resource shrinking, signed from env vars. If KEYSTORE_PASSWORD is missing, STOP and ask me — never create a
   keystore yourself or hard-code secrets.
4. Run the RELEASE apk on emulators API 24, 29, 34 and (if I plug it in and say yes) a real device: run the full smoke list
   from prompt 04 and attach logcat for crashes/ANRs/StrictMode violations/leaked connections.
5. Measure: APK size, cold-start time, memory after 30 min playback, battery drain notes. Compare with debug.
6. Produce: apk-output/MusicFlow-<version>.apk, .sha256, BUILD_REPORT.md (what was tested, device/API matrix, known issues),
   CHANGELOG entry, and the update manifest the server's /api/check-update reads.
7. Final checklist (tick each with evidence): no cleartext off-device, no exported components except launcher, backup off,
   no debuggable flag, no secrets in APK (`apkanalyzer`/`strings` check), WebView debugging off, 1-click update works from N-1.
```
