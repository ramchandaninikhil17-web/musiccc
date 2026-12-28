# MusicFlow — Complete Architecture (`v4.0.0-OLEDPro`)

## 1. High-Level Overview

MusicFlow (`com.musicflow.player`, `versionCode 400`, `versionName 4.0.0-OLEDPro`) is a **hybrid standalone Android application**: a single-page web application (`public/`) running inside an Android `WebView` backed by an **embedded on-device HTTP server** (`LocalServer`, NanoHTTPD on `http://127.0.0.1:8765`).

No PC or external MusicFlow backend is required on Android. The repository also contains the matching Node.js/Express backend (`server.js` + `lib/`) used by web/desktop builds, and `mobile/android-apk-lite` is the editable Android source project whose `preBuild` task (`syncWebAssets`) syncs `public/` into `mobile/android-apk-lite/app/src/main/assets/public/`.

```mermaid
flowchart TD
    subgraph Android["Android Shell (com.musicflow.player)"]
        MA["MainActivity\n(WebView + Back Nav + Insets + Palette + Speech)"]
        WAI["WebAppInterface\n(window.MusicFlowAndroid / MusicFlowBridge)"]
        PS["PlaybackService\n(Foreground Media Notification, MediaSession,\nWakeLock/WifiLock, Becoming-Noisy)"]
        DE["DownloadEngine\n(Resumable Queue, MediaMuxer, Offline Store)"]
        LS["LocalServer (NanoHTTPD :8765)\nStatic Assets + REST API + Range Proxy"]
        HS["HyperStreamEngine\n(JioSaavn 320k + HeadCache + 1MB Chunked YT)"]
        SH["StreamHealth + SecurityPolicy\n(Magic-byte Sniff, Expiry, Host Circuit Breaker)"]
    end

    subgraph Web["Bundled Frontend (public/ → assets/public/)"]
        HTML["index.html\n(8 Pages, Modals, Mini & Fullscreen Players)"]
        CSS["style.css\n(Dark Obsidian / Light / OLED Theme)"]
        JS["app.js\n(Controllers, Playback State Machine, Managers)"]
        SW["sw.js (Web/PWA only; skipped in APK)"]
    end

    subgraph External["Upstream External Services"]
        JSAAVN["JioSaavn API & Akamai/Azure CDN (320k AAC)"]
        YT["YouTube InnerTube (WEB Search / VISIONOS Player)"]
        INV["Invidious / Piped / Render Cloud Fallbacks"]
        LRC["LRCLIB Synced Lyrics"]
        GSUG["Google Suggest Autocomplete"]
        GEMINI["Gemini AI API (optional user key)"]
    end

    MA --> Web
    Web <--> WAI
    WAI --> PS
    WAI --> DE
    Web -- "fetch / <audio src>" --> LS
    LS --> HS
    LS --> SH
    LS --> DE
    HS --> JSAAVN
    LS --> YT
    LS --> INV
    LS --> LRC
    LS --> GSUG
    Web --> GEMINI
```

## 2. Responsibility Layers

