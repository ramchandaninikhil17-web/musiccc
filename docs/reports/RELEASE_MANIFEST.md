# MusicFlow v4.0.0-OLEDPro — Release Manifest

**Generated:** 2026-12-18  
**Base Commit:** `f52fcb9` (+ working-tree fixes across 13 files)

---

## Android Deliverables (`release/android/`)

| File | Bytes | SHA-256 | Signing Status |
|---|---:|---|---|
| `MusicFlow-Standalone-v4.0.0-debug.apk` | 4,940,820 | `CE92FDA929578B605DF0FFC3D7B1A1440B8402AFE45D207C681B64F2EE0AC68A` | Debug-signed (`com.musicflow.player`, v4.0.0-OLEDPro / 400) |
| `MusicFlow-Standalone-v4.0.0-release-unsigned.apk` | 1,428,689 | `F118E2AACFA46EC536F0DCD8A72AFB9E0F4047C10E4FC349E9034939260B2A5C` | **Unsigned** (R8 minified + shrunk; sign before install) |
| `MusicFlow-PCClient-v3.0-debug.apk` | 3,559,437 | `636EEF0BB1E27CBD06EA0E968283154C32F590F9C26670B21AAE11894F3277D2` | Debug-signed (`com.musicflow.mobile`, v3.0 / 1) |
| `MusicFlow-PCClient-v3.0-release-debugsigned.apk` | 2,812,664 | `B8C30DB63EA4E6F8A7092F975BBEBEDD99F96FBDD0295263AD70CC6E0BDD2533` | Debug-signed (per `mobile/android/app/build.gradle`) |

## Windows Deliverables (`release/windows/`)

| File / Folder | Bytes | SHA-256 | Notes |
|---|---:|---|---|
| `MusicFlow.exe` | 162,827,727 | `663DCFCBDFF77A53B7750997F5A12759B8A297B75352CD6D0B42C83DF269BE78` | Self-contained .NET 8 `win-x64` single-file EXE (requires adjacent portable files) |
| `MusicFlow-v4.0.0-Windows-x64-Portable.zip` | 154,962,294 | `2294BDAAC580B8BB529F3D245DE26F28200B36A9F41E0DE47653F7AB453701DE` | Complete portable package (`879` entries, `349.1 MB` extracted) |
| `portable/` | ~366 MB (349.1 MiB) | — | Extracted portable runtime (`MusicFlow.exe`, `node.exe`, `yt-dlp.exe`, `ffmpeg.exe`, `server.js`, `lib/`, `public/`, `node_modules/`, `version.json`, `package.json`, `README-PORTABLE.txt`) |

## Reports (`release/reports/`)

- `FINAL_ENGINEERING_REPORT.md`
- `SECURITY_REPORT.md`
- `TEST_RESULTS.md`
- `BUILD_REPORT.md`
- `KNOWN_LIMITATIONS.md`
- `RELEASE_MANIFEST.md`
