# 01 — MASTER AUDIT PROMPT (read-only) — paste into Antigravity (or Claude/Gemini with the zip)

```
ROLE: Principal engineer doing a full-stack audit of MusicFlow (Node/Express server, vanilla-JS PWA,
Android WebView+NanoHTTPD APK, Windows WinForms+WebView2 EXE, CircleToSearch Python tool).

MODE: AUDIT ONLY. Do NOT edit, create (except the two output files), or delete any source file. Do not run anything
that downloads binaries or installs/updates software.

START BY READING (in order): AI_INSTRUCTIONS.md, AI_README.md, ARCHITECTURE.md, AUDIT_REPORT.md, FIXES_APPLIED.md.
Treat AUDIT_REPORT.md as "already known": do not re-report FIXED items; DO verify the FIXED ones are really correct
(read the changed lines) and report any regression.

BASELINE: run `node --check` on every .js file and each `node test/*.test.js`. Record pass/fail.

THEN AUDIT EVERY LAYER, reading real source (never trust READMEs):
A. Bugs & crashes: null/undefined paths, unhandled promise rejections, race conditions (audio engine, crossfade,
   queue, preloader, sleep timer, voice), memory leaks (intervals, listeners, AudioContext, blob URLs), wrong state after
   errors/offline/seek/skip spam.
B. Logic & data: user-data sync merge rules, duplicate/ghost entries, queue/shuffle/repeat correctness, history/stats maths,
   playlist ZIP jobs, lyrics sync offsets, search ranking/filtering, cache TTL/size limits.
C. Security: XSS via innerHTML with API/YouTube data, injection into yt-dlp/ffmpeg args, path traversal, SSRF in proxy
   routes, open endpoints, secrets in storage/logs, WebView bridge exposure, exported components, intent handling.
D. Performance: first-load size, main-thread blocking, layout thrash, huge DOM lists (virtualize?), image sizes,
   service-worker strategy, server memory/process limits, yt-dlp concurrency.
E. UI/UX: every screen at 360px, 768px, 1440px; touch target size (>=44px), contrast (WCAG AA), focus order, keyboard use,
   screen-reader labels, empty/loading/error states, offline behaviour, reduced-motion, text overflow, RTL, dark/OLED themes,
   confusing copy, dead buttons, features that exist in code but are unreachable in the UI.
F. Structure: dead code, duplicated code (web vs Android assets, server.js vs LocalServer.kt), file size, naming, config
   scattered across files, version numbers, missing docs.
G. Build/release: APK (Gradle, R8, signing, versioning, permissions, targetSdk), EXE (dependencies, installer, paths,
   first-run, updates), Docker/Render, CI.
H. Tests: what is untested, which tests are stale vs which reveal real bugs.

RULES: Every finding must cite file + line range, quote <=3 lines of code as evidence, and be labelled CONFIRMED (you read the
code that proves it, or ran it) or SUSPECTED (inferred). Never invent routes/APIs. If unsure, say so.

OUTPUT 1 — AUDIT/ISSUES.md: a table sorted P0→P3:
| ID | Sev (P0 crash/security/data-loss, P1 broken feature, P2 annoying/perf, P3 polish) | Type | Layer | File:lines | Evidence | CONFIRMED/SUSPECTED | How to reproduce | Fix idea | Effort S/M/L |
End with counts per severity and the 10 changes that would improve the product most.

OUTPUT 2 — AUDIT/FIX_PROMPTS.md: group issues into clusters of at most 8 related issues (same files). For each cluster write
ONE self-contained Antigravity prompt containing: goal, exact files, the issue IDs, step-by-step instructions, "do not touch"
list, acceptance criteria that can be checked by a command or a click path, tests to run before/after, and a rollback note.
Order clusters so earlier ones unblock later ones.

Finish with a 10-line summary in chat. Do not paste the full files into chat.
```