| Layer | Files / Components | Responsibility |
| --- | --- | --- |
| **UI Layer** | `public/index.html`, `public/css/style.css` | Screens, cards, bottom nav, mini-player, fullscreen player, bottom sheets, modals, SVG icons |
| **Navigation Layer** | `navigateTo()`, `pages`, `SpotifyMobileController`, `MainActivity.setupBackNavigation()` | Switching between the 8 main views, mobile header title syncing, modal/overlay dismissal on Android back |
| **Business Logic Layer** | `SuggestionEngine`, `QueryCleaner`, `BrowseTabs`, `MoodFlowManager`, `ChartsManager`, `TrendingManager`, `AiDiscoverManager`, `SongRadioManager`, `PomodoroManager`, `VoiceAssistant` | Search, suggestions, query typo correction, library CRUD, likes/dislikes, playlists, stats, AI DJ, voice commands |
| **Playback Layer** | `PlaybackController`, `StreamWatchdog`, `YouTubeDirectPlayer`, `CrossfadeManager`, `DualBufferEngine`, `ResumeManager`, `EqualizerManager`, `AudioOutputManager`, `SpeedController`, `SleepTimerManager` | Authoritative state machine over `#audioPlayer`, error recovery, seek, shuffle/repeat, DSP/EQ, resume, fallback iframe player |
| **Audio-Source Layer** | `LocalServer.handleStream()`, `HyperStreamEngine`, `CloudMusicEngine`, `LocalFileManager`, `DownloadedSongsManager`, `QueuePreloader` | Resolving JioSaavn 320k (`sv_*`), YouTube InnerTube VISIONOS (`11-char ID`), Invidious/Piped/Cloud fallback, local blobs, offline downloads |
| **Queue Layer** | `queue`, `currentIndex`, `shuffleBag`, `playOrderHistory`, `playNext()`, `playPrev()`, `playNextInQueue()`, `tryAutoQueue()` | Queue ordering, drag reorder, non-repeating shuffle bag, history-backed Previous, Repeat One/All, auto-queue |
| **Storage Layer** | `Storage` (`localStorage` + `/api/user-data`), `IndexedDBCache`, `LocalAudioStore`, `LocalServer` SharedPreferences, `lib/store/userData.js` | Likes, dislikes, playlists, listening history, play counts, search history, preferences, cached API results, offline audio |
| **Android Integration Layer** | `MainActivity.kt`, `PlaybackService.kt`, `DownloadEngine.kt`, `MusicFlowApp.kt`, `SecurityPolicy.kt` | WebView hosting, JS bridge, foreground notification, lock-screen controls, WakeLock/WifiLock, headset unplug, downloads, dynamic Palette theming, native SpeechRecognizer/TTS |
| **API Layer** | `LocalServer.kt` (Android), `server.js` + `lib/routes/{search,media,ai,system}.js` (Node/Desktop) | REST endpoints for search, suggestions, streaming, lyrics, user data, charts, trending, downloads, health |

## 3. Screen-by-Screen Map

Every view lives inside `public/index.html` under `#pageContent` (toggled via `navigateTo(page)` using `style.display`) or as an overlay/modal.

