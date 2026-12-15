# AI_INSTRUCTIONS.md — Guidelines for Analyzing This Codebase

Welcome. You are inspecting the **Universal AI Website Bundle** for **MusicFlow** (`musiccc`). Follow these rules strictly when auditing, debugging, refactoring, or proposing features:

1. **Read `AI_README.md` first** to understand the project's purpose, multi-platform scope (Web/Node, Windows WebView2 Desktop, Android Thin Client, Android Standalone APK, and `CircleToSearch`), and verified limitations.
2. **Inspect `PROJECT_STRUCTURE.md`** to locate where each layer lives under `project/`.
3. **Understand `ARCHITECTURE.md`** to trace data flow across the SPA frontend, Express API (`server.js`), Android embedded `LocalServer.kt`, `yt-dlp`/`ffmpeg` pipelines, and JSON/`localStorage`/`SharedPreferences` persistence.
4. **Inspect the actual source files before making suggestions.** Do not rely solely on READMEs—for example, `project/mobile/android-apk-lite/README.md` differs from the actual `LocalServer.kt`/`MainActivity.kt` implementation.
5. **Never assume missing functionality exists.** This project uses vanilla JS (no React/Vue/Vite/TypeScript), JSON file persistence (no SQL/ORM/Redis), and no user authentication system. Verify what is present in `project/package.json`, `project/server.js`, and `project/public/js/app.js`.
6. **Do not invent APIs, routes, or database features.** Every backend route is explicitly defined in `project/server.js` (and mirrored/adapted in `project/mobile/android-apk-lite/app/src/main/java/com/musicflow/player/LocalServer.kt`).
7. **Preserve existing working functionality when proposing improvements.** Keep `public/index.html` DOM IDs aligned with `public/js/app.js` (verified by `test/dom-ids.test.js`), keep `yt-dlp` default client behavior (do not re-introduce restricted `player_client` overrides noted in `server.js` and `test/video-download.test.sh`), and preserve `lib/zip.js` dependency-free operation.
8. **Clearly distinguish confirmed bugs from suspected problems.** Cite the exact code behavior you read when flagging a bug, and mark anything inferred or unexecuted as suspected/unverified.
9. **Refer to exact file paths when suggesting fixes** (e.g., `project/server.js`, `project/public/js/app.js`, `project/desktop/ServerManager.cs`, `project/mobile/android-apk-lite/app/src/main/java/com/musicflow/player/LocalServer.kt`).
10. **Ask before making destructive changes** (such as removing platform targets, altering `data/userData.json` schemas, deleting `CircleToSearch/`, or rewriting the vanilla JS architecture into a framework).
