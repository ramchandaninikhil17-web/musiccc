# MusicFlow — Playback Flow & Root-Cause Analysis

## 1. Authoritative Playback Architecture

The HTML `<audio id="audioPlayer">` element is the **single source of truth** for playback execution (with `YouTubeDirectPlayer` acting strictly as a fallback when direct/local streams fail). All UI surfaces (mini-player, fullscreen player, notification, lock screen, headset controls) mirror its events and route user/system commands through `PlaybackController`.

```mermaid
sequenceDiagram
    actor User
    participant UI as Cards / Mini / Full Player / Notif
    participant PC as PlaybackController
    participant AE as #audioPlayer (WebView Chromium)
    participant LS as LocalServer (:8765)
    participant PS as PlaybackService (Android)
    participant YT as YouTubeDirectPlayer (Fallback)

    User->>UI: Tap song
    UI->>PC: playSong(song)
    PC->>PC: beginTrack(song) → token++ → INITIALIZING
    PC->>AE: Set src (direct CDN / /api/stream/{id} / offline / blob)
    PC->>AE: audioPlayer.play() (WebView owns AudioFocus)
    AE->>LS: GET /api/stream/{id}?quality=high&title=...&artist=...
    LS-->>AE: 302 JioSaavn CDN OR 200/206 Chunked YT stream
    AE-->>PC: loadstart → loadedmetadata → canplay → play → playing
    PC->>UI: setPlayState(true)
    PC->>PS: startPlayback() (NO requestFocus! WakeLock + WifiLock + Notif + Noisy)
    loop Every ~250ms
        AE-->>PC: timeupdate
        PC->>UI: Progress bar, timestamps, lyrics, MediaSession pos
    end
    AE-->>PC: ended
    PC->>PC: onEnd() → Repeat One / Repeat All / Shuffle Bag / Queue / Auto-Queue
    Note over AE,YT: On error: probe HTTP status → retry once → fallback to YouTubeDirectPlayer → offer Retry / Skip
```

## 2. State Machine (`PLAYBACK_STATES`)

`IDLE` → `INITIALIZING` → `LOADING` → `PLAYING` ⇄ `BUFFERING` / `RECOVERING` → `PAUSED` | `COMPLETED` | `FAILED`

- Every `playSong()` increments `PlaybackController.sessionToken`. Asynchronous callbacks (`LocalFileManager`, `DownloadedSongsManager`, `CloudMusicEngine`, retry timers, HTTP error probes) check `isCurrentToken(token, song)` so stale responses **never** hijack a newer song.
- `shouldIgnoreDuplicatePlay(song)` ignores accidental double-taps within 350ms on the active loading/playing track.

## 3. Root Cause of "Song Stops After ~1 Second"

### Primary Root Cause (Confirmed in Code)
**Dual Audio Focus Ownership inside the same process**:
1. When `<audio id="audioPlayer">` starts playing, **Android WebView (Chromium)** internally acquires audio focus via `AudioManager.requestAudioFocus(...)` (`AudioFocusDelegateAndroid`).
2. `playing` fires → `setPlayState(true)` executes:
   - `navigator.mediaSession.playbackState = 'playing'` → intercepted by `MainActivity.injectNativeBridge()` → calls `window.MusicFlowAndroid.updatePlaybackState(true)` → `PlaybackService.startPlayback()`.
   - `syncBridgePlaybackState(true)` → calls `PlaybackService.startPlayback()` **a second time**.
   - `PlaybackController.transition('PLAYING')` → calls `MusicFlowAndroid.updateEngineState('PLAYING', ...)` → calls `PlaybackService.startPlayback()` if not yet playing.
3. Inside `PlaybackService.kt:235`, `startPlayback()` called **`requestFocus()`** using a **separate** `OnAudioFocusChangeListener`.
4. Android immediately grants focus to `PlaybackService` and dispatches **`AUDIOFOCUS_LOSS`** to Chromium WebView's internal focus listener.
5. Chromium WebView obeys `AUDIOFOCUS_LOSS` and **pauses `<audio>` roughly 0.5–1 second after playback begins**.