| # | Screen / Interface | HTML Element(s) | Controller / Entry Functions | Data Source & Storage |
| --- | --- | --- | --- | --- |
| 1 | **Home** | `#pageHome`, `#smartMoodPillsBar`, `#personalizedRadioHero`, `#recommendedGrid`, `#tasteGrid`, `#recentlyPlayedGrid`, `#homeHistoryTags`, `#browseSection` | `renderHomePage()`, `loadRecommendations()`, `SmartMoodMixer`, `BrowseTabs`, `renderSearchHistory()` | `/api/recommendations`, `localStorage` (`cached_recommendations`, `history`, `searchHistory`, `browse_tab`) |
| 2 | **Search** | `#pageSearch`, `#searchBarWrap`, `#searchInput`, `#searchSuggestions`, `#searchHistorySection`, `#lyricsSearchBanner`, `#resultsGrid` | `onSearchInput()`, `SuggestionEngine`, `doSearch()`, `QueryCleaner`, `renderSearchHistory()`, `renderResults()` | `/api/suggestions`, `/api/search`, `/api/lyrics-search`, `IndexedDBCache`, `CloudMusicEngine`, `searchHistory` |
| 3 | **Your Library** | `#pageLibrary`, `#libraryFilterInput`, `#likedSongsCard`, `#downloadedSongsCard`, `#localDropzone`, `#playlistGrid`, `#activePlaylistSection`, `#localSongsSection`, `#downloadedSongsSection` | `renderLibrary()`, `showLikedSongs()`, `showPlaylistDetail()`, `DownloadedSongsManager`, `LocalFileManager`, `applyLibraryFilter()` | `likedSongs`, `playlists`, `LocalAudioStore` (IndexedDB), `/api/offline-tracks`, `mf_local_songs` |
| 4 | **AI DJ / Mood Flow** | `#pageMood`, `#moodQuestionnaireModal`, `#aiCustomPrompt` | `MoodFlowManager`, `GeminiAI` | `/api/mood-mix`, `/api/smart-playlist`, `/api/ai/playlist-gen`, `playlists` |
| 5 | **Your Stats** | `#pageProfile` | `renderProfile()`, `DailyDiaryManager` | `history`, `playCounts`, `likedSongs`, `totalListenMinutes` |
| 6 | **Focus Flow** | `#navFocus` → `#focusModalOverlay` (modal, NOT a page) | `PomodoroManager` | Local state + synthesized Web Audio ambient sounds + focus search presets |
| 7 | **Charts** | `#pageCharts`, `#chartTypePills`, `#chartsGrid` | `ChartsManager` | `/api/charts` (fallback `/api/search`) |
| 8 | **Trending** | `#pageTrending`, `#trendingRegionPills`, `#trendingGrid` | `TrendingManager` | `/api/trending` (fallback `/api/search`) |
| 9 | **AI Discover** | `#pageAiDiscover` | `AiDiscoverManager`, `GeminiAI` | `/api/ai/trending-discovery`, `/api/search` |
| 10 | **Settings** | `#settingsModal`, `#eqModal`, `#sleepModal` | `bindEvents()`, `EqualizerManager`, `AudioOutputManager`, `SleepTimerManager`, `ThemeStudioManager`, `CrossfadeManager`, `SessionManager`, `AppUpdateManager` | `Storage` (`theme`, `quality`, `crossfade`, `autoQueue`, `autoFixSearch`, `accent_color`, `orb`, etc.) |
| 11 | **Mini Player** | `#nowPlayingBar`, `#npThumbWrap`, `#npTitle`, `#npChannel`, `#playPauseBtn`, `#npMoreBtn` | `updateTrackUI()`, `setPlayState()`, `SpotifyMobileController` | Mirrors `#audioPlayer` / `YouTubeDirectPlayer` state |
| 12 | **Fullscreen Player** | `#spotifyFullscreenPlayer`, `#sfpArtwork`, `#sfpScrubber`, `#sfpPlayPauseBtn`, `#sfpTabQueue`, `#sfpTabLyrics`, `#sfpTabTools`, `#sfpBottomActions` | `SpotifyMobileController`, `SwipeGestureManager`, `AmbientThemeExtractor` | Mirrors `#audioPlayer` + `SyncedLyricsManager` + `queue` |
| 13 | **Up Next / Queue** | `#queueSidebar` (desktop/drawer), `#sfpQueueOverlay` (inline in fullscreen player) | `updateQueueUI()`, `moveQueueItem()`, `SpotifyMobileController.renderInlineQueue()` | In-memory `queue`, persisted via `ResumeManager.saveQueueState()` (`mf_queueState`) |
| 14 | **Lyrics Interface** | `#lyricsPanel` (side panel), `#sfpLyricsOverlay` (fullscreen overlay) | `fetchLyrics()`, `SyncedLyricsManager` | `/api/lyrics/{id}` (LRCLIB synced + plain lyrics) |
| 15 | **Playlists & Detail** | `#playlistModal`, `#addToPlaylistModal`, `#activePlaylistSection`, `#batchImportModal` | `openCreatePlaylist()`, `savePlaylist()`, `showPlaylistDetail()`, `openAddToPlaylist()`, `executeBatchImport()` | `playlists` in `Storage` (`/api/user-data`) |
| 16 | **Download & Import** | `#downloadOptionsModal`, `#playlistDlModal`, `#downloadBar`, `#ytLinkModal`, `#localFileInput` | `downloadSong()`, `DownloadOptionsManager`, `YouTubeLinkManager`, `DownloadEngine.kt`, `onNativeDownloadUpdate()` | `DownloadEngine` (SharedPreferences + MediaStore + `filesDir/offline_audio`), `LocalAudioStore` |
| 17 | **Track Action Sheet** | `#trackActionSheetOverlay` *(added in Task C)* | `openTrackActionSheet(song, ctx)` | Dislike, Download, Play Next, Add to Playlist, Add to Queue, Song Radio, Remove from Playlist |

## 4. Major Frontend Managers (`public/js/app.js`)

