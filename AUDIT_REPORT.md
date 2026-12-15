# MusicFlow — Audit Report (round 1)

How this was made: I read the docs, then the real source (`server.js`, `public/js/app.js` start, `sw.js`,
Android `MainActivity.kt` / `LocalServer.kt` / manifest / Gradle, desktop `ServerManager.cs` / `MainForm.cs`),
ran `node --check` on every JS file, ran the 10 Node test suites, and booted the fixed server to test fixes with real HTTP calls.

**Not done (be aware):** I could not compile Kotlin/Gradle or the .NET project here, I did not run the UI in a browser,
and I could not test against live YouTube. Everything marked "untested" below needs a build on your machine.

Legend: ✅ FIXED in this zip · 🟡 NEEDS YOUR DECISION · 🔴 TODO (give to Antigravity) · ✔ verified by running · ⚠ untested (no compiler here)

---
## P0 — Security / data exposure
| ID | Where | Problem (confirmed from code) | Status |
|---|---|---|---|
| S1 | `server.js` | `cors()` = every website may read your API. Server binds `0.0.0.0`, no auth. Any page you open could `fetch('http://localhost:3000/api/user-data')`. DNS-rebinding also possible. | ✅ origin allow-list + Host guard ✔ (tested: evil Host → 421, evil Origin → no CORS header). 🟡 Anyone on your Wi-Fi can still call the API (no login). |
| S2 | `server.js`, `app.js` | Gemini API key was synced to `data/userData.json` and **returned by `GET /api/user-data`**. | ✅ key now device-local; server strips + scrubs it ✔. **Rotate your Gemini key if old `userData.json`/`data/archives` were ever shared.** |
| S3 | `.gitignore` | `data/` (history + key), `*.jks`, `keystore.properties` were NOT ignored. Repo has a public site (CNAME + Pages deploy) → may be public. EXCLUDED_FILES says old files held real keystore passwords. | ✅ ignore rules added. 🔴 Check `git log` for committed `release-key.jks` / passwords / `userData.json`; if found, rotate the keystore password & purge history (BFG). |
| S4 | Android `LocalServer.kt` | Embedded server was `NanoHTTPD(port)` = all interfaces + `Access-Control-Allow-Origin: *`. Other phones on the Wi-Fi could read/modify app data. | ✅ now `127.0.0.1` only ⚠ |
| S5 | Android `MainActivity.kt` | URL guard used `startsWith("http://127.0.0.1")` → `http://127.0.0.1.evil.com` got the JS bridge. | ✅ parsed host+port check ⚠ |
| S6 | Android `MainActivity.kt` | WebView auto-granted mic/etc. to **any** origin. | ✅ only localhost origin ⚠ |
| S7 | Android `installAppUpdate()` | Downloaded an APK from **any URL over plain HTTP** and launched the installer. | ✅ allow-list (local server or `https://musicwalahnar.com`), no https→http redirects ⚠ |
| S8 | Android manifest/network config | `allowBackup=true`, cleartext everywhere, user-installed CAs trusted. | ✅ backup off, cleartext only for 127.0.0.1/localhost, system CAs only ⚠ |
| S9 | Desktop `MainForm.cs` | WebView2 DevTools enabled in release. | ✅ Debug builds only ⚠ |
| S10 | `server.js` | `POST /api/update-ytdlp` public, unlimited (downloads a binary). | ✅ single-flight + 60 s cooldown ✔ |
| S11 | `server.js` yt-dlp args | `--no-check-certificates` contradicts the code comment "TLS verification stays ON". | 🟡 Remove it, test real downloads on your network (I can't test YouTube). |

## P1 — Real bugs
| ID | Where | Problem | Status |
|---|---|---|---|
| B1 | `sw.js` | Every same-origin `/api/*` call (user-data, check-update, network-info, health, lyrics…) was cache-first → **stale data forever**. | ✅ |
| B2 | `sw.js` | Precache URLs had `?v=3.5` but page requests have none → precache never matched. Cache-first + background refresh also means users see new JS one visit late. | ✅ URLs fixed · 🔴 add real versioned asset URLs / "update available" toast |
| B3 | 9 places | Version drift: package 3.0.0, csproj 3.5.0, server banner v3.0, client 3.5.0, Kotlin 3.5.0, server 4.0.0, manifest/title 4.0. | ✅ all → 4.0.0-OLEDPro (code 400) · 🔴 single `version.json` source |
| B4 | `app.js`, `server.js`, `LocalServer.kt` | Update check always said "update available" (hard-coded old client version, `hasUpdate` ignored, string `!=`). | ✅ numeric compare ✔ |
| B5 | `server.js` `/api/network-info` | Reported `PORT` not the bound port (breaks phone pairing when 3000 busy); `PORT` env wrongly counted as "cloud"; `cloudUrl` = `https://127.0.0.1…` locally. | ✅ ✔ |
| B6 | Android `file_paths.xml` | Update APK is saved in `getExternalFilesDir(DOWNLOADS)` but no FileProvider root covered it → `getUriForFile` throws, 1-click update could never start. Also `REQUEST_INSTALL_PACKAGES` missing. | ✅ ⚠ |
| B7 | `app/build.gradle.kts` | Release signing fell back to literal `<REDACTED_…>` passwords. | ✅ env-only; unsigned if absent ⚠ |
| B8 | `proguard-rules.pro` | `isMinifyEnabled=true` with no Gson/OkHttp/NanoHTTPD rules → release APK can crash though debug works. | ✅ rules added ⚠ **test the release APK** |
| B9 | `build.bat` | Hard-coded `C:\Users\ramch\…`; only copied 3 of the web files (not `sw.js`, manifest, icons); LF-only line endings (cmd.exe `goto :label` can misbehave). | ✅ all `.bat/.ps1` → CRLF |
| B10 | `test/` | **5 of 10 suites fail** (see list below). Tests and code disagree, so CI can't protect you. | 🔴 |
| B11 | whole repo | Mixed CRLF/LF/BOM (`app.js`+CSS CRLF, `server.js` LF, `index.html` BOM). | ✅ `.gitattributes` added · run `git add --renormalize .` |

Failing suites (baseline before my changes, unchanged): `ui-features`, `crossfade`, `search-suggest`, `voice`, `output-device`.
Likely stale tests, not code bugs: crossfade allowed range is 0–10 in code/markup/release notes but tests expect 0–3; suggestion debounce is 150 ms in code, test expects 300; `output-device` looks for `OutputDeviceManager` but the code is `AudioOutputManager`. `voice` parsing ("play", "shuffle my liked songs") and `ui-features` `pruneOrphans()` re-render may be real regressions — decide per test.

## P2 — Structure / logic
| ID | Problem | Status |
|---|---|---|
| M1 | `app.js` is one 12,135-line, 494 KB file; `style.css` 8,775 lines / 248 KB / 766 `!important`; no minify → slow first paint on phones | 🔴 split into modules + build step |
| M2 | Two backends to keep identical: `server.js` (3.6k lines) and `LocalServer.kt` (88 KB). Root cause of "works on web, breaks in APK". | 🟡 decide long-term |
| M3 | Web files duplicated into the APK by hand (now identical, but only by luck) | 🔴 Gradle task copies `public/` at build |
| M4 | Two Android apps (`android/` thin client + `android-apk-lite/`); lite README describes Compose/Room that isn't in the code; Media3 deps declared but apparently unused (APK size) | 🟡 retire one, 🔴 prune deps |
| M5 | Desktop EXE needs Node.js **and** .NET 8 installed and runs `npm install` on first launch; 3 different launchers (`desktop/`, `MusicFlowLauncher.cs`, `launch-musicflow.ps1`). Not a one-click EXE. | 🔴 see `prompts/08` |
| M6 | Server writes `data/` next to the program → fails when installed in `C:\Program Files` | 🔴 use `%LOCALAPPDATA%\MusicFlow` |
| M7 | `uncaughtException` handler swallows everything; many empty `catch { }` in C# and JS | 🔴 |
| M8 | One global `userData.json` for every client; likes/playlists merge is union-only so deletions on one device can come back from another | 🟡 |
| M9 | `targetSdk 34` (Play Store now requires newer for updates — check current policy). `gradlew` shell script missing in `android-apk-lite`. | 🔴 |
| M10 | Relies on yt-dlp + public Invidious instances: breaks often and can't ship on Play Store | 🟡 accept as risk, keep self-update |

## P3 — UI/UX (static checks only — I did not run the UI)
- 324 `<button>`s but only 20 `aria-label`s → icon-only buttons probably unlabeled for screen readers.
- Only 1 `prefers-reduced-motion` rule and 2 `:focus-visible` rules for a heavily animated "120 FPS" UI.
- Inter font comes from Google Fonts → missing offline (APK/PWA). Bundle it.
- 77 `innerHTML` writes (54 `esc()` calls) → audit each for unescaped API/YouTube titles (XSS).
- 5 blocking `confirm()` calls (check `onJsConfirm` in the Android WebChromeClient).
- 9 `setInterval`, 327 `addEventListener` vs 14 `removeEventListener` → possible leaks on long sessions.
- Everything beyond this needs a real run: use `prompts/03_FRONTEND_UIUX.md`.
