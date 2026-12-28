# MusicFlow — Storage & Data Flow

## 1. Storage Tiers

```mermaid
flowchart LR
    subgraph WebMem["In-Memory JS State"]
        S1["queue, currentIndex, shuffleBag\nlikedSongs, dislikedSongs, playlists\nhistory, playCounts, searchHistory"]
    end

    subgraph Browser["WebView Persistent Storage"]
        LS["localStorage (mf_* keys)"]
        IDB1["IndexedDB: musicflow_cache_v2\n(API search cache, TTL 24h)"]
        IDB2["IndexedDB: LocalAudioStore\n(local_* imports & dl_* offline blobs)"]
    end

    subgraph AndroidNative["Android Native Storage"]
        PREFS1["SharedPreferences: musicflow_userdata\n(data + data_backup)"]
        PREFS2["SharedPreferences: musicflow_downloads\n(history_json + offline_tracks_json)"]
        FILES["filesDir/offline_audio/\n(private offline copies)"]
        MS["MediaStore Music/MusicFlow\n& Movies/MusicFlow"]
    end

    subgraph DesktopNode["Node/Desktop Backend (non-APK)"]
        UD["data/userData.json + backups/\n+ archives/"]
    end

    S1 --> LS
    LS -- "debounced 500ms / immediate POST\n/api/user-data" --> PREFS1
    PREFS1 -. "syncFromServer() on launch" .-> S1
    PREFS1 -. "Desktop equivalent" .-> UD
    S1 --> IDB1
    S1 --> IDB2
    PREFS2 --> FILES
    PREFS2 --> MS
```

## 2. Key Inventory (`localStorage` prefix `mf_`)

| Key | Synced to `/api/user-data`? | Shape / Cap | Purpose |
| --- | --- | --- | --- |
| `mf_likes` | Yes | `Song[]` | Liked songs |
| `mf_dislikes` | Yes | `Song[]` | Disliked songs (filtered from likes & recommendations) |
| `mf_playlists` | Yes | `{id, name, songs[]}[]` | User and AI-generated playlists |
| `mf_history` | Yes | `{song, playedAt, listenedSec}[]` | Chronological listening history |
| `mf_playCounts` | Yes | `{[songId]: number}` | Play count per track (merged by `max`) |
| `mf_searchHistory` | Yes | `string[]` (max 20, case-insensitive unique, newest first) | Recent submitted searches |
| `mf_searchHistory_updatedAt` *(added in Task B)* | Yes | epoch ms | Authoritative timestamp so clearing/deleting history prevents stale server values from merging back |
| `mf_quality` | Yes | `'high' \| 'low'` | Preferred streaming quality |
| `mf_theme`, `mf_accent_color`, `mf_orb`, `mf_crossfade`, `mf_autoQueue`, `mf_autoFixSearch`, `mf_volume`, `mf_shuffle`, `mf_repeat`, `mf_playbackSpeed` | Yes | scalars | User preferences |
| `mf_local_songs` | Yes (metadata only, no blob URLs) | `Song[]` (max 100) | Imported local audio metadata |
| `mf_resume` | **No** (`setLocal`) | `{song, position, duration, savedAt}` | Resume point (written every 5s) |
| `mf_queueState` | **No** (`setLocal`) | `{queue, currentIndex, playOrderHistory, shuffleBag}` | Restores queue across restarts |
| `mf_browse_tab` | **No** (`setLocal`) | `'mood' \| 'genre' \| 'activity' \| 'language'` | Last selected Home browse tab |
| `mf_serverPin` | **No** | string | Optional Node server PIN (`X-MusicFlow-Pin`) |
| `mf_cached_recommendations` | Yes/local | `Song[]` | Instant Home hydration before network fetch |

## 3. Sync Protocol & Delete Safety

- `Storage.set(key, val)` writes `localStorage` synchronously, places the key in `pendingSync`, and debounces a serialized `POST /api/user-data` by `500ms`.
- `Storage.flush()` swaps out `pendingSync`, serializes concurrent requests via `syncInFlight`, and only re-queues failed keys that were not superseded by newer writes.
- `Storage.flushBeacon()` runs on `pagehide` and `visibilitychange` (hidden) using `sendBeacon` (or `keepalive` fetch when PIN is set).
- **Search history deletion/clearing**: Updates `searchHistory`, writes `searchHistoryUpdatedAt = Date.now()`, calls `Storage.flush()` immediately so `/api/user-data` receives the authoritative list right away, and `syncFromServer()` compares timestamps so deleted/cleared entries are **never** resurrected by stale server data.
- **Secret scrubbing**: Both `LocalServer.scrubSecretsJson()` and `lib/store/userData.js` `scrubSecrets()` strip `geminiApiKey` (and dangerous prototype keys on Node) on every read and write.
- **Corruption recovery**: `LocalServer.kt` keeps `data_backup` in SharedPreferences; `lib/store/userData.js` quarantines corrupt files and rotates up to 7 daily backups.

## 4. Offline & Local Audio Persistence

1. **Android Native Downloads (`DownloadEngine.kt`)**:
   - Downloads to `cacheDir/mf_downloads/*.part` with HTTP `Range` pause/resume.
   - Verifies non-empty size, valid `Content-Type`, and container magic bytes.
   - Saves a public copy via `MediaStore` (`IS_PENDING = 1 → 0`) into `Music/MusicFlow` (or `Movies/MusicFlow`).
   - Saves a private app copy in `filesDir/offline_audio/{videoId}.{ext}` indexed in `musicflow_downloads.offline_tracks_json` and served via `/api/offline-stream/{id}` with full `Range` seeking.
2. **Web / Local Imports (`LocalFileManager` + `LocalAudioStore`)**:
   - Audio blobs stored in IndexedDB; `pruneOrphans()` explicitly preserves `dl_*` keys while removing orphaned `local_*` blobs.
3. **Caches**:
   - `LocalServer.kt`: `searchCache`, `audioUrlCache`, `lyricsCache`, `playerCache` (30-min TTL, URL-expiry aware, capped at 400 entries) + `staticAssetCache` (40 entries ≤ 1 MB) + `HyperStreamEngine.headCache` (12 MB RAM cap).
   - `IndexedDBCache`: `musicflow_cache_v2` (search responses cached 24h, fresh window 30m).
   - `sw.js`: Registered **only** on non-APK web builds (`!window.MusicFlowAndroid`).