In addition to the managers called out in the prompt, the codebase also includes:
- `SessionManager` — Fresh start / session archive (`/api/archive-session`).
- `BrowseTabs` — Mood / Genre / Activity / Language browse switcher on Home.
- `DownloadOptionsManager` — Format/quality selector modal (audio/video).
- `YouTubeLinkManager` — Paste a YouTube URL to preview, play, or download.
- `AppleOrbController` — Floating mini-control orb (hidden on narrow mobile).
- `CanvasPiPManager` — Canvas + `<video>` Picture-in-Picture mini-player.
- `PomodoroManager` — Focus timer + ambient audio generator.
- `ThemeStudioManager` — Theme (Dark / Light / OLED) & accent color studio.
- `DynamicIslandHeaderManager` — Compact dynamic header status pill.
- `MoodFlowManager` — AI DJ questionnaire & custom playlist builder.
- `VoiceCommands`, `VoicePick`, `VoiceChime`, `VoiceAssistant`, `RubyVoiceUI` — Wake-word / native SpeechRecognizer voice control ("Hey Ruby").
- `SwipeGestureManager` — Touch swipe gestures.
- `AmbientThemeExtractor` — Dominant album-art CSS variable extractor (pairs with Android `Palette`).
- `SmartMoodMixer` — Home mood filter chips.
- `DailyDiaryManager` — Daily listening diary & recap.
- `AppUpdateManager` — 1-click APK update checker.
- `GeminiAI`, `AiDiscoverManager`, `AiSmartRadio`, `AiSongInfo` — Gemini-powered discovery & metadata.
- `SpeedController` — Playback speed control (`0.5×`–`2×`).
- `SongRadioManager` — Similar-track radio generator (`/api/song-radio/{id}`).
- `ChartsManager`, `TrendingManager` — Regional charts and trending feeds.
- `NetworkBanner` — Online/offline status banner.

## 5. Android Native Layer (`mobile/android-apk-lite`)

- `MusicFlowApp.kt` — Creates notification channels `musicflow_playback` and `musicflow_download`.
- `MainActivity.kt` — Hosts `WebView` with hardware acceleration, display-cutout safe insets, `MusicFlowWebViewClient` (local-host restriction + renderer crash recovery), `MusicFlowChromeClient` (trusted-local permissions, alerts/confirms, file chooser), `MusicFlowDownloadListener`, `WebAppInterface` (exposed as both `window.MusicFlowBridge` and `window.MusicFlowAndroid`), `injectNativeBridge()` (hooks `navigator.mediaSession`), native `SpeechRecognizer`/`TextToSpeech`, `ConnectivityManager.NetworkCallback`, `Palette` dynamic color extraction, and `OnBackPressedCallback`.
- `PlaybackService.kt` — `foregroundServiceType="mediaPlayback"` service managing `MediaSessionCompat`, transport notification, `WakeLock`/`WifiLock`, and `ACTION_AUDIO_BECOMING_NOISY` headset unplug receiver. *(Note: Audio focus ownership fix documented in `PLAYBACK_FLOW.md` and `BUG_AUDIT.md`.)*
- `LocalServer.kt` — Embedded NanoHTTPD server on `127.0.0.1:8765` serving static web assets and 33 API endpoints.
- `HyperStreamEngine.kt` — Direct JioSaavn 320 kbps DES-decrypted resolver, smart YouTube→studio track matcher, 256 KB RAM LRU HeadCache (12 MB total), and 1 MB parallel `ChunkedCdnInputStream` for YouTube `googlevideo.com` URLs.
- `StreamHealth.kt` — URL expiry parser, Content-Type validator, magic-byte sniffer (MP4/M4A, WebM, MP3, OGG, FLAC, WAV, AAC vs HTML/JSON/XML error pages), balanced JSON object extractor, and host health circuit breaker with exponential backoff.
- `DownloadEngine.kt` — 2-worker resumable download queue (`.part` Range resume), `MediaMuxer` video+audio muxing, magic-byte verification, `StatFs` free-space check, `MediaStore` (`IS_PENDING`) atomic finalization, and private `filesDir/offline_audio` copy for guaranteed offline playback.
- `SecurityPolicy.kt` — Strict loopback `Host` and `Origin` validators, safe artwork URL resolver, and bitmap `inSampleSize` downsampler.