### Fix Applied
- **Single audio-focus owner**: Remove `requestFocus()` from `PlaybackService.startPlayback()` (and remove `abandonFocus()` from `stopPlayback()`/`onDestroy()` and the competing `audioFocusListener` registration). WebView owns audio focus for `<audio>` and handles incoming calls / other apps natively.
- **Keep all foreground service responsibilities**: Keep notification, `MediaSessionCompat`, `WakeLock`, `WifiLock`, `ACTION_AUDIO_BECOMING_NOISY` headset-unplug receiver, and lock-screen / headset transport callbacks.
- **Idempotent `startPlayback()` / `pausePlayback()`**: Avoid redundant `startForeground()` calls and duplicate bridge churn.
- **Pause-source diagnostics**: Every pause logs its source (`user`, `focus`, `noisy`, `watchdog`, `error`, `track_switch`, `sleep_timer`, `stop`, `end_of_queue`, `system`) with session token, song ID, position, duration, `readyState`, `networkState`, and sanitized source origin (no full signed URLs/tokens).
- **Stream diagnostics on Android**: `LocalServer.handleStream()` logs HTTP status, `Content-Type`, `Content-Length`, `Accept-Ranges`, and `X-Stream-Source` (`Log.i("StreamDiag", ...)`).
- **Single-retry + YouTubeDirectPlayer fallback + Retry/Skip UI**: On unrecoverable `/api/stream` failure (after 1 retry), automatically fall back to `YouTubeDirectPlayer` for YouTube IDs (or show a clear actionable error toast with **Retry** and **Skip** buttons — never silent, never looping).

## 4. Audio Source Resolution Hierarchy (`LocalServer.kt`)

| Priority | Source | Track ID Format | Delivery |
| --- | --- | --- | --- |
| 0 | Offline App Copy / MediaStore | 11-char YT ID (`isDownloaded`) | `/api/offline-stream/{id}` (seekable Range) |
| 0 | Imported Local File | `local_*` (`isLocal`) | Blob URL from `LocalAudioStore` (IndexedDB) |
| 1A | JioSaavn 320 kbps AAC | `sv_*` | Direct `https://aac.saavncdn.com/...` or HTTP `302` redirect |
| 1B | Smart Studio Upgrade (YT → JioSaavn) | 11-char YT ID (`quality != low`, non-retry) | Match title/artist/duration (±25s, rejects remix/live/lofi/jukebox) → `302` redirect |
| 2 | YouTube InnerTube `VISIONOS` | 11-char YT ID | Opus 160k (itag 251) → AAC 128k (itag 140) via `ChunkedCdnInputStream` (1 MB parallel prefetched chunks) |
| 3 | Invidious / Piped / Render Cloud | 11-char YT ID | `tryProxyAudio()` with magic-byte sniffing & `HostHealthRegistry` cooldowns |
| 4 | `YouTubeDirectPlayer` | 11-char YT ID | Official embedded `youtube-nocookie.com` IFrame player fallback |

## 5. Audio Elements & Related Playback Managers

- **`#audioPlayer`**: Primary active audio element wired to `EqualizerManager` (`MediaElementAudioSourceNode` — 10-band EQ, Bass Boost, Stereo Panning/Mono, Spatial Widener), `CrossfadeManager` (single-element gain-factor ramp), `ResumeManager` (position save every 5s), and `PlaybackController`.
- **`#audioPlayerB`**: Present in DOM for `DualBufferEngine` future slot; intentionally unused for active audio so Web Audio DSP nodes wired to `#audioPlayer` never lose EQ/balance on alternating tracks.
- **`QueuePreloader`**: Pre-warms next 2 tracks' `/api/prefetch/{id}` URLs on track change and at 60% progress.
- **`SleepTimerManager`**: Countdown or end-of-track stop with 30s fade-out and guaranteed volume restore on cancel.
- **`CrossfadeManager`**: Single-element fade-out/fade-in (0–10s) yielding to `SleepTimerManager` and disabled on Repeat One.
- **`AudioOutputManager`**: `setSinkId()` output device routing where supported.
- **`SpeedController`**: Persists `playbackRate` (`0.5×`–`2×`).

## 6. Error & Edge-Case Handling

- Buffering (`waiting`/`stalled`) transitions to `BUFFERING`, never `COMPLETED` or `PAUSED`.
- `MEDIA_ERR_ABORTED` (code 1) is ignored during track switches.
- `LocalServer.handleStream()` and `tryProxyAudio()` reject `text/html`, `application/json`, `text/plain`, and error-page magic bytes.
- Suffix byte ranges (`bytes=-N`) and missing `Content-Length` are handled cleanly.
- `ChunkedCdnInputStream` retries transient chunk failures once before surfacing an error.
