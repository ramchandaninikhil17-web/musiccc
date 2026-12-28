# MusicFlow — Search Flow & History Architecture

## 1. Purpose

Provides instant autocomplete suggestions, typo auto-correction, direct YouTube URL/ID lookup, lyrics-based song matching, and recent-search history synchronized between `localStorage` and `/api/user-data`.

## 2. UI Elements & Screens

- **Top Search Bar** (`#searchBarWrap`): `#searchInput`, `#lyricsModeBtn`, `#searchClear`, `#searchMicBtn`, `#searchLoading`, `#searchSuggestions`
- **Search Page** (`#pageSearch`): `#searchHistorySection`, `#clearSearchHistory`, `#searchHistoryTags`, `#lyricsSearchBanner`, `#lsbActivateBtn`, `#resultsHeader`, `#resultsTitle`, `#playAllBtn`, `#resultsGrid`
- **Home Page** (`#pageHome`): `#homeHistorySection`, `#clearHomeHistory`, `#homeHistoryTags` (shares `renderSearchHistory()` via `HISTORY_TARGETS`)

## 3. Sequence Diagram (Fixed Flow)

```mermaid
sequenceDiagram
    actor User
    participant Input as #searchInput
    participant SE as SuggestionEngine
    participant QC as QueryCleaner
    participant DS as doSearch(query, {save})
    participant Hist as commitSearchHistory()
    participant API as LocalServer (/api/*)
    participant Store as Storage (/api/user-data)

    User->>Input: Types "B", "Be", "Bel", ... "Believer"
    Input->>SE: onQuery(raw) [150ms debounce]
    SE-->>User: Local recent + library + artists immediately
    SE->>API: GET /api/suggestions?q=believer
    API-->>SE: Suggestions (id="" autocomplete strings)
    SE-->>User: Merged dropdown (NOT saved to history)
    Input->>DS: debounced doSearch("Believer", { save: false }) [250ms]
    DS->>QC: clean(query)
    DS->>API: GET /api/search?q=Believer
    API-->>DS: JioSaavn 320k + YouTube results
    DS-->>User: Live preview results (history UNCHANGED)

    alt User presses Enter / Search key
        User->>Input: Enter / Search
        Input->>DS: doSearch(query, { save: true })
        DS->>Hist: commitSearchHistory(effectiveQuery)
        Hist->>Store: Persist deduped (case-insensitive, max 20)
    else User taps suggestion (search query)
        User->>SE: Tap row
        SE->>DS: doSearch(q, { save: true })
    else User taps song suggestion
        User->>SE: Tap song row
        SE->>Hist: commitSearchHistory(item.song.title)
        SE-->>User: playSong(item.song)
    else User taps song in search results
        User->>DS: Click result card
        DS->>Hist: commitSearchHistory(lastQuery)
    else Voice search / Tag / Genre card / History pill
        User->>DS: Trigger confirmed search
        DS->>DS: doSearch(q, { save: true })
    end
```

## 4. Key Functions & Responsibilities

| Function / Module | File | Role |
| --- | --- | --- |
| `onSearchInput()` | `public/js/app.js` | Updates clear button, triggers `SuggestionEngine.onQuery(q)`, debounces live preview `doSearch(q, { save: false })` |
| `SuggestionEngine` | `public/js/app.js` | Combines local history/library/artists/playlists with `/api/suggestions` (LRU cache max 40, AbortController race guard, keyboard Arrow/Enter/Escape) |
| `QueryCleaner.clean()` | `public/js/app.js` | Dictionary typo correction (`arjit` → `arijit`, `coldpaly` → `coldplay`, etc.) unless lyrics mode or YouTube link |
| `doSearch(query, { save = false } = {})` | `public/js/app.js` | Cancels prior request (`activeSearchController` + `searchRequestId`), detects YouTube links and lyrics queries, checks `IndexedDBCache`, calls `/api/search` or `/api/lyrics-search`, falls back to `CloudMusicEngine`, pre-warms top 5 results via `/api/prefetch/`, and saves history **only** when `save === true` |
| `commitSearchHistory(raw)` | `public/js/app.js` *(centralized)* | Trims & collapses whitespace, ignores empty strings, deduplicates case-insensitively, moves newest first, caps at `20`, persists to `localStorage` and `/api/user-data`, calls `renderSearchHistory()` |
| `removeSearchHistoryItem(query)` | `public/js/app.js` | Removes one entry case-insensitively, persists immediately to `/api/user-data`, updates both history containers |
| `clearSearchHistory()` | `public/js/app.js` | Clears array, persists `[]` to `/api/user-data` (prevents server re-merge on restart), hides containers, closes dropdown |
| `LocalServer.handleSearch()` | `LocalServer.kt` | Checks cache → YouTube link → parallel race of JioSaavn 320k + YouTube InnerTube → HTML scrape → Invidious → Render Cloud |
| `LocalServer.handleSuggestions()` | `LocalServer.kt` | Fetches Google Suggest YouTube autocomplete (`client=firefox&ds=yt`) |

## 5. Confirmed Bugs Found in Original Implementation

1. **Partial Typing Saved to History (CRITICAL)**: `onSearchInput()` called debounced `doSearch(q)`, and `doSearch()` unconditionally inserted `effectiveQuery` into `searchHistory` (`"Be"`, `"Bel"`, `"Beli"`, `"Belie"`, `"Believe"`, `"Believer"`).
2. **Case-Sensitive Duplicates & Unbounded Server Merge**: `doSearch()` filtered with `h !== effectiveQuery` (case-sensitive), and `Storage.syncFromServer()` merged via `new Set([...serverData.searchHistory, ...localSh])` with no case-insensitive dedup, no max-20 cap, and no tombstone/updated-array awareness.
3. **Remote Autocomplete Suggestions Silently Dropped on Android**: `LocalServer.handleSuggestions()` returns `{ id: "", title: "...", channel: "" }`, while `SuggestionEngine.sanitize()` rejected every item where `!id`.
4. **No Per-Item Delete (`×`) on Recent Searches**: Users could only wipe all history, not remove individual queries.
5. **History Clear Could Race With `syncFromServer()`**: `Storage.set('searchHistory', [])` waited 500ms before POSTing; restarting or syncing before flush merged old server entries back.
6. **Lyrics Toggle / Retries / Programmatic Search**: `toggleLyricsMode()` and `#retryBtn` called `doSearch()` which would re-save automatically instead of respecting intentional submission.

## 6. Error & Edge-Case Handling

- **Empty queries**: Ignored by `doSearch()` and `commitSearchHistory()`.
- **Out-of-order async responses**: Guarded by `activeSearchController.abort()` and monotonically incrementing `searchRequestId` (and `SuggestionEngine.reqId` + query-match check).
- **Network / backend failure**: Falls back to `CloudMusicEngine.search()` and cached `IndexedDBCache` entries; displays retry button without crashing.
- **XSS safety**: All rendered query labels, attributes, and snippets go through `esc()` / `escId()`.
- **Deleted/cleared persistence**: `flush()` runs immediately on delete/clear, and `syncFromServer()` prefers local when `mf_searchHistory_dirty` or merges case-insensitively with a 20-item cap when server has non-empty entries not yet cleared locally.
