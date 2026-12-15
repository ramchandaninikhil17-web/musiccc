# 02 — Backend (server.js, lib/, Docker/Render) fix prompt
```
Work only in project/server.js, project/lib/, project/prepare-binaries.js, Dockerfile, render.yaml, railway.json, vercel.json.
Read AUDIT_REPORT.md first. Commit before you start. Keep approvals ON.

1. Split server.js (3.6k lines) into modules WITHOUT changing behaviour: routes/, services/ytdlp.js, services/cache.js,
   services/gemini.js, services/playlistJobs.js, middleware/security.js, store/userData.js. server.js becomes <150 lines.
   After each move run `node --check` and `node test/zip.test.js`; keep every existing route path and response shape.
2. Security: (a) keep the CORS allow-list + Host guard (middleware/security.js) and add tests for them; (b) add an OPTIONAL
   shared-secret: if env MUSICFLOW_PIN is set, every /api request (except /api/health) needs header X-MusicFlow-Pin; when unset
   behaviour is unchanged; (c) add express-rate-limit-style limiter (write a tiny in-memory one, no new deps) on search,
   resolve, stream, download and ai/* routes; (d) validate every :videoId/:jobId/query param with strict regexes and max lengths;
   (e) remove `--no-check-certificates` from yt-dlp args behind env MUSICFLOW_INSECURE_TLS=1 default OFF, and explain
   in a comment how to test it.
3. Reliability: replace the blanket uncaughtException swallow with: ignore only EPIPE/ECONNRESET, log everything else with
   a stack and exit(1) when NODE_ENV=production so a process manager restarts it. Add timeouts + AbortController to every
   outbound request, bound every cache/Map, kill child processes when the client disconnects (stream + download).
4. Data: userData store = versioned JSON schema (`schemaVersion`), atomic write (already), daily backup rotation, and an
   env MUSICFLOW_DATA_DIR (default: ./data, but %LOCALAPPDATA%/MusicFlow on Windows when run by the EXE).
   Never persist geminiApiKey (keep the scrubbing).
5. Gemini routes: move key from query string to a header on the outbound request (x-goog-api-key), never log it, cap prompt size.
6. Add GET /api/version returning {version, versionCode} read from a single project/version.json used by server, package.json
   and (later) Android/EXE.
ACCEPTANCE: all node tests that passed before still pass; new tests/security.test.js covers 421 for bad Host, no CORS header for
foreign Origin, key scrubbing, rate-limit 429, bad-id 400; `npm start` works; /api/health ok. Report what you ran.
```
