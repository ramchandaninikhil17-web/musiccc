# 06 — Tests / QA prompt
```
Work in project/test/. Five suites currently fail: ui-features, crossfade, search-suggest, voice, output-device (see AUDIT_REPORT.md B10).
For EACH failing assertion decide and document one of: (1) test is stale because the product intentionally changed -> update the
test with a comment citing the code; (2) code regression -> fix the code (minimal) and keep the test. Known hints: crossfade range is
0-10 (code, markup, release notes); suggestion debounce is 150 ms in code; `output-device` references OutputDeviceManager but the
component is AudioOutputManager. Do not delete tests to make them pass.
Then: add tests/CI — a GitHub Actions workflow running `node --check` for all JS, all Node tests on Windows + Ubuntu, `bash test/run-all.sh`
on Ubuntu, and an Android `gradlew lintDebug testDebugUnitTest` job. Add a smoke test that boots server.js on a random port and
checks /api/health, /api/network-info, 421 bad Host, CORS rules, user-data scrubbing. Report a table: suite, before, after, reason.
```
