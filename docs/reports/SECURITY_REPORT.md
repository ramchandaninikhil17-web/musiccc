# MusicFlow v4.0.0-OLEDPro — Security Report

**Date:** 2026-12-18

---

## Verified Security Controls

| Control | Location | Status | Verification |
|---|---|---|---|
| Host-header DNS-rebinding guard (`421`) | `lib/middleware/security.js`, `server.js` | Active | Live test: `evil.example.com` → `421`, `8.8.8.8:3000` → `421` |
| Strict CORS origin allow-list | `lib/middleware/security.js` | Active | Live test: `https://evil.example.com` → no `Access-Control-Allow-Origin` header |
| SSRF protection (`https:` only + DNS private IP blocking) | `lib/middleware/security.js`, `lib/routes/media.js` | Active | Verified in source & `test/security.test.js` |
| TLS verification enabled by default | `lib/config.js` | Active | `--no-check-certificates` disabled unless `MUSICFLOW_INSECURE_TLS=1` |
| `geminiApiKey` stripped/scrubbed on read, write, archive | `lib/store/userData.js`, `LocalServer.kt` | Active | Live test: POSTed key not returned by GET `/api/user-data` |
| Prototype-pollution key sanitization (`__proto__`, `constructor`, `prototype`) | `lib/store/userData.js` | Active | Live test: `__proto__.polluted` blocked |
| Gemini API key sent via `x-goog-api-key` header (not URL query string) | `lib/services/gemini.js`, `public/js/app.js` | **Fixed in this pass** | Verified in source; no `?key=` in `public/js/app.js` |
| Malformed JSON error handling (`400` JSON, `413` payload cap) | `server.js` | Active | Live test: `{invalid json` → `400` JSON |
| DOM XSS escaping (`esc()`, `escId()`, `thumb()`) | `public/js/app.js` | Active | `test/xss.test.js` (`11/11` passed) + scan of `.innerHTML` writes |
| YouTube ID validation on `/api/stream`, `/api/download`, `/api/diagnose*` | `lib/routes/media.js` | Active | Live test: invalid IDs rejected (`400`/`404`) |
| Android `LocalServer.kt` loopback-only binding, Host guard `421`, strict same-port CORS | `LocalServer.kt` | **Tightened in this pass** | Exact `port == serverPort` enforced; `jsonError()` uses Gson escaping |
| Android `LocalServer.kt` static file path traversal check | `LocalServer.kt` | Active | Rejects `\u0000` and `..` segments; returns `404` for unknown `/api/*` |
| Android `MainActivity.kt` WebView hardening | `MainActivity.kt` | Active | `allowFileAccess=false`, `MIXED_CONTENT_NEVER_ALLOW`, `RECEIVER_NOT_EXPORTED`, `followRedirects(false)` on update install |
| Android Manifest hardening | `AndroidManifest.xml`, `network_security_config.xml` | Active | `allowBackup=false`, `usesCleartextTraffic=false`, system CAs only |
| Windows WebView2 DevTools disabled in Release | `desktop/MainForm.cs` | Active | `#if DEBUG` guard verified |
| Windows Desktop binds `127.0.0.1` by default | `desktop/ServerManager.cs` | Active | Opt-in tray toggle for LAN Wi-Fi (`0.0.0.0`) |

---

## Remaining Security Considerations

1. **Signing Keystore Hygiene (External / User Action Required)**: Local files `mobile/android-apk-lite/release-key.jks` and `mobile/android-apk-lite/keystore.properties` exist on disk (ignored by `.gitignore` and NOT read, printed, or bundled by this mission). Earlier audit notes indicate historical commits prior to `77bea92` may contain sensitive files in Git history; rotate credentials and scrub Git history with `git filter-repo` or BFG if the repository has ever been shared or made public.
2. **LAN Mode Authentication**: When a user enables Wi-Fi access (`0.0.0.0`), the backend API is accessible on the local network without login unless `MUSICFLOW_PIN` is set (note: the web UI does not yet include an interactive PIN entry prompt).
3. **PC-Connected Android Release Signing**: `mobile/android/app/build.gradle` configures `release` with `signingConfigs.debug`. Do not distribute a debug-signed APK as a production release.
4. **No Automated DAST / Penetration Test**: Verification was performed via unit tests, static source audit, Android lint, and local HTTP smoke tests against `127.0.0.1`.
