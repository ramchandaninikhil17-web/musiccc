# 03 — Frontend / PWA / UI-UX fix prompt
```
Work in project/public/ (index.html, css/style.css, js/app.js, sw.js, manifest.json). Read AUDIT_REPORT.md first. Commit first.
Use the browser tool: open the app at 360x800, 768x1024, 1440x900, take screenshots, and attach them to your report.

PART A — Structure (no visual change): split app.js into ES modules under public/js/ (audio-engine, queue, search, library,
lyrics, equalizer, voice, theme, storage, ui-*), loaded with <script type="module">. Keep test/dom-ids.test.js passing
(update it, don't delete it). Add a tiny build script (node, no framework) that concatenates+minifies to public/dist/ for
production and fingerprints filenames (app.[hash].js). Update sw.js to precache the fingerprinted files and to show an
"Update available — reload" toast when a new SW is waiting (replace window.location.reload(true)).
PART B — CSS: reduce the 766 !important, split style.css by feature, remove dead selectors (report what you removed),
add :focus-visible for every interactive element, prefers-reduced-motion for ALL animations, prefers-contrast, and make
touch targets >= 44x44px.
PART C — Accessibility: give every icon-only button an aria-label, add aria-live for toasts/now-playing, role/aria for tabs,
sliders (aria-valuetext), modals (focus trap + Esc + restore focus). Run an axe-core check and fix all critical/serious items.
PART D — Safety: review all 77 innerHTML usages; each must pass data through esc()/textContent or be static. Add a test that
injects `"><img src=x onerror=alert(1)>` as a song title, playlist name, lyrics line and search suggestion and asserts no script runs.
PART E — UX polish (list each change): consistent loading/empty/error states on every view, offline banner + retry,
friendly messages instead of raw errors, no blocking confirm() (use an in-app dialog), undo toast for destructive actions
(delete playlist, clear history), remember scroll/position per view, search: keyboard nav + clear button + recent searches,
mini-player/now-playing never covers content on small screens, safe-area insets for notches.
PART F — Performance: bundle Inter font locally (woff2, font-display: swap), lazy-load views and the equalizer/voice code,
virtualize lists > 200 rows, debounce resize/scroll, throttle progress updates, clean up every setInterval/listener on view
leave. Report Lighthouse (mobile) before/after: Performance, Accessibility, Best Practices.
ACCEPTANCE: dom-ids + all previously passing tests pass; Lighthouse a11y >= 95, no console errors on any view;
nothing in the existing feature list (AI_README section 2) is lost — prove it with a click-through checklist.
```
