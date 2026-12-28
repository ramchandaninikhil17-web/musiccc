/* ================================================================
   MusicFlow v4.0.0-OLEDPro — Complete App Logic
   ================================================================ */

(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => document.querySelectorAll(s);
  const pageContent = $('#pageContent');

  // Apply native mobile shell class immediately to avoid first-frame layout shift
  if (window.MusicFlowAndroid) {
    document.documentElement.classList.add('is-mobile-app');
    if (document.body) document.body.classList.add('is-mobile-app');
  }

  // Guarded native Android bridge sync helpers (no-op on web/desktop)
  function syncBridgePlaybackState(playing) {
    try {
      if (window.MusicFlowAndroid && typeof window.MusicFlowAndroid.syncPlaybackState === 'function') {
        window.MusicFlowAndroid.syncPlaybackState(!!playing);
      }
    } catch {}
  }

  function syncBridgeMetadata(song) {
    try {
      if (song && window.MusicFlowAndroid && typeof window.MusicFlowAndroid.syncMetadata === 'function') {
        window.MusicFlowAndroid.syncMetadata(
          String(song.id || ''),
          String(song.title || ''),
          String(song.channel || ''),
          String(thumb(song) || '')
        );
      }
    } catch {}
  }

  function syncBridgeQueue() {
    try {
      if (window.MusicFlowAndroid && typeof window.MusicFlowAndroid.syncQueue === 'function') {
        window.MusicFlowAndroid.syncQueue(JSON.stringify((queue || []).slice(0, 50).map(s => ({ id: s.id, title: s.title, channel: s.channel }))));
      }
    } catch {}
  }

  function updateTrackUI(song) {
    if (!song) return;
    if (npThumbnail) npThumbnail.src = thumb(song);
    if (npTitle) npTitle.textContent = song.title || 'Unknown';
    if (npChannel) npChannel.textContent = song.channel || '';
    updateLikeBtn();
    AppleOrbController.updateSong(song, isPlaying);
    DynamicIslandHeaderManager.updateSong(song, isPlaying);
    CanvasPiPManager.updateSong(song);
    SpotifyMobileController.syncSong(song);
    updateMediaSession(song);
    document.title = `${song.title} — MusicFlow`;
  }

  // Non-blocking in-app confirmation modal replacing native confirm()
  function showConfirmDialog({ title = 'Confirm Action', message = '', confirmText = 'Confirm', cancelText = 'Cancel', danger = false } = {}) {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay mf-confirm-overlay';
      overlay.setAttribute('role', 'alertdialog');
      overlay.setAttribute('aria-modal', 'true');
      const titleId = 'mfConfirmTitle_' + Date.now();
      overlay.setAttribute('aria-labelledby', titleId);

      const box = document.createElement('div');
      box.className = 'modal mf-confirm-modal';
      box.style.maxWidth = '420px';

      const hdr = document.createElement('div');
      hdr.className = 'modal-header';
      const h3 = document.createElement('h3');
      h3.id = titleId;
      h3.textContent = title;
      hdr.appendChild(h3);

      const body = document.createElement('div');
      body.className = 'modal-body';
      const p = document.createElement('p');
      p.style.cssText = 'white-space:pre-line;color:var(--text-secondary);line-height:1.5;margin:0 0 18px;';
      p.textContent = message;

      const actions = document.createElement('div');
      actions.style.cssText = 'display:flex;justify-content:flex-end;gap:10px;';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'pill-action-btn';
      cancelBtn.textContent = cancelText;
      cancelBtn.style.cssText = 'min-height:44px;padding:8px 16px;background:var(--surface);color:var(--text);';

      const okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.className = 'pill-action-btn';
      okBtn.textContent = confirmText;
      okBtn.style.cssText = danger
        ? 'min-height:44px;padding:8px 18px;background:var(--danger);color:#FBF6E9;font-weight:700;'
        : 'min-height:44px;padding:8px 18px;background:var(--action);color:var(--action-text);font-weight:700;';

      const prevFocus = document.activeElement;
      const cleanup = (answer) => {
        document.removeEventListener('keydown', onKey, true);
        overlay.remove();
        if (prevFocus && typeof prevFocus.focus === 'function') {
          try { prevFocus.focus(); } catch {}
        }
        resolve(answer);
      };

      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cleanup(false); }
        else if (e.key === 'Tab') {
          e.preventDefault();
          (document.activeElement === okBtn ? cancelBtn : okBtn).focus();
        }
      };

      cancelBtn.addEventListener('click', () => cleanup(false));
      okBtn.addEventListener('click', () => cleanup(true));
      overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(false); });
      document.addEventListener('keydown', onKey, true);

      actions.appendChild(cancelBtn);
      actions.appendChild(okBtn);
      body.appendChild(p);
      body.appendChild(actions);
      box.appendChild(hdr);
      box.appendChild(body);
      overlay.appendChild(box);
      document.body.appendChild(overlay);
      okBtn.focus();
    });
  }

  /* ================================================================
     STORAGE MANAGER WITH DISK & LOCAL DUAL PERSISTENCE
     ================================================================ */
  let syncTimeout = null;
  let pendingSync = {};
  let syncInFlight = null;

  /* Same-origin MUSICFLOW_PIN helper (device-local, never synced to userData) */
  let _pinPromptPromise = null;
  const _rawFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;

  function getServerPin() {
    try {
      const raw = localStorage.getItem('mf_serverPin');
      return raw ? String(JSON.parse(raw) || '') : '';
    } catch { return ''; }
  }

  function isSameOriginApiUrl(input) {
    try {
      const raw = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      if (!raw) return false;
      const u = new URL(raw, location.href);
      return u.origin === location.origin && u.pathname.startsWith('/api/');
    } catch { return false; }
  }

  function showPinDialog({ wrongPin = false } = {}) {
    if (_pinPromptPromise) return _pinPromptPromise;
    _pinPromptPromise = new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay mf-pin-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-labelledby', 'mfPinTitle');

      const box = document.createElement('div');
      box.className = 'modal';
      box.style.maxWidth = '380px';

      const hdr = document.createElement('div');
      hdr.className = 'modal-header';
      const h3 = document.createElement('h3');
      h3.id = 'mfPinTitle';
      h3.textContent = '🔒 Server PIN Required';
      hdr.appendChild(h3);

      const body = document.createElement('div');
      body.className = 'modal-body';
      const p = document.createElement('p');
      p.style.cssText = 'color:var(--text-secondary);font-size:13px;margin:0 0 12px;line-height:1.45;';
      p.textContent = wrongPin
        ? 'The PIN was rejected by this MusicFlow server. Enter the correct MUSICFLOW_PIN to continue.'
        : 'This MusicFlow server is protected by MUSICFLOW_PIN. Enter your PIN (stored only on this device).';

      const input = document.createElement('input');
      input.type = 'password';
      input.placeholder = 'Enter Server PIN';
      input.autocomplete = 'current-password';
      input.setAttribute('aria-label', 'Server PIN');
      input.style.cssText = 'width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--bg-glass);color:var(--text-primary);font-size:15px;margin-bottom:14px;box-sizing:border-box;';

      const actions = document.createElement('div');
      actions.style.cssText = 'display:flex;justify-content:flex-end;gap:10px;';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'modal-cancel-btn';
      cancelBtn.textContent = 'Cancel';
      const okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.className = 'modal-submit-btn';
      okBtn.textContent = 'Unlock';

      const done = (val) => {
        overlay.remove();
        _pinPromptPromise = null;
        resolve(val);
      };

      const submit = () => {
        const pin = input.value.trim();
        if (!pin) return;
        try { localStorage.setItem('mf_serverPin', JSON.stringify(pin)); } catch {}
        done(pin);
      };

      cancelBtn.addEventListener('click', () => done(null));
      okBtn.addEventListener('click', submit);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submit();
        else if (e.key === 'Escape') done(null);
      });

      actions.appendChild(cancelBtn);
      actions.appendChild(okBtn);
      body.appendChild(p);
      body.appendChild(input);
      body.appendChild(actions);
      box.appendChild(hdr);
      box.appendChild(body);
      overlay.appendChild(box);
      document.body.appendChild(overlay);
      input.focus();
    });
    return _pinPromptPromise;
  }

  if (_rawFetch) {
    window.fetch = async function (input, init) {
      if (!isSameOriginApiUrl(input)) {
        return _rawFetch(input, init);
      }
      const makeOpts = (pin) => {
        const base = init ? Object.assign({}, init) : {};
        const headers = new Headers(base.headers || (typeof input !== 'string' && input && input.headers ? input.headers : undefined));
        if (pin && !headers.has('X-MusicFlow-Pin')) headers.set('X-MusicFlow-Pin', pin);
        base.headers = headers;
        return base;
      };
      const existingPin = getServerPin();
      const res = await _rawFetch(input, makeOpts(existingPin));
      if (res.status !== 401) return res;
      const entered = await showPinDialog({ wrongPin: !!existingPin });
      if (!entered) return res;
      return _rawFetch(input, makeOpts(entered));
    };
  }

  const Storage = {
    get(key, fallback) {
      try { const v = localStorage.getItem('mf_' + key); return v !== null ? JSON.parse(v) : fallback; }
      catch { return fallback; }
    },
    set(key, val) {
      try { localStorage.setItem('mf_' + key, JSON.stringify(val)); }
      catch (e) {
        // Quota exceeded is the common case; the value still lives in memory
        // and will be pushed to the server, so keep going but say so once.
        console.warn('[storage] could not write', key, e && e.name);
      }

      // Auto sync to server disk database
      pendingSync[key] = val;
      clearTimeout(syncTimeout);
      syncTimeout = setTimeout(() => { Storage.flush(); }, 500);
    },
    // Device-local only, never synced. The playback resume point is rewritten
    // every few seconds while music plays; routing it through set() would mean
    // a POST to /api/user-data every 5 seconds for a value the server has no
    // use for.
    setLocal(key, val) {
      try { localStorage.setItem('mf_' + key, JSON.stringify(val)); }
      catch (e) { console.warn('[storage] could not write', key, e && e.name); }
    },
    flush() {
      const keys = Object.keys(pendingSync);
      if (!keys.length) return Promise.resolve();

      // Hand the batch off and clear it immediately. The old code kept every
      // value it had ever seen in pendingSync and resent the whole thing on
      // each flush, so a stale snapshot could clobber a newer server value.
      const batch = pendingSync;
      pendingSync = {};

      const send = () => fetch('/api/user-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(batch)
      }).then(res => {
        if (!res.ok) throw new Error(`sync failed: ${res.status}`);
      }).catch(err => {
        // Re-queue only keys that have not been superseded since, so a retry
        // can never overwrite a fresher value.
        Object.keys(batch).forEach(k => {
          if (!(k in pendingSync)) pendingSync[k] = batch[k];
        });
        console.warn('[storage]', err && err.message);
      });

      // Serialize requests so two in-flight POSTs cannot land out of order.
      syncInFlight = (syncInFlight || Promise.resolve()).then(send, send);
      return syncInFlight;
    },
    remove(key) {
      try { localStorage.removeItem('mf_' + key); } catch {}
      pendingSync[key] = null;
      clearTimeout(syncTimeout);
      syncTimeout = setTimeout(() => { Storage.flush(); }, 500);
    },
    // A normal fetch is cancelled when the page goes away, so anything still
    // queued at teardown (including the listen time for the current track) was
    // silently dropped.
    flushBeacon() {
      if (!Object.keys(pendingSync).length) return;
      const batch = pendingSync;
      pendingSync = {};
      clearTimeout(syncTimeout);
      const body = JSON.stringify(batch);
      const pin = getServerPin();
      if (!pin) {
        try {
          const blob = new Blob([body], { type: 'application/json' });
          if (navigator.sendBeacon && navigator.sendBeacon('/api/user-data', blob)) return;
        } catch (e) {}
      }
      try {
        const headers = { 'Content-Type': 'application/json' };
        if (pin) headers['X-MusicFlow-Pin'] = pin;
        (_rawFetch || fetch)('/api/user-data', {
          method: 'POST',
          headers,
          body,
          keepalive: true
        }).catch(() => {});
      } catch (e) {}
    },
    async syncFromServer() {
      try {
        const res = await fetch('/api/user-data');
        if (!res.ok) return;
        const serverData = await res.json();
        if (!serverData) return;

        let needsUpdate = false;

        if (serverData.likes && Array.isArray(serverData.likes) && serverData.likes.length > 0) {
          const localLikes = Storage.get('likes', []);
          const map = new Map();
          [...serverData.likes, ...localLikes].forEach(s => { if (s && s.id) map.set(s.id, s); });
          likedSongs = Array.from(map.values());
          localStorage.setItem('mf_likes', JSON.stringify(likedSongs));
          needsUpdate = true;
        }

        if (serverData.playlists && Array.isArray(serverData.playlists) && serverData.playlists.length > 0) {
          const localPls = Storage.get('playlists', []);
          const plMap = new Map();
          [...serverData.playlists, ...localPls].forEach(p => { if (p && p.id) plMap.set(p.id, p); });
          playlists = Array.from(plMap.values());
          localStorage.setItem('mf_playlists', JSON.stringify(playlists));
          needsUpdate = true;
        }

        if (serverData.history && Array.isArray(serverData.history) && serverData.history.length > 0) {
          const localHist = Storage.get('history', []);
          const histMap = new Map();
          [...serverData.history, ...localHist].forEach(h => {
            if (h && h.song && h.song.id) {
              const k = h.song.id + '_' + (h.playedAt || '');
              if (!histMap.has(k)) histMap.set(k, h);
            }
          });
          history = Array.from(histMap.values());
          // Map insertion order is server-then-local, not chronological. Without
          // this sort "Recently Played" and the resume fallback (hist[0]) pick an
          // essentially arbitrary track after a sync.
          history.sort((a, b) => new Date(b.playedAt || 0) - new Date(a.playedAt || 0));
          // The merge replaces the array, so the entry the listening clock was
          // pointing at is usually gone. Re-attach it by identity if it survived,
          // otherwise by song+timestamp, so the current track keeps accruing time.
          if (activeHistoryEntry && history.indexOf(activeHistoryEntry) === -1) {
            const same = history.find(h => h.song && activeHistoryEntry.song
              && h.song.id === activeHistoryEntry.song.id
              && h.playedAt === activeHistoryEntry.playedAt);
            if (same) { same.listenedSec = Math.max(same.listenedSec || 0, activeHistoryEntry.listenedSec || 0); activeHistoryEntry = same; }
            else { history.unshift(activeHistoryEntry); }
          }
          localStorage.setItem('mf_history', JSON.stringify(history));
          needsUpdate = true;
        }

        if (serverData.searchHistory && Array.isArray(serverData.searchHistory)) {
          const localSh = Storage.get('searchHistory', []);
          const localUpdatedAt = Number(Storage.get('searchHistoryUpdatedAt', 0)) || 0;
          const serverUpdatedAt = Number(serverData.searchHistoryUpdatedAt || 0) || 0;
          // If the user cleared or deleted entries locally more recently than the server
          // snapshot, NEVER merge deleted server entries back in.
          if (localUpdatedAt > serverUpdatedAt) {
            searchHistory = normalizeSearchHistory(Array.isArray(localSh) ? localSh : []);
            Storage.set('searchHistory', searchHistory);
            Storage.set('searchHistoryUpdatedAt', localUpdatedAt);
          } else if (serverUpdatedAt > localUpdatedAt) {
            searchHistory = normalizeSearchHistory(serverData.searchHistory);
            localStorage.setItem('mf_searchHistory', JSON.stringify(searchHistory));
            localStorage.setItem('mf_searchHistoryUpdatedAt', JSON.stringify(serverUpdatedAt));
            needsUpdate = true;
          } else if (serverData.searchHistory.length > 0 || (Array.isArray(localSh) && localSh.length === 0)) {
            searchHistory = normalizeSearchHistory([...(Array.isArray(localSh) ? localSh : []), ...serverData.searchHistory]);
            localStorage.setItem('mf_searchHistory', JSON.stringify(searchHistory));
            needsUpdate = true;
          }
          renderSearchHistory();
        }

        if (serverData.dislikes && Array.isArray(serverData.dislikes) && serverData.dislikes.length > 0) {
          const localDis = Storage.get('dislikes', []);
          const dmap = new Map();
          [...serverData.dislikes, ...localDis].forEach(s => { if (s && s.id) dmap.set(s.id, s); });
          dislikedSongs = Array.from(dmap.values());
          // A track cannot be both. Local likes win, because a like is a more
          // deliberate action than whatever an older device recorded.
          dislikedSongs = dislikedSongs.filter(s => !isLiked(s.id));
          localStorage.setItem('mf_dislikes', JSON.stringify(dislikedSongs));
          needsUpdate = true;
        }

        if (serverData.playCounts && typeof serverData.playCounts === 'object' && !Array.isArray(serverData.playCounts)) {
          // Counts are per-device tallies of the same listening, so the merge takes
          // the max rather than summing — summing would double-count every play
          // that had already been synced to both sides.
          const merged = Object.assign({}, playCounts);
          Object.keys(serverData.playCounts).forEach(id => {
            const n = Math.floor(Number(serverData.playCounts[id]));
            if (id && Number.isFinite(n) && n > 0) merged[id] = Math.max(merged[id] || 0, n);
          });
          playCounts = merged;
          localStorage.setItem('mf_playCounts', JSON.stringify(playCounts));
          needsUpdate = true;
        }

        if (needsUpdate) {
          updateLikeBtn();
          if (pages.library && pages.library.style.display !== 'none') renderLibrary();
          if (pages.profile && pages.profile.style.display !== 'none') renderProfile();
        }
      } catch (e) {
        // Fallback gracefully
      }
    }
  };

  /* ================================================================
     STATE
     ================================================================ */
  let queue = [];
  let currentIndex = -1;
  let isPlaying = false;
  let isShuffle = Storage.get('shuffle', false);
  let repeatMode = Storage.get('repeat', 'off');
  const rawVol = Storage.get('volume', 0.8);
  let volume = (typeof rawVol === 'number' && Number.isFinite(rawVol)) ? (rawVol > 1 ? rawVol / 100 : Math.max(0, Math.min(1, rawVol))) : 0.8;
  let isLyricsSearchMode = false;
  let audioQuality = Storage.get('quality', 'high');
  let currentTheme = Storage.get('theme', 'dark');
  let searchResults = [];
  let lastQuery = '';
  let searchTimeout = null;
  let activeSearchController = null;
  let searchRequestId = 0;
  let isSeeking = false;
  let seekFraction = 0;
  let pendingSeekTarget = null;
  let pendingSeekExpiry = 0;
  let currentSong = null;
  let likedSongs = Storage.get('likes', []); // array of song objects
  let dislikedSongs = Storage.get('dislikes', []); // array of song objects
  let playCounts = Storage.get('playCounts', {}); // { [songId]: number }
  let playlists = Storage.get('playlists', []); // [{id, name, songs:[]}]
  let history = Storage.get('history', []); // [{song, playedAt, listenedSec}]
  let searchHistory = Storage.get('searchHistory', []);

  const SEARCH_HISTORY_MAX = 20;

  function normalizeHistoryQuery(q) {
    return String(q == null ? '' : q).trim().replace(/\s+/g, ' ').slice(0, 300);
  }

  function normalizeSearchHistory(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < list.length && out.length < SEARCH_HISTORY_MAX; i++) {
      const cleaned = normalizeHistoryQuery(list[i]);
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cleaned);
    }
    return out;
  }

  function persistSearchHistoryNow() {
    const ts = Date.now();
    searchHistory = normalizeSearchHistory(searchHistory);
    Storage.set('searchHistory', searchHistory);
    Storage.set('searchHistoryUpdatedAt', ts);
    if (typeof Storage.flush === 'function') Storage.flush();
    renderSearchHistory();
  }

  function commitSearchHistory(rawQuery) {
    const cleaned = normalizeHistoryQuery(rawQuery);
    if (!cleaned) return false;
    const key = cleaned.toLowerCase();
    searchHistory = [cleaned, ...searchHistory.filter(h => normalizeHistoryQuery(h).toLowerCase() !== key)].slice(0, SEARCH_HISTORY_MAX);
    Storage.set('searchHistory', searchHistory);
    Storage.set('searchHistoryUpdatedAt', Date.now());
    renderSearchHistory();
    return true;
  }

  function removeSearchHistoryItem(rawQuery) {
    const key = normalizeHistoryQuery(rawQuery).toLowerCase();
    if (!key) return;
    const next = searchHistory.filter(h => normalizeHistoryQuery(h).toLowerCase() !== key);
    if (next.length === searchHistory.length) return;
    searchHistory = next;
    persistSearchHistoryNow();
  }

  function clearAllSearchHistory() {
    searchHistory = [];
    persistSearchHistoryNow();
    SuggestionEngine.close();
  }

  /* ================================================================
     PLAYBACK DIAGNOSTICS — Safe Timestamped Event Ring Buffer
     Logs playback lifecycle without exposing signed URLs or tokens.
     ================================================================ */
  const PlaybackDiagnostics = {
    events: [],
    MAX_EVENTS: 120,
    lastTimeUpdateLogAt: 0,
    lastSongId: null,

    sanitizeSrc(src) {
      if (!src) return { origin: 'none', type: 'none' };
      try {
        if (src.startsWith('blob:')) return { origin: 'blob:', type: 'local' };
        if (src.startsWith('data:')) return { origin: 'data:', type: 'inline' };
        const u = new URL(src, location.href);
        const pathPrefix = u.pathname.split('/').slice(0, 3).join('/');
        let type = 'stream';
        if (u.pathname.startsWith('/api/offline-stream')) type = 'offline';
        else if (u.pathname.startsWith('/api/stream')) type = 'local-proxy';
        else if (u.hostname.includes('saavncdn')) type = 'jiosaavn-cdn';
        else if (u.hostname.includes('googlevideo')) type = 'googlevideo';
        return { origin: u.origin + pathPrefix, type };
      } catch {
        return { origin: 'unparseable', type: 'unknown' };
      }
    },

    record(eventName, extra = {}) {
      const ae = typeof audioPlayer !== 'undefined' ? audioPlayer : null;
      const srcInfo = this.sanitizeSrc(ae ? (ae.currentSrc || ae.getAttribute('src') || '') : '');
      const songId = extra.songId !== undefined ? extra.songId : (currentSong && currentSong.id) || null;
      const trackChanged = this.lastSongId !== null && songId !== null && songId !== this.lastSongId && eventName !== 'beginTrack';
      const entry = {
        ts: new Date().toISOString(),
        ev: eventName,
        songId,
        token: typeof PlaybackController !== 'undefined' ? PlaybackController.sessionToken : 0,
        state: typeof PlaybackController !== 'undefined' ? PlaybackController.state : 'UNKNOWN',
        pos: ae ? Number((ae.currentTime || 0).toFixed(2)) : 0,
        dur: ae && Number.isFinite(ae.duration) ? Number(ae.duration.toFixed(2)) : 0,
        rs: ae ? ae.readyState : -1,
        ns: ae ? ae.networkState : -1,
        err: ae && ae.error ? ae.error.code : null,
        srcOrigin: srcInfo.origin,
        srcType: srcInfo.type,
        pauseSource: extra.pauseSource || null,
        trackChanged: trackChanged || false,
        note: extra.note || null,
      };
      if (songId) this.lastSongId = songId;
      this.events.push(entry);
      if (this.events.length > this.MAX_EVENTS) this.events.shift();
      if (eventName !== 'timeupdate' || extra.force) {
        console.info('[MF-PB]', JSON.stringify(entry));
      }
      return entry;
    },

    dump() { return this.events.slice(); },
    clear() { this.events = []; },
  };
  window.PlaybackDiagnostics = PlaybackDiagnostics;

  /* ================================================================
     PLAYBACK CONTROLLER — Authoritative State Machine & Health Monitor
     States: IDLE, INITIALIZING, LOADING, BUFFERING, PLAYING, PAUSED,
             RECOVERING, COMPLETED, FAILED
     ================================================================ */
  const PLAYBACK_STATES = Object.freeze({
    IDLE: 'IDLE',
    INITIALIZING: 'INITIALIZING',
    LOADING: 'LOADING',
    BUFFERING: 'BUFFERING',
    PLAYING: 'PLAYING',
    PAUSED: 'PAUSED',
    RECOVERING: 'RECOVERING',
    COMPLETED: 'COMPLETED',
    FAILED: 'FAILED',
  });

  const PlaybackController = {
    state: PLAYBACK_STATES.IDLE,
    sessionToken: 0,
    activeSongId: null,
    lastPlayReqAt: 0,
    retryCount: 0,
    MAX_RETRIES: 1,
    LOAD_TIMEOUT_MS: 8000,
    BUFFER_TIMEOUT_MS: 9000,
    STALL_MS: 8000,
    lastPauseSource: null,
    expectedPauseSource: null,
    stateEnteredAt: Date.now(),
    lastProgressAt: Date.now(),
    lastObservedTime: -1,
    monitorTimer: null,
    retryTimer: null,
    probeController: null,
    pausedByNetwork: false,
    pausedByFocus: false,
    savedRecoverTime: 0,
    errorLog: [],

    transition(nextState, meta = {}) {
      if (!PLAYBACK_STATES[nextState]) return;
      const prev = this.state;
      this.state = nextState;
      this.stateEnteredAt = Date.now();
      if (nextState === PLAYBACK_STATES.PLAYING) {
        this.lastProgressAt = Date.now();
        this.lastObservedTime = this._currentPos();
        this.pausedByNetwork = false;
      }
      if (document.body) {
        document.body.dataset.playbackState = nextState;
        document.body.classList.toggle('is-buffering',
          nextState === PLAYBACK_STATES.INITIALIZING ||
          nextState === PLAYBACK_STATES.LOADING ||
          nextState === PLAYBACK_STATES.BUFFERING ||
          nextState === PLAYBACK_STATES.RECOVERING
        );
      }
      if (typeof playPauseBtn !== 'undefined' && playPauseBtn) {
        const busy = nextState === PLAYBACK_STATES.LOADING ||
          nextState === PLAYBACK_STATES.BUFFERING ||
          nextState === PLAYBACK_STATES.RECOVERING ||
          nextState === PLAYBACK_STATES.INITIALIZING;
        playPauseBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
        if (busy) {
          playPauseBtn.title = nextState === PLAYBACK_STATES.RECOVERING ? 'Recovering stream…' : 'Loading…';
        } else if (nextState === PLAYBACK_STATES.FAILED) {
          playPauseBtn.title = 'Playback failed — tap to retry';
        }
      }
      this._syncNativeState(nextState);
      if (prev !== nextState) {
        if (nextState === PLAYBACK_STATES.PLAYING ||
            nextState === PLAYBACK_STATES.LOADING ||
            nextState === PLAYBACK_STATES.BUFFERING ||
            nextState === PLAYBACK_STATES.RECOVERING) {
          this.startMonitor();
        } else if (nextState === PLAYBACK_STATES.IDLE ||
                   nextState === PLAYBACK_STATES.PAUSED ||
                   nextState === PLAYBACK_STATES.COMPLETED ||
                   nextState === PLAYBACK_STATES.FAILED) {
          this.stopMonitor();
        }
      }
      if (meta && meta.reason && nextState === PLAYBACK_STATES.FAILED) {
        this.logError('FAILED', meta.reason, meta.songId || this.activeSongId);
      }
    },

    _currentPos() {
      try {
        if (typeof YouTubeDirectPlayer !== 'undefined' && YouTubeDirectPlayer.isActive) {
          return Number(YouTubeDirectPlayer.getCurrentTime()) || 0;
        }
        return Number(audioPlayer && audioPlayer.currentTime) || 0;
      } catch { return 0; }
    },

    _currentDur() {
      try {
        const d = typeof getEffectiveDuration === 'function' ? getEffectiveDuration() : 0;
        return Number.isFinite(d) && d > 0 ? d : 0;
      } catch { return 0; }
    },

    _syncNativeState(st) {
      try {
        if (window.MusicFlowAndroid && typeof window.MusicFlowAndroid.updateEngineState === 'function') {
          window.MusicFlowAndroid.updateEngineState(
            String(st),
            Math.round(this._currentPos() * 1000),
            Math.round(this._currentDur() * 1000)
          );
        }
      } catch {}
    },

    logError(kind, message, songId) {
      this.errorLog.push({
        at: new Date().toISOString(),
        state: this.state,
        kind: String(kind || 'UNKNOWN'),
        message: String(message || '').slice(0, 200),
        songId: songId || null,
        retryCount: this.retryCount,
        online: typeof navigator !== 'undefined' ? navigator.onLine : true,
      });
      if (this.errorLog.length > 50) this.errorLog.shift();
    },

    getDiagnostics() {
      return {
        state: this.state,
        activeSongId: this.activeSongId,
        retryCount: this.retryCount,
        pausedByNetwork: this.pausedByNetwork,
        position: this._currentPos(),
        duration: this._currentDur(),
        recentErrors: this.errorLog.slice(-15),
      };
    },

    beginTrack(song) {
      this.cancelPending();
      this.sessionToken++;
      this.activeSongId = song && song.id ? song.id : null;
      this.lastPlayReqAt = Date.now();
      this.retryCount = 0;
      this.pausedByNetwork = false;
      this.pausedByFocus = false;
      this.savedRecoverTime = 0;
      this.lastObservedTime = -1;
      this.lastProgressAt = Date.now();
      this.transition(PLAYBACK_STATES.INITIALIZING, { songId: this.activeSongId });
      return this.sessionToken;
    },

    isCurrentToken(token, song) {
      return token === this.sessionToken && (!song || currentSong === song);
    },

    shouldIgnoreDuplicatePlay(song) {
      if (!song || !song.id) return false;
      if (this.activeSongId !== song.id || currentSong?.id !== song.id) return false;
      const elapsed = Date.now() - this.lastPlayReqAt;
      if (elapsed > 350) return false;
      return (
        this.state === PLAYBACK_STATES.INITIALIZING ||
        this.state === PLAYBACK_STATES.LOADING ||
        this.state === PLAYBACK_STATES.BUFFERING ||
        this.state === PLAYBACK_STATES.PLAYING
      );
    },

    cancelPending() {
      if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
      if (this.probeController) {
        try { this.probeController.abort(); } catch {}
        this.probeController = null;
      }
    },

    startMonitor() {
      if (this.monitorTimer) return;
      this.monitorTimer = setInterval(() => this.checkHealth(), 2000);
    },

    stopMonitor() {
      if (this.monitorTimer) { clearInterval(this.monitorTimer); this.monitorTimer = null; }
    },

    checkHealth() {
      const song = currentSong;
      if (!song) {
        this.stopMonitor();
        return;
      }
      if (this.retryTimer || this.pausedByNetwork) return;

      const now = Date.now();
      const elapsed = now - this.stateEnteredAt;
      const ytActive = typeof YouTubeDirectPlayer !== 'undefined' && YouTubeDirectPlayer.isActive;

      if (this.state === PLAYBACK_STATES.INITIALIZING || this.state === PLAYBACK_STATES.LOADING) {
        if (elapsed > this.LOAD_TIMEOUT_MS) {
          this.handleRecoverableError('LOAD_TIMEOUT', `Load timed out after ${Math.round(elapsed / 1000)}s`, song);
        }
        return;
      }

      if (this.state === PLAYBACK_STATES.BUFFERING || this.state === PLAYBACK_STATES.RECOVERING) {
        if (elapsed > this.BUFFER_TIMEOUT_MS) {
          this.handleRecoverableError('BUFFER_TIMEOUT', `Buffering stalled for ${Math.round(elapsed / 1000)}s`, song);
        }
        return;
      }

      if (this.state === PLAYBACK_STATES.PLAYING) {
        const paused = ytActive ? false : (audioPlayer ? audioPlayer.paused : true);
        if (paused) {
          setPlayState(false);
          this.transition(PLAYBACK_STATES.PAUSED);
          return;
        }
        const cur = this._currentPos();
        const dur = this._currentDur();
        if (dur > 0 && cur >= dur - 0.5) return;
        if (Math.abs(cur - this.lastObservedTime) >= 0.05) {
          this.lastObservedTime = cur;
          this.lastProgressAt = now;
        } else if (now - this.lastProgressAt >= this.STALL_MS) {
          this.handleRecoverableError('POSITION_STALLED', `Position frozen at ${cur.toFixed(1)}s`, song);
        }
      }
    },

    async classifyStreamError(song, token) {
      if (!song || song.isLocal || song.isDownloaded || song.isCloud) {
        return { retryable: !song?.isLocal && !song?.isDownloaded, code: 'MEDIA_ERR', message: '' };
      }
      if (!navigator.onLine) {
        return { retryable: false, offline: true, code: 'OFFLINE', message: 'No internet connection' };
      }
      if (this.probeController) {
        try { this.probeController.abort(); } catch {}
      }
      const ac = new AbortController();
      this.probeController = ac;
      const timer = setTimeout(() => ac.abort(), 4500);
      try {
        const _q = [`quality=${encodeURIComponent(audioQuality)}`, `t=${Date.now()}`];
        if (song.title) _q.push(`title=${encodeURIComponent(String(song.title).slice(0, 100))}`);
        if (song.channel) _q.push(`artist=${encodeURIComponent(String(song.channel).slice(0, 80))}`);
        const probeUrl = `/api/stream/${encodeURIComponent(song.id)}?${_q.join('&')}`;
        const res = await fetch(probeUrl, {
          method: 'GET',
          headers: { Range: 'bytes=0-63' },
          signal: ac.signal,
          cache: 'no-store',
        });
        if (!this.isCurrentToken(token, song)) return { cancelled: true };
        const ct = String(res.headers.get('content-type') || '').toLowerCase();
        if (res.status === 200 || res.status === 206) {
          if (ct.startsWith('text/html') || ct.includes('application/json') || ct.startsWith('text/plain')) {
            return { retryable: true, code: 'INVALID_CONTENT_TYPE', message: `Unexpected ${ct}` };
          }
          return { retryable: true, code: 'TRANSIENT_STREAM', message: '' };
        }
        let body = null;
        if (ct.includes('application/json')) {
          try { body = await res.json(); } catch {}
        }
        try { if (res.body && res.body.cancel) res.body.cancel(); } catch {}
        if (body && body.retryable === false) {
          return { retryable: false, code: body.code || `HTTP_${res.status}`, message: body.error || 'Track unavailable' };
        }
        if (res.status === 400 || res.status === 404 || res.status === 422) {
          return { retryable: false, code: `HTTP_${res.status}`, message: (body && body.error) || 'Track unavailable' };
        }
        return { retryable: true, code: `HTTP_${res.status}`, message: (body && body.error) || `HTTP ${res.status}` };
      } catch (e) {
        if (!this.isCurrentToken(token, song)) return { cancelled: true };
        return { retryable: true, code: 'NETWORK_PROBE', message: e && e.message };
      } finally {
        clearTimeout(timer);
        if (this.probeController === ac) this.probeController = null;
      }
    },

    async handleRecoverableError(kind, message, song = currentSong, { probe = false } = {}) {
      if (!song || currentSong !== song) return;
      if (this.retryTimer) return;
      const token = this.sessionToken;
      this.logError(kind, message, song.id);

      if (song.isLocal || song.isDownloaded) {
        setPlayState(false);
        this.transition(PLAYBACK_STATES.FAILED, { reason: message || kind, songId: song.id });
        toast(`Could not play "${String(song.title || 'local track').slice(0, 24)}" — file may be corrupt or missing.`);
        return;
      }

      if (!navigator.onLine) {
        this.savedRecoverTime = Math.max(this.savedRecoverTime, this._currentPos());
        this.pausedByNetwork = true;
        setPlayState(false);
        this.transition(PLAYBACK_STATES.RECOVERING);
        toast('📡 Connection lost — waiting to resume automatically…');
        return;
      }

      const curPos = this._currentPos();
      if (curPos > 1) this.savedRecoverTime = curPos;

      if (probe && !song.isCloud && this.retryCount === 0) {
        const cls = await this.classifyStreamError(song, token);
        if (!this.isCurrentToken(token, song) || cls.cancelled) return;
        if (cls.offline) {
          this.pausedByNetwork = true;
          setPlayState(false);
          this.transition(PLAYBACK_STATES.RECOVERING);
          toast('📡 Connection lost — waiting to resume automatically…');
          return;
        }
        if (cls.retryable === false) {
          this.logError(cls.code, cls.message, song.id);
          setPlayState(false);
          this.transition(PLAYBACK_STATES.FAILED, { reason: cls.message || cls.code, songId: song.id });
          this._showErrorActions(song, token, cls.message || 'Track unavailable');
          return;
        }
      }

      if (song.isCloud) {
        if (this.retryCount >= 1) {
          setPlayState(false);
          this.transition(PLAYBACK_STATES.FAILED, { reason: 'Cloud stream unavailable', songId: song.id });
          this._showErrorActions(song, token, `Cloud stream unavailable for "${(song.title || 'track').slice(0, 22)}".`);
          return;
        }
        this.retryCount++;
        this.transition(PLAYBACK_STATES.RECOVERING);
        let freshUrl = null;
        try { freshUrl = await CloudMusicEngine.getStreamUrl(song.id); } catch {}
        if (!this.isCurrentToken(token, song)) return;
        if (freshUrl) {
          song.streamUrl = freshUrl;
          this._reloadAudioAt(song, freshUrl, this.savedRecoverTime, token);
          return;
        }
        return this.handleRecoverableError('CLOUD_UNAVAILABLE', 'No stream URL returned', song);
      }

      if (this.retryCount >= this.MAX_RETRIES) {
        const isYtId = typeof song.id === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(song.id);
        if (isYtId && typeof YouTubeDirectPlayer !== 'undefined' && navigator.onLine && !YouTubeDirectPlayer.isActive) {
          console.info('[PlaybackController] Exhausted stream retry, falling back to YouTubeDirectPlayer for', song.id);
          this.retryCount = 0;
          this.transition(PLAYBACK_STATES.LOADING);
          if (typeof actionToast === 'function') {
            actionToast(`Stream unavailable — using embedded player`, [{ label: 'Skip', onClick: () => this.next() }], 4500);
          } else {
            toast(`Stream unavailable — switching to embedded player`);
          }
          YouTubeDirectPlayer.play(song.id);
          return;
        }
        setPlayState(false);
        this.transition(PLAYBACK_STATES.FAILED, { reason: 'All playback sources failed', songId: song.id });
        this._showErrorActions(song, token, `Could not play "${(song.title || 'track').slice(0, 22)}".`);
        return;
      }

      this.retryCount++;
      const baseDelay = this.retryCount === 1 ? 450 : 1200;
      const jitter = Math.round(baseDelay * (0.85 + Math.random() * 0.3));
      this.transition(PLAYBACK_STATES.RECOVERING);
      setPlayState(false);
      toast(`🔄 Retrying stream… (${this.retryCount}/${this.MAX_RETRIES})`);

      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        if (!this.isCurrentToken(token, song)) return;
        const _q = [`quality=${encodeURIComponent(audioQuality)}`, `retry=${this.retryCount}`, `t=${Date.now()}`];
        if (song.title) _q.push(`title=${encodeURIComponent(String(song.title).slice(0, 100))}`);
        if (song.channel) _q.push(`artist=${encodeURIComponent(String(song.channel).slice(0, 80))}`);
        const freshSrc = `/api/stream/${encodeURIComponent(song.id)}?${_q.join('&')}`;
        this._reloadAudioAt(song, freshSrc, this.savedRecoverTime, token);
      }, jitter);
    },

    _showErrorActions(song, token, msg) {
      if (typeof actionToast === 'function') {
        const actions = [{
          label: 'Retry',
          onClick: () => {
            if (currentSong && currentSong.id === song.id) {
              this.retryCount = 0;
              const fresh = song.isCloud ? (song.streamUrl || '') : `/api/stream/${encodeURIComponent(song.id)}?quality=${encodeURIComponent(audioQuality)}&retry=1&t=${Date.now()}`;
              if (fresh) this._reloadAudioAt(song, fresh, this.savedRecoverTime, this.sessionToken);
              else playSong(song);
            }
          }
        }];
        if (queue.length > 1) actions.push({ label: 'Skip', onClick: () => this.next() });
        actionToast(`⚠️ ${msg}`, actions, 8000);
      } else {
        toast(`⚠️ ${msg}`);
      }
    },

    _reloadAudioAt(song, src, resumeTime, token) {
      if (!this.isCurrentToken(token, song)) return;
      if (typeof YouTubeDirectPlayer !== 'undefined' && YouTubeDirectPlayer.isActive) {
        YouTubeDirectPlayer.stop();
      }
      if (resumeTime > 1) {
        const onReady = () => {
          audioPlayer.removeEventListener('canplay', onReady);
          if (!this.isCurrentToken(token, song)) return;
          if (Number.isFinite(audioPlayer.duration) && audioPlayer.duration > resumeTime + 1) {
            try { audioPlayer.currentTime = resumeTime; } catch {}
          }
        };
        audioPlayer.addEventListener('canplay', onReady, { once: true });
      }
      audioPlayer.src = src;
      startPlayback(song);
    },

    onNetworkChange(online) {
      if (!online) {
        if (currentSong && !currentSong.isLocal && !currentSong.isDownloaded &&
            (this.state === PLAYBACK_STATES.PLAYING || this.state === PLAYBACK_STATES.BUFFERING || this.state === PLAYBACK_STATES.LOADING)) {
          this.savedRecoverTime = Math.max(this.savedRecoverTime, this._currentPos());
          this.pausedByNetwork = true;
          this.cancelPending();
          this.transition(PLAYBACK_STATES.RECOVERING);
          toast('📡 Offline — playback will resume automatically when back online.');
        }
        return;
      }
      if (this.pausedByNetwork && currentSong && !currentSong.isLocal && !currentSong.isDownloaded) {
        this.pausedByNetwork = false;
        this.retryCount = 0;
        const token = this.sessionToken;
        toast('🌐 Back online — resuming playback…');
        const resumeSrc = currentSong.isCloud
          ? (currentSong.streamUrl || '')
          : `/api/stream/${encodeURIComponent(currentSong.id)}?quality=${audioQuality}&retry=1&t=${Date.now()}`;
        if (resumeSrc) {
          this._reloadAudioAt(currentSong, resumeSrc, this.savedRecoverTime, token);
        } else {
          playSong(currentSong);
        }
      }
    },

    onPowerResume() {
      if (!currentSong) return;
      this.lastProgressAt = Date.now();
      if (this.pausedByNetwork && navigator.onLine) {
        this.onNetworkChange(true);
        return;
      }
      if (this.state === PLAYBACK_STATES.PLAYING && audioPlayer && !audioPlayer.paused && !audioPlayer.ended) {
        this.lastObservedTime = -1;
        this.startMonitor();
      }
    },

    onServerRecovered() {
      if (!currentSong || currentSong.isLocal || currentSong.isDownloaded || currentSong.isCloud) return;
      if (this.state === PLAYBACK_STATES.RECOVERING || this.state === PLAYBACK_STATES.FAILED) {
        this.retryCount = 0;
        const token = this.sessionToken;
        const freshSrc = `/api/stream/${encodeURIComponent(currentSong.id)}?quality=${audioQuality}&retry=1&t=${Date.now()}`;
        this._reloadAudioAt(currentSong, freshSrc, this.savedRecoverTime, token);
      }
    },

    pause({ fromFocus = false, source = null } = {}) {
      const pauseSource = source || (fromFocus ? 'focus' : 'user');
      this.lastPauseSource = pauseSource;
      this.expectedPauseSource = pauseSource;
      if (typeof PlaybackDiagnostics !== 'undefined') {
        PlaybackDiagnostics.record('controller.pause', { pauseSource });
      }
      if (fromFocus && this.state === PLAYBACK_STATES.PLAYING) this.pausedByFocus = true;
      else if (!fromFocus) this.pausedByFocus = false;
      this.cancelPending();
      if (typeof YouTubeDirectPlayer !== 'undefined' && YouTubeDirectPlayer.isActive) {
        YouTubeDirectPlayer.pause();
      } else if (audioPlayer && !audioPlayer.paused) {
        audioPlayer.pause();
      }
      setPlayState(false);
      this.transition(PLAYBACK_STATES.PAUSED);
    },

    toggle({ source = 'user' } = {}) {
      if (typeof togglePlayPause === 'function') {
        togglePlayPause(source);
      }
    },

    next() {
      if (typeof playNext === 'function') playNext();
    },

    prev() {
      if (typeof playPrev === 'function') playPrev();
    },

    resume({ fromFocus = false } = {}) {
      if (fromFocus && !this.pausedByFocus) return;
      this.pausedByFocus = false;
      if (!currentSong) return;
      if (typeof YouTubeDirectPlayer !== 'undefined' && YouTubeDirectPlayer.isActive) {
        this.transition(PLAYBACK_STATES.LOADING);
        YouTubeDirectPlayer.resume();
        return;
      }
      if (!audioPlayer || !audioPlayer.getAttribute('src')) {
        playSong(currentSong);
        return;
      }
      if (this.state === PLAYBACK_STATES.FAILED) {
        this.retryCount = 0;
        const token = this.sessionToken;
        const src = currentSong.isLocal || currentSong.isDownloaded || currentSong.isCloud
          ? audioPlayer.src
          : `/api/stream/${encodeURIComponent(currentSong.id)}?quality=${audioQuality}&retry=1&t=${Date.now()}`;
        this._reloadAudioAt(currentSong, src, this.savedRecoverTime, token);
        return;
      }
      EqualizerManager.resumeContext();
      this.transition(PLAYBACK_STATES.LOADING);
      startPlayback(currentSong);
    },

    duck(factor = 0.25) {
      try {
        if (audioPlayer) audioPlayer.volume = Math.max(0, Math.min(steadyVolume(), steadyVolume() * factor));
      } catch {}
    },

    unduck() {
      try {
        if (audioPlayer) audioPlayer.volume = steadyVolume();
      } catch {}
    },

    stop({ source = 'user' } = {}) {
      this.lastPauseSource = source;
      this.expectedPauseSource = source;
      this.cancelPending();
      this.stopMonitor();
      this.pausedByNetwork = false;
      this.pausedByFocus = false;
      this.savedRecoverTime = 0;
      if (typeof YouTubeDirectPlayer !== 'undefined' && YouTubeDirectPlayer.isActive) {
        YouTubeDirectPlayer.stop();
      }
      if (audioPlayer) {
        try { audioPlayer.pause(); } catch {}
        try { audioPlayer.currentTime = 0; } catch {}
      }
      setPlayState(false);
      this.transition(PLAYBACK_STATES.IDLE);
    },

    seekTo(sec) {
      const target = Math.max(0, Number(sec) || 0);
      const d = this._currentDur();
      const clamped = d > 0 ? Math.min(d - 0.2, target) : target;
      pendingSeekTarget = clamped;
      pendingSeekExpiry = Date.now() + 2500;
      if (typeof YouTubeDirectPlayer !== 'undefined' && YouTubeDirectPlayer.isActive) {
        YouTubeDirectPlayer.seek(clamped);
      } else if (audioPlayer) {
        try { audioPlayer.currentTime = clamped; } catch {}
      }
      if (npCurrentTime) npCurrentTime.textContent = fmtTime(clamped);
      if (d > 0 && npProgressFill && npProgressThumb) {
        const p = Math.max(0, Math.min(100, (clamped / d) * 100));
        npProgressFill.style.width = p + '%';
        npProgressThumb.style.left = p + '%';
      }
    },
  };
  window.PlaybackController = PlaybackController;

  // Backwards-compatible facade delegating to the unified PlaybackController.
  const StreamWatchdog = {
    reset() { PlaybackController.cancelPending(); PlaybackController.retryCount = 0; },
    onTrackChange() { PlaybackController.lastObservedTime = -1; },
    clearStallTimer() { PlaybackController.cancelPending(); },
    onStalled() {
      if (currentSong && !currentSong.isLocal && !currentSong.isDownloaded &&
          PlaybackController.state !== PLAYBACK_STATES.PAUSED &&
          PlaybackController.state !== PLAYBACK_STATES.IDLE &&
          PlaybackController.state !== PLAYBACK_STATES.FAILED) {
        PlaybackController.transition(PLAYBACK_STATES.BUFFERING);
      }
    },
    onWaiting() {
      if (currentSong && PlaybackController.state === PLAYBACK_STATES.PLAYING) {
        PlaybackController.transition(PLAYBACK_STATES.BUFFERING);
      }
    },
    onPlaying() {
      PlaybackController.cancelPending();
      PlaybackController.retryCount = 0;
      PlaybackController.savedRecoverTime = 0;
      PlaybackController.transition(PLAYBACK_STATES.PLAYING);
    },
    onCanPlay() {
      if (PlaybackController.state === PLAYBACK_STATES.INITIALIZING ||
          PlaybackController.state === PLAYBACK_STATES.LOADING ||
          PlaybackController.state === PLAYBACK_STATES.BUFFERING) {
        PlaybackController.lastProgressAt = Date.now();
      }
    },
    attemptReconnect() {
      PlaybackController.handleRecoverableError('MANUAL_RECONNECT', 'Stream watchdog reconnect', currentSong);
    },
  };

  /* ================================================================
     QUERY CLEANER — Auto-fix common music search typos
     Client-side dictionary of frequent misspellings for music searches.
     No external API needed, zero latency added.
     ================================================================ */
  const QueryCleaner = {
    enabled: Storage.get('autoFixSearch', true) !== false,
    lastCorrected: null,

    // Common music artist/term misspellings
    corrections: {
      'arjit': 'arijit', 'arjit singh': 'arijit singh', 'arjith': 'arijit',
      'emimem': 'eminem', 'eminam': 'eminem', 'emniem': 'eminem',
      'bts': 'BTS', 'blackpink': 'BLACKPINK',
      'coldpaly': 'coldplay', 'codplay': 'coldplay',
      'imagin dragons': 'imagine dragons', 'imgaine dragons': 'imagine dragons',
      'ed sheran': 'ed sheeran', 'ed sheeren': 'ed sheeran', 'ed sheerin': 'ed sheeran',
      'tayler swift': 'taylor swift', 'talor swift': 'taylor swift',
      'billie eilsh': 'billie eilish', 'billie elish': 'billie eilish',
      'weeknd': 'the weeknd', 'wekknd': 'the weeknd',
      'marron 5': 'maroon 5', 'marroon 5': 'maroon 5',
      'linkin park': 'linkin park', 'linken park': 'linkin park', 'linkn park': 'linkin park',
      'beyonce': 'beyoncé', 'beyonc': 'beyoncé',
      'rhianna': 'rihanna', 'riahna': 'rihanna',
      'adelle': 'adele',
      'arianna grande': 'ariana grande', 'ariana grand': 'ariana grande',
      'drake ': 'drake', 'drak ': 'drake',
      'jutin bieber': 'justin bieber', 'justine bieber': 'justin bieber', 'justin beiber': 'justin bieber',
      'selena gomaz': 'selena gomez', 'selna gomez': 'selena gomez',
      'shawn mendes': 'shawn mendes', 'shaun mendes': 'shawn mendes',
      'dua lipa': 'dua lipa', 'dua lippa': 'dua lipa',
      'bad buny': 'bad bunny', 'bad banny': 'bad bunny',
      'the chainsmoker': 'the chainsmokers', 'chainsmoker': 'the chainsmokers',
      'marshmello': 'marshmello', 'marshmallow dj': 'marshmello',
      'post malon': 'post malone', 'post malone': 'post malone',
      'kayne west': 'kanye west', 'kanye': 'kanye west',
      'neha kakker': 'neha kakkar', 'neha kakar': 'neha kakkar',
      'atif aslm': 'atif aslam', 'aatif aslam': 'atif aslam',
      'shreya ghosal': 'shreya ghoshal', 'shreya goshal': 'shreya ghoshal',
      'pritam': 'pritam', 'preetam': 'pritam',
      'ar rehman': 'a.r. rahman', 'ar rahman': 'a.r. rahman',
      'honey sing': 'honey singh', 'yo yo honey': 'yo yo honey singh',
      'badshaah': 'badshah', 'baadshah singer': 'badshah',
      // Common word fixes
      'favourit': 'favorite', 'favourites': 'favorites',
      'musci': 'music', 'muisc': 'music', 'muscic': 'music',
      'snog': 'song', 'snogs': 'songs', 'sonds': 'songs',
      'bollwood': 'bollywood', 'bolywood': 'bollywood',
      'playlis': 'playlist', 'plalist': 'playlist',
      'romanitc': 'romantic', 'romanic': 'romantic',
      'acustic': 'acoustic', 'accoustic': 'acoustic',
      'instramental': 'instrumental', 'instrumetal': 'instrumental',
      'unpluged': 'unplugged', 'unplgged': 'unplugged',
      'lates': 'latest', 'latset': 'latest',
      'tredning': 'trending', 'trendig': 'trending',
    },

    clean(query) {
      if (!this.enabled || !query) return query;
      let cleaned = query.trim().replace(/\s+/g, ' ');
      const lower = cleaned.toLowerCase();
      this.lastCorrected = null;

      // Check exact match first
      if (this.corrections[lower]) {
        this.lastCorrected = this.corrections[lower];
        return this.lastCorrected;
      }

      // Check word-by-word
      let changed = false;
      const words = cleaned.split(' ');
      const fixedWords = words.map(w => {
        const wl = w.toLowerCase();
        if (this.corrections[wl] && this.corrections[wl].indexOf(' ') === -1) {
          changed = true;
          // Preserve original casing style if the word was capitalized
          if (w[0] === w[0].toUpperCase()) {
            return this.corrections[wl][0].toUpperCase() + this.corrections[wl].slice(1);
          }
          return this.corrections[wl];
        }
        return w;
      });

      if (changed) {
        this.lastCorrected = fixedWords.join(' ');
        return this.lastCorrected;
      }

      // Check multi-word phrases
      for (const [bad, good] of Object.entries(this.corrections)) {
        if (bad.includes(' ') && lower.includes(bad)) {
          cleaned = cleaned.replace(new RegExp(bad.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), good);
          this.lastCorrected = cleaned;
          changed = true;
        }
      }

      return cleaned;
    },
  };

  /* ================================================================
     SESSION MANAGER — Fresh Start / Memory Refresh
     Archives current session to server and clears ephemeral state
     while preserving persistent user data (likes, playlists, settings).
     ================================================================ */
  const SessionManager = {
    async freshStart() {
      const confirmMsg = 'This will archive your current queue, history, and search history, then start fresh. Your playlists, liked songs, and settings will be preserved.\n\nContinue?';
      if (!(await showConfirmDialog({ title: 'Fresh Start', message: confirmMsg, confirmText: 'Archive & Reset' }))) return;

      toast('\ud83d\udce6 Archiving session...');

      // Collect session data to archive
      const sessionData = {
        queue: queue.map(s => ({ id: s.id, title: s.title, channel: s.channel })),
        history: history.slice(0, 100),
        searchHistory: searchHistory.slice(0, 50),
        currentSong: currentSong ? { id: currentSong.id, title: currentSong.title } : null,
        playCounts: { ...playCounts },
        totalListenMinutes: Storage.get('totalListenMinutes', 0),
      };

      // Archive to server
      try {
        await fetch('/api/archive-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(sessionData),
        });
      } catch (e) {
        console.warn('[SessionManager] Archive failed, continuing with local reset:', e.message);
      }

      // Stop playback
      try {
        audioPlayer.pause();
        audioPlayer.removeAttribute('src');
        audioPlayer.load();
      } catch (e) {}

      // Clear ephemeral state from localStorage
      const ephemeralKeys = [
        'queue', 'history', 'searchHistory', 'resume',
        'cached_recommendations', 'playCounts',
      ];
      ephemeralKeys.forEach(key => {
        try { localStorage.removeItem('mf_' + key); } catch (e) {}
      });

      // Persistent keys preserved: likes, dislikes, playlists, theme, quality,
      // volume, shuffle, repeat, orb, crossfade, autoQueue, autoFixSearch,
      // accent, totalListenMinutes

      toast('\u2705 Session archived! Reloading...');
      setTimeout(() => window.location.reload(), 800);
    },
  };

  // Anything persisted by an older build (or a partially-written sync) can be
  // the wrong shape. Normalize once here so no renderer has to defend itself.
  if (!Array.isArray(likedSongs)) likedSongs = [];
  if (!Array.isArray(dislikedSongs)) dislikedSongs = [];
  if (!Array.isArray(playlists)) playlists = [];
  if (!Array.isArray(history)) history = [];
  if (!Array.isArray(searchHistory)) searchHistory = [];
  likedSongs = likedSongs.filter(s => s && s.id);
  dislikedSongs = dislikedSongs.filter(s => s && s.id);
  // A hand-edited or synced userData.json can carry a non-object here, and a
  // negative/NaN count would render as "NaN plays" forever.
  if (!playCounts || typeof playCounts !== 'object' || Array.isArray(playCounts)) playCounts = {};
  else {
    playCounts = Object.keys(playCounts).reduce((acc, id) => {
      const n = Math.floor(Number(playCounts[id]));
      if (id && Number.isFinite(n) && n > 0) acc[id] = n;
      return acc;
    }, {});
  }
  playlists = playlists.filter(p => p && p.id).map(p => Object.assign({}, p, {
    songs: Array.isArray(p.songs) ? p.songs.filter(s => s && s.id) : []
  }));
  history = history.filter(h => h && h.song && h.song.id);
  searchHistory = normalizeSearchHistory(searchHistory);
  let playStartTime = null;
  let activeHistoryEntry = null;
  let addToPlaylistSong = null; // song being added

  /* ================================================================
     DOM REFS
     ================================================================ */
  let audioPlayer = $('#audioPlayer');
  window.audioPlayer = audioPlayer;
  const searchInput = $('#searchInput');
  const searchClear = $('#searchClear');
  const searchLoading = $('#searchLoading');
  const searchSuggestions = $('#searchSuggestions');
  const lyricsModeBtn = $('#lyricsModeBtn');
  const lyricsSearchBanner = $('#lyricsSearchBanner');
  const lsbActivateBtn = $('#lsbActivateBtn');
  const resultsGrid = $('#resultsGrid');
  const resultsTitle = $('#resultsTitle');
  const resultsHeader = $('#resultsHeader');
  const playAllBtn = $('#playAllBtn');
  const toastContainer = $('#toastContainer');
  const bgAnimation = $('#bgAnimation');

  // Pages
  const pages = { home: $('#pageHome'), search: $('#pageSearch'), library: $('#pageLibrary'), profile: $('#pageProfile'), mood: $('#pageMood'), charts: $('#pageCharts'), trending: $('#pageTrending'), 'ai-discover': $('#pageAiDiscover') };
  const navLinks = $$('.nav-link');

  // Now playing
  const nowPlayingBar = $('#nowPlayingBar');
  const npThumbnail = $('#npThumbnail');
  const npTitle = $('#npTitle');
  const npChannel = $('#npChannel');
  const playPauseBtn = $('#playPauseBtn');
  const npCurrentTime = $('#npCurrentTime');
  const npDuration = $('#npDuration');
  const npProgressBar = $('#npProgressBar');
  const npProgressFill = $('#npProgressFill');
  const npProgressThumb = $('#npProgressThumb');
  const npVolumeBar = $('#npVolumeBar');
  const npVolumeFill = $('#npVolumeFill');
  const npVolumeThumb = $('#npVolumeThumb');

  // Queue
  const queueSidebar = $('#queueSidebar');
  const queueBadge = $('#queueBadge');
  const queueList = $('#queueList');
  /* ================================================================
     YOUTUBE DIRECT FALLBACK ENGINE
     When cloud servers (Render, VPS) encounter YouTube datacenter IP
     blocks on /api/stream, this engine plays the track directly in the
     client browser/mobile WebView using YouTube's official IFrame Player API.
     ================================================================ */
  const YouTubeDirectPlayer = {
    player: null,
    isReady: false,
    isActive: false,
    timer: null,
    currentVideoId: null,
    consecutiveErrors: 0,

    init() {
      if (this.player) return;
      if (window.YT && window.YT.Player) {
        this.setupPlayer();
      } else {
        const oldReady = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = () => {
          if (typeof oldReady === 'function') oldReady();
          this.setupPlayer();
        };
      }
    },

    setupPlayer() {
      try {
        const target = document.getElementById('ytFallbackPlayer');
        if (!target) return;
        this.player = new YT.Player('ytFallbackPlayer', {
          height: '240',
          width: '240',
          videoId: '',
          host: 'https://www.youtube-nocookie.com',
          playerVars: {
            autoplay: 1,
            controls: 0,
            disablekb: 1,
            fs: 0,
            playsinline: 1,
            rel: 0,
            modestbranding: 1,
            enablejsapi: 1,
            origin: window.location.origin || 'http://127.0.0.1:8765'
          },
          events: {
            onReady: () => {
              this.isReady = true;
              this.setVolume(volume);
              if (this.currentVideoId && this.isActive) {
                try {
                  this.player.loadVideoById(this.currentVideoId);
                  this.player.playVideo();
                } catch (e) {}
              }
            },
            onStateChange: (e) => {
              if (!this.isActive) return;
              if (e.data === YT.PlayerState.PLAYING) {
                this.consecutiveErrors = 0;
                setPlayState(true);
                PlaybackController.transition(PLAYBACK_STATES.PLAYING);
                this.startTimer();
              } else if (e.data === YT.PlayerState.BUFFERING) {
                PlaybackController.transition(PLAYBACK_STATES.BUFFERING);
              } else if (e.data === YT.PlayerState.PAUSED) {
                setPlayState(false);
                PlaybackController.transition(PLAYBACK_STATES.PAUSED);
                this.stopTimer();
              } else if (e.data === YT.PlayerState.ENDED) {
                this.stopTimer();
                this.isActive = false;
                onEnd();
              }
            },
            onError: (err) => {
              console.warn('[YT Direct Player Error]', err);
              this.stopTimer();
              this.isActive = false;
              PlaybackController.logError('YT_IFRAME_ERROR', String(err && err.data), this.currentVideoId);
              this.consecutiveErrors = (this.consecutiveErrors || 0) + 1;
              if (this.consecutiveErrors < 2 && queue.length > 1) {
                PlaybackController.transition(PLAYBACK_STATES.FAILED, { reason: 'YT iframe error' });
                toast(`Track unavailable on direct stream, trying next...`);
                setTimeout(() => { if (currentSong) playNext(); }, 1500);
              } else {
                this.consecutiveErrors = 0;
                setPlayState(false);
                PlaybackController.transition(PLAYBACK_STATES.FAILED, { reason: 'YT iframe errors exhausted' });
                toast(`⚠️ Playback stopped. Tap any song to play.`);
              }
            }
          }
        });
      } catch (err) {
        console.warn('[YT Direct Setup Error]', err);
      }
    },

    play(videoId) {
      if (!navigator.onLine || typeof window.YT === 'undefined') {
        this.isActive = false;
        this.currentVideoId = null;
        setPlayState(false);
        toast('⚠️ Offline or direct stream unavailable. Play from Downloaded Songs or Local Files.');
        return;
      }
      this.init();
      this.isActive = true;
      this.currentVideoId = videoId;
      try {
        audioPlayer.pause();
        audioPlayer.removeAttribute('src');
      } catch (e) {}

      if (this.player && this.isReady) {
        try {
          this.setVolume(volume);
          PlaybackController.transition(PLAYBACK_STATES.LOADING);
          this.player.loadVideoById(videoId);
          this.player.playVideo();
          this.startTimer();
        } catch (e) {
          console.warn('[YT Direct Play Error]', e);
          this.isActive = false;
          setPlayState(false);
          PlaybackController.transition(PLAYBACK_STATES.FAILED, { reason: e && e.message });
        }
      } else {
        // Queue the track so onReady starts playback immediately instead of failing with a toast.
        this.isActive = true;
        this.currentVideoId = videoId;
        PlaybackController.transition(PLAYBACK_STATES.LOADING);
        toast('▶ Preparing direct stream…');
      }
    },

    stop() {
      this.isActive = false;
      this.currentVideoId = null;
      this.stopTimer();
      if (this.player && this.isReady) {
        try { this.player.stopVideo(); } catch (e) {}
      }
    },

    pause() {
      if (this.player && this.isReady) {
        try { this.player.pauseVideo(); } catch (e) {}
      }
      setPlayState(false);
      this.stopTimer();
    },

    resume() {
      if (this.player && this.isReady) {
        try {
          PlaybackController.transition(PLAYBACK_STATES.LOADING);
          this.player.playVideo();
        } catch (e) {}
        this.startTimer();
      }
    },

    seek(seconds) {
      if (this.player && this.isReady) {
        try { this.player.seekTo(seconds, true); } catch (e) {}
      }
      onTimeUpdate();
    },

    getCurrentTime() {
      if (this.player && this.isReady && typeof this.player.getCurrentTime === 'function') {
        try { return this.player.getCurrentTime() || 0; } catch (e) {}
      }
      return 0;
    },

    getDuration() {
      if (this.player && this.isReady && typeof this.player.getDuration === 'function') {
        try { return this.player.getDuration() || 0; } catch (e) {}
      }
      return 0;
    },

    setVolume(vol) {
      if (this.player && this.isReady && typeof this.player.setVolume === 'function') {
        try { this.player.setVolume(Math.round(vol * 100)); } catch (e) {}
      }
    },

    startTimer() {
      this.stopTimer();
      this.timer = setInterval(() => {
        if (this.isActive) {
          onTimeUpdate();
        }
      }, 250);
    },

    stopTimer() {
      if (this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
    }
  };

  /* ================================================================
     INIT
     ================================================================ */
  function init() {
    YouTubeDirectPlayer.init();
    createOrbs();
    applyTheme(currentTheme);
    if (audioPlayer) audioPlayer.volume = volume;
    updateVolumeUI();
    if (isShuffle && $('#shuffleBtn')) $('#shuffleBtn').classList.add('active');
    if (repeatMode !== 'off' && $('#repeatBtn')) { $('#repeatBtn').classList.add('active'); updateRepeatIcon(); }
    updateQualityLabel();
    bindEvents();
    navigateTo('home');
    renderHomePage();

    // Advanced Apple Orb, PiP & Focus Modules
    AppleOrbController.init();
    CanvasPiPManager.init();
    PomodoroManager.init();
    setupMediaSessionHandlers();

    // Advanced Audio DSP Equalizer, Audio Output Device Router, Local Files, Sleep Timer & Theme Studio
    EqualizerManager.init();
    AudioOutputManager.init();
    LocalFileManager.init();
    DownloadedSongsManager.init();
    document.body.dataset.activePage = 'home';
    SleepTimerManager.init();
    ThemeStudioManager.init();
    DynamicIslandHeaderManager.init();
    MoodFlowManager.init();
    SpotifyMobileController.init();
    // After SleepTimerManager: tick() reads its fadeInterval to stay out of its way.
    CrossfadeManager.init();
    // One delegated listener for the whole suggestions dropdown, bound once.
    SuggestionEngine.init();
    BrowseTabs.init();
    VoiceAssistant.init();
    RubyVoiceUI.init();
    DownloadOptionsManager.init();
    YouTubeLinkManager.init();

    // 120FPS Audio Engine & Superior Features Initializers
    IndexedDBCache.init();
    DualBufferEngine.init();
    QueuePreloader.init();
    SyncedLyricsManager.init();
    AmbientThemeExtractor.init();
    SmartMoodMixer.init();
    DailyDiaryManager.init();
    AppUpdateManager.init();
    SwipeGestureManager.init();

    // Instant cache hydration: render home from localStorage before network
    const cachedRecs = Storage.get('cached_recommendations', null);
    if (cachedRecs && Array.isArray(cachedRecs) && cachedRecs.length > 0) {
      // Filtered here too: the cache was written before the most recent dislikes,
      // so without this a just-disliked track reappears on every reload.
      recommendedSongs = dropDisliked(cachedRecs);
      const grid = $('#recommendedGrid');
      if (grid) renderRecommendationCards(grid, recommendedSongs);
    }

    // Auto-restore saved likes and playlists from disk database
    Storage.syncFromServer();

    // Restore persisted queue & playback position (paused unless ?autoplay=1)
    ResumeManager.restoreQueueState();

    // Launched from the desktop shortcut (which appends ?autoplay=1): pick up
    // where the last session stopped. Deferred one frame-ish so the UI paints
    // first — starting a network stream on the same tick makes the window feel
    // slow to appear.
    if (ResumeManager.wantsAutoplay()) {
      setTimeout(() => ResumeManager.autoplay(), 250);
    }
  }

  function createOrbs() {
    // Low-end / Neo-Brutalist: static flat canvas, zero blurred animated orbs.
    const lowEnd = (navigator.deviceMemory && navigator.deviceMemory <= 4)
      || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4)
      || Storage.get('reduce_effects', false) === true
      || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    document.documentElement.classList.toggle('low-end-mode', !!lowEnd);
    if (document.body) document.body.classList.add('is-paused');
    if (bgAnimation) bgAnimation.innerHTML = '';
  }

  /* ================================================================
     THEME
     ================================================================ */
  function applyTheme(theme) {
    currentTheme = theme || 'dark';
    document.documentElement.setAttribute('data-theme', currentTheme);
    document.body.setAttribute('data-theme', currentTheme);
    Storage.set('theme', currentTheme);
    const sun = $('.icon-sun');
    const moon = $('.icon-moon');
    if (sun && moon) {
      if (currentTheme === 'light') {
        sun.style.display = 'none';
        moon.style.display = '';
      } else {
        sun.style.display = '';
        moon.style.display = 'none';
      }
    }
    if ($('#settingTheme')) $('#settingTheme').value = currentTheme;
    if (typeof AmbientThemeExtractor !== 'undefined' && AmbientThemeExtractor.lastPoster) {
      AmbientThemeExtractor.applyVars(AmbientThemeExtractor.lastPoster, AmbientThemeExtractor.lastSource);
    } else {
      const meta = document.getElementById('themeColorMeta') || document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', currentTheme === 'light' ? '#F6F5F1' : (currentTheme === 'oled' ? '#000000' : '#0D0D10'));
    }
    if (typeof ThemeStudioManager !== 'undefined' && typeof ThemeStudioManager.applyAccent === 'function') {
      const savedColor = Storage.get('accent_color', 'indigo');
      ThemeStudioManager.applyAccent(savedColor);
    }
  }

  function toggleLyricsMode(forceState) {
    isLyricsSearchMode = typeof forceState === 'boolean' ? forceState : !isLyricsSearchMode;
    if (lyricsModeBtn) {
      lyricsModeBtn.classList.toggle('active', isLyricsSearchMode);
      lyricsModeBtn.setAttribute('aria-pressed', isLyricsSearchMode ? 'true' : 'false');
    }
    if (lyricsSearchBanner) {
      lyricsSearchBanner.style.display = isLyricsSearchMode ? 'none' : '';
    }
    if (searchInput) {
      if (isLyricsSearchMode) {
        searchInput.placeholder = '✍️ Type any lyrics you remember (e.g. "we could have had it all", "tum hi ho")...';
        toast('🎤 Lyrics Search Active: Type words or lines from the song', 3000);
      } else {
        searchInput.placeholder = 'Search songs, artists, albums...';
      }
      const val = searchInput.value.trim();
      if (val.length >= 2) {
        doSearch(val, { save: false });
      }
    }
  }

  /* ================================================================
     EVENTS
     ================================================================ */
  function bindEvents() {
    // Search & Lyrics Mode
    lyricsModeBtn?.addEventListener('click', () => toggleLyricsMode());
    lsbActivateBtn?.addEventListener('click', () => {
      toggleLyricsMode(true);
      if (searchInput) {
        searchInput.focus();
        searchInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
    searchInput?.addEventListener('input', onSearchInput);
    searchInput?.addEventListener('keydown', (e) => {
      // Arrow / Escape / Enter-on-a-highlighted-row are the dropdown's; a plain
      // Enter or Android keyboard Search key commits the typed query.
      if (SuggestionEngine.onKeydown(e)) return;
      if (e.key === 'Enter' || e.keyCode === 13) {
        e.preventDefault();
        clearTimeout(searchTimeout);
        SuggestionEngine.close();
        doSearch(searchInput.value.trim(), { save: true });
      }
    });
    searchInput?.addEventListener('search', () => {
      clearTimeout(searchTimeout);
      SuggestionEngine.close();
      doSearch(searchInput.value.trim(), { save: true });
    });
    searchInput?.addEventListener('focus', () => SuggestionEngine.onQuery(searchInput.value.trim()));
    document.addEventListener('click', (e) => { if ($('#searchBarWrap') && !$('#searchBarWrap').contains(e.target)) SuggestionEngine.close(); });
    searchClear?.addEventListener('click', clearSearch);

    // Quick tags & browse cards. The cards are delegated from #pageHome: there
    // are 32 of them across four panels, and one listener that reads
    // data-query off the clicked tile behaves identically to 32 handlers
    // without holding 32 closures.
    $$('.tag').forEach(t => t.addEventListener('click', () => { if (searchInput) searchInput.value = t.dataset.query; navigateTo('search'); doSearch(t.dataset.query, { save: true }); }));
    $('#pageHome')?.addEventListener('click', (e) => {
      const card = e.target.closest && e.target.closest('.genre-card');
      if (!card || !card.dataset.query) return;
      if (searchInput) searchInput.value = card.dataset.query;
      if (searchClear) searchClear.classList.add('visible');
      navigateTo('search');
      doSearch(card.dataset.query, { save: true });
    });

    // Nav. Only links that actually name a page navigate — #navFocus is an
    // action link (it opens the Pomodoro modal via PomodoroManager) and has no
    // data-page. Binding it here used to call navigateTo(undefined), which hid
    // every page and left the user staring at a blank app.
    navLinks.forEach(l => {
      if (!l.dataset.page) return;
      l.addEventListener('click', (e) => { e.preventDefault(); navigateTo(l.dataset.page); });
    });

    // Sidebar mobile
    $('#mobileMenuBtn')?.addEventListener('click', toggleMobileSidebar);

    // Mobile player sheet + keyboard help overlay
    bindMobileSheet();
    bindShortcutHelp();
    bindLibraryFilter();

    // Queue
    $('#queueToggleBtn')?.addEventListener('click', toggleQueue);
    $('#queueCloseBtn')?.addEventListener('click', toggleQueue);
    $('#queueClearBtn')?.addEventListener('click', clearQueue);

    // Player
    playPauseBtn?.addEventListener('click', togglePlayPause);
    $('#prevBtn')?.addEventListener('click', playPrev);
    $('#nextBtn')?.addEventListener('click', playNext);
    $('#shuffleBtn')?.addEventListener('click', toggleShuffle);
    $('#repeatBtn')?.addEventListener('click', toggleRepeat);
    $('#muteBtn')?.addEventListener('click', toggleMute);
    $('#npLikeBtn')?.addEventListener('click', () => { if (currentSong) toggleLike(currentSong); });
    $('#npDislikeBtn')?.addEventListener('click', () => { if (currentSong) toggleDislike(currentSong); });
    playAllBtn?.addEventListener('click', () => playAllResults());

    // Progress. These must NOT be passive: startSeek/startVolChange both call
    // preventDefault(), which a passive listener ignores (Chrome logs a warning)
    // — so dragging the seek or volume bar on a phone scrolled the page at the
    // same time as scrubbing.
    npProgressBar?.addEventListener('mousedown', startSeek);
    npProgressBar?.addEventListener('touchstart', startSeek, { passive: false });
    npProgressThumb?.addEventListener('mousedown', startSeek);
    npProgressThumb?.addEventListener('touchstart', startSeek, { passive: false });
    npVolumeBar?.addEventListener('mousedown', startVolChange);
    npVolumeBar?.addEventListener('touchstart', startVolChange, { passive: false });

    // Audio events + safe timestamped diagnostics
    audioPlayer?.addEventListener('timeupdate', () => {
      onTimeUpdate();
      const now = Date.now();
      if (now - PlaybackDiagnostics.lastTimeUpdateLogAt >= 2000) {
        PlaybackDiagnostics.lastTimeUpdateLogAt = now;
        PlaybackDiagnostics.record('timeupdate');
      }
    });
    audioPlayer?.addEventListener('seeked', onSeeked);
    audioPlayer?.addEventListener('loadedmetadata', () => { PlaybackDiagnostics.record('loadedmetadata'); onMeta(); });
    audioPlayer?.addEventListener('ended', () => { PlaybackDiagnostics.record('ended'); onEnd(); });
    audioPlayer?.addEventListener('play', () => { playStartTime = Date.now(); PlaybackDiagnostics.record('play'); CrossfadeManager.onPlay(); if (PlaybackController.state !== PLAYBACK_STATES.PLAYING) PlaybackController.transition(PLAYBACK_STATES.LOADING); });
    audioPlayer?.addEventListener('pause', () => { const src = PlaybackController.expectedPauseSource || (audioPlayer.ended ? 'ended' : (PlaybackController.state === PLAYBACK_STATES.RECOVERING ? 'watchdog' : 'system_or_focus')); PlaybackController.lastPauseSource = src; PlaybackController.expectedPauseSource = null; PlaybackDiagnostics.record('pause', { pauseSource: src }); setPlayState(false); recordListenTime(); ResumeManager.save(); CrossfadeManager.onPause(); if (!audioPlayer.ended && PlaybackController.state !== PLAYBACK_STATES.RECOVERING && PlaybackController.state !== PLAYBACK_STATES.FAILED && PlaybackController.state !== PLAYBACK_STATES.IDLE) PlaybackController.transition(PLAYBACK_STATES.PAUSED); });
    audioPlayer?.addEventListener('error', () => { PlaybackDiagnostics.record('error'); onAudioError(); });
    audioPlayer?.addEventListener('emptied', () => { PlaybackDiagnostics.record('emptied'); });
    audioPlayer?.addEventListener('abort', () => { PlaybackDiagnostics.record('abort'); });

    // Device hardware volume / OS media session / bluetooth headset synchronization
    audioPlayer?.addEventListener('volumechange', () => {
      if (audioPlayer.muted) {
        setMuteIcon(true);
        if (typeof EqualizerManager !== 'undefined' && EqualizerManager.updateVolume) {
          EqualizerManager.updateVolume();
        }
        updateVolumeUI();
      } else {
        const newVol = Math.max(0, Math.min(1, audioPlayer.volume));
        if (Math.abs(volume - newVol) > 0.005) {
          volume = newVol;
          Storage.setLocal('volume', volume);
          Storage.set('volume', volume);
        }
        setMuteIcon(false);
        if (typeof EqualizerManager !== 'undefined' && EqualizerManager.updateVolume) {
          EqualizerManager.updateVolume();
        }
        updateVolumeUI();
      }
    });

    // Stream watchdog: auto-reconnect on stall
    audioPlayer?.addEventListener('stalled', () => { PlaybackDiagnostics.record('stalled'); StreamWatchdog.onStalled(); });
    audioPlayer?.addEventListener('waiting', () => { PlaybackDiagnostics.record('waiting'); StreamWatchdog.onWaiting(); });
    audioPlayer?.addEventListener('loadstart', () => {
      PlaybackDiagnostics.record('loadstart');
      if (currentSong && audioPlayer.getAttribute('src') && PlaybackController.state !== PLAYBACK_STATES.RECOVERING) {
        PlaybackController.transition(PLAYBACK_STATES.LOADING);
      }
    });
    audioPlayer?.addEventListener('playing', () => {
      PlaybackDiagnostics.record('playing');
      setPlayState(true);
      StreamWatchdog.onPlaying();
    });
    audioPlayer?.addEventListener('canplay', () => { PlaybackDiagnostics.record('canplay'); StreamWatchdog.onCanPlay(); });

    // Closing the tab used to discard the current track's listen time and any
    // queued sync. pagehide fires reliably where beforeunload does not (iOS).
    window.addEventListener('pagehide', () => {
      recordListenTime();
      // Written before the flush so the shortcut can resume from the exact
      // second the window was closed, not from the last 5-second checkpoint.
      ResumeManager.save();
      Storage.flushBeacon();
    });
    document.addEventListener('visibilitychange', () => {
      const hidden = document.visibilityState === 'hidden';
      if (hidden) {
        ResumeManager.save();
        Storage.flushBeacon();
        if (document.body) document.body.classList.add('is-paused');
        if (typeof CanvasPiPManager !== 'undefined') CanvasPiPManager.stopRenderLoop();
      } else {
        if (document.body) document.body.classList.toggle('is-paused', !isPlaying);
        if (typeof CanvasPiPManager !== 'undefined' && document.pictureInPictureElement && isPlaying) {
          CanvasPiPManager.startRenderLoop();
        }
      }
    });

    // Theme cycling: Dark -> Light -> OLED -> Dark
    $('#themeToggleBtn')?.addEventListener('click', () => {
      const cycle = { dark: 'light', light: 'oled', oled: 'dark' };
      const nextTheme = cycle[currentTheme] || 'dark';
      applyTheme(nextTheme);
      toast(`🎨 Theme: ${nextTheme.toUpperCase()}`);
    });

    // Settings
    $('#settingsBtn')?.addEventListener('click', () => { if ($('#settingsModal')) $('#settingsModal').style.display = ''; });
    $('#mobileSettingsQuickBtn')?.addEventListener('click', () => { if ($('#settingsModal')) $('#settingsModal').style.display = ''; });
    $('#mobileSearchQuickBtn')?.addEventListener('click', () => { navigateTo('search'); });
    $('#settingsCloseBtn')?.addEventListener('click', () => { if ($('#settingsModal')) $('#settingsModal').style.display = 'none'; });
    $('#settingsModal')?.addEventListener('click', (e) => { if (e.target === $('#settingsModal')) $('#settingsModal').style.display = 'none'; });
    $('#settingTheme')?.addEventListener('change', (e) => applyTheme(e.target.value));
    $('#settingQuality')?.addEventListener('change', (e) => {
      audioQuality = e.target.value;
      Storage.set('quality', audioQuality);
      if (typeof QueuePreloader !== 'undefined' && QueuePreloader.preloadedUrls) QueuePreloader.preloadedUrls.clear();
      updateQualityLabel();
      toast('Quality: ' + (audioQuality === 'high' ? 'High' : 'Low'));
    });
    // The Quality dropdown never reflected the stored value on load, so it read
    // "High" while the app was actually streaming Low.
    if ($('#settingQuality')) $('#settingQuality').value = audioQuality;

    // Endless auto-queue was read on every track end but never saved, so
    // switching it off lasted exactly until the next reload.
    const autoQueueEl = $('#settingAutoQueue');
    if (autoQueueEl) {
      autoQueueEl.checked = Storage.get('autoQueue', true) !== false;
      autoQueueEl.addEventListener('change', (e) => {
        Storage.set('autoQueue', !!e.target.checked);
        toast(e.target.checked ? 'Endless auto-queue ON' : 'Endless auto-queue OFF');
      });
    }
    
    // Fresh Start button
    $('#freshStartBtn')?.addEventListener('click', () => SessionManager.freshStart());

    // Auto-fix search spelling
    const autoFixEl = $('#settingAutoFix');
    if (autoFixEl) {
      autoFixEl.checked = QueryCleaner.enabled;
      autoFixEl.addEventListener('change', (e) => {
        QueryCleaner.enabled = !!e.target.checked;
        Storage.set('autoFixSearch', QueryCleaner.enabled);
        toast(e.target.checked ? '\ud83d\udd24 Auto-fix search ON' : '\ud83d\udd24 Auto-fix search OFF');
      });
    }

    // Orb Setting
    const settingOrbEl = $('#settingOrb');
    if (settingOrbEl) {
      settingOrbEl.value = Storage.get('orb', 'show');
      settingOrbEl.addEventListener('change', (e) => {
        Storage.set('orb', e.target.value);
        const orbEl = $('#appleFloatingOrb');
        if (orbEl) orbEl.style.display = e.target.value === 'hide' ? 'none' : '';
        toast('Floating Orb: ' + (e.target.value === 'show' ? 'Visible' : 'Hidden'));
      });
    }

    // Quality button
    $('#qualityBtn')?.addEventListener('click', () => {
      audioQuality = audioQuality === 'high' ? 'low' : 'high';
      Storage.set('quality', audioQuality);
      if (typeof QueuePreloader !== 'undefined' && QueuePreloader.preloadedUrls) QueuePreloader.preloadedUrls.clear();
      updateQualityLabel();
      if ($('#settingQuality')) $('#settingQuality').value = audioQuality;
      toast('Quality: ' + (audioQuality === 'high' ? 'High' : 'Low'));
    });

    // Share & Download
    $('#shareBtn')?.addEventListener('click', shareSong);
    $('#downloadBtn')?.addEventListener('click', () => { if (currentSong) downloadSong(currentSong); else toast('No song playing'); });

    // Speed Control & Song Radio (new v4.0 features)
    SpeedController.init();
    SongRadioManager.init();
    // Gemini AI features
    GeminiAI.init();
    AiSongInfo.init();

    // Lyrics
    $('#lyricsBtn')?.addEventListener('click', toggleLyrics);
    $('#lyricsCloseBtn')?.addEventListener('click', toggleLyrics);

    // Library
    $('#likedSongsCard')?.addEventListener('click', showLikedSongs);
    $('#playLikedBtn')?.addEventListener('click', (e) => { e.stopPropagation(); playLikedSongs(); });
    $('#hideLikedListBtn')?.addEventListener('click', () => { if ($('#likedSongsListSection')) $('#likedSongsListSection').style.display = 'none'; });
    $('#hidePlaylistBtn')?.addEventListener('click', () => { if ($('#activePlaylistSection')) $('#activePlaylistSection').style.display = 'none'; });
    $('#createPlaylistBtn')?.addEventListener('click', openCreatePlaylist);
    $('#libraryAiSmartBtn')?.addEventListener('click', () => {
      navigateTo('mood');
      $('#aiCustomPrompt')?.focus();
    });
    $('#playlistModalClose')?.addEventListener('click', () => { if ($('#playlistModal')) $('#playlistModal').style.display = 'none'; });
    $('#playlistModal')?.addEventListener('click', (e) => { if (e.target === $('#playlistModal')) $('#playlistModal').style.display = 'none'; });
    $('#modalTabAiBtn')?.addEventListener('click', () => {
      $('#modalTabAiBtn')?.classList.add('active');
      $('#modalTabManualBtn')?.classList.remove('active');
      if ($('#modalAiTab')) $('#modalAiTab').style.display = '';
      if ($('#modalManualTab')) $('#modalManualTab').style.display = 'none';
      $('#modalAiPromptInput')?.focus();
    });
    $('#modalTabManualBtn')?.addEventListener('click', () => {
      $('#modalTabManualBtn')?.classList.add('active');
      $('#modalTabAiBtn')?.classList.remove('active');
      if ($('#modalManualTab')) $('#modalManualTab').style.display = '';
      if ($('#modalAiTab')) $('#modalAiTab').style.display = 'none';
      $('#playlistNameInput')?.focus();
    });
    $('#modalAiPromptInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('#modalAiGenerateBtn')?.click();
    });
    $('#modalAiGenerateBtn')?.addEventListener('click', async () => {
      const prompt = $('#modalAiPromptInput')?.value.trim();
      if (!prompt) {
        toast('Please enter a description or artist for your playlist');
        return;
      }
      const count = parseInt($('#modalAiCountSelect')?.value || '15');
      const language = $('#modalAiLanguageSelect')?.value || 'all';
      if ($('#playlistModal')) $('#playlistModal').style.display = 'none';
      navigateTo('mood');
      if ($('#aiCustomPrompt')) $('#aiCustomPrompt').value = prompt;
      MoodFlowManager.generateCustomPlaylist({ prompt, count, language, energy: 2, saveToLibrary: true });
    });
    $('#playlistSaveBtn')?.addEventListener('click', savePlaylist);
    $('#playlistNameInput')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') savePlaylist(); });
    $('#playPlaylistBtn')?.addEventListener('click', playCurrentPlaylist);
    $('#deletePlaylistBtn')?.addEventListener('click', deleteCurrentPlaylist);
    $('#downloadPlaylistBtn')?.addEventListener('click', startPlaylistDownload);
    $('#playlistDlCancelBtn')?.addEventListener('click', cancelOrClosePlaylistDownload);
    $('#playlistDlSaveBtn')?.addEventListener('click', savePlaylistZip);
    // Closing the dialog only hides it; the job keeps running so the user can
    // keep browsing, and the Download All button reopens this view.
    $('#playlistDlClose')?.addEventListener('click', hidePlaylistDlModal);
    $('#playlistDlModal')?.addEventListener('click', (e) => { if (e.target === $('#playlistDlModal')) hidePlaylistDlModal(); });
    $('#addToPlaylistClose')?.addEventListener('click', () => { if ($('#addToPlaylistModal')) $('#addToPlaylistModal').style.display = 'none'; });
    $('#addToPlaylistModal')?.addEventListener('click', (e) => { if (e.target === $('#addToPlaylistModal')) $('#addToPlaylistModal').style.display = 'none'; });

    // Batch Text Importer
    $('#batchImportBtn')?.addEventListener('click', () => openBatchImport());
    $('#playlistBatchAddBtn')?.addEventListener('click', () => openBatchImport(currentPlaylistId));
    $('#batchImportClose')?.addEventListener('click', closeBatchImport);
    $('#batchCancelBtn')?.addEventListener('click', closeBatchImport);
    $('#batchImportModal')?.addEventListener('click', (e) => { if (e.target === $('#batchImportModal')) closeBatchImport(); });
    $('#batchTextarea')?.addEventListener('input', onBatchTextChange);
    $('#batchClearText')?.addEventListener('click', () => { if ($('#batchTextarea')) $('#batchTextarea').value = ''; onBatchTextChange(); });
    $$('.batch-example-pill').forEach(pill => {
      pill.addEventListener('click', () => {
        if ($('#batchTextarea')) {
          $('#batchTextarea').value = pill.dataset.text;
          onBatchTextChange();
        }
      });
    });
    $('#destRadioNew')?.addEventListener('change', () => {
      if ($('#batchNewPlaylistWrap')) $('#batchNewPlaylistWrap').style.display = '';
      if ($('#batchExistingPlaylistWrap')) $('#batchExistingPlaylistWrap').style.display = 'none';
    });
    $('#destRadioExisting')?.addEventListener('change', () => {
      if ($('#batchNewPlaylistWrap')) $('#batchNewPlaylistWrap').style.display = 'none';
      if ($('#batchExistingPlaylistWrap')) $('#batchExistingPlaylistWrap').style.display = '';
    });
    $('#batchStartBtn')?.addEventListener('click', executeBatchImport);

    // Home Recommendations & Smart Radio
    $('#startRadioBtn')?.addEventListener('click', startPersonalizedRadio);
    $('#playAllRecBtn')?.addEventListener('click', startPersonalizedRadio);
    $('#refreshRecBtn')?.addEventListener('click', () => loadRecommendations(true));

    // Profile
    $('#clearHistoryBtn')?.addEventListener('click', () => { history = []; Storage.set('history', []); renderProfile(); toast('History cleared'); });

    // Search history. Both Clear buttons wipe the same list and flush straight
    // to /api/user-data so deleted entries are never merged back. Both pill rows
    // use one delegated listener per container (including per-item × delete).
    const clearHistory = () => clearAllSearchHistory();
    $('#clearSearchHistory')?.addEventListener('click', clearHistory);
    $('#clearHomeHistory')?.addEventListener('click', clearHistory);

    HISTORY_TARGETS.forEach(([, tagsSel]) => {
      $(tagsSel)?.addEventListener('click', (e) => {
        const delBtn = e.target.closest && e.target.closest('.history-tag-del');
        if (delBtn) {
          e.stopPropagation();
          const rm = delBtn.dataset.removeQuery;
          if (rm) removeSearchHistoryItem(rm);
          return;
        }
        const pill = e.target.closest && e.target.closest('.history-tag');
        if (!pill) return;
        const q = pill.dataset.query;
        if (!q) return;
        if (searchInput) searchInput.value = q;
        if (searchClear) searchClear.classList.add('visible');
        // Reached from the home page too, so the search page has to be shown.
        navigateTo('search');
        doSearch(q, { save: true });
      });
    });

    // Keyboard
    document.addEventListener('keydown', onKeyboard);
  }

  /* ================================================================
     ROUTING
     ================================================================ */
  function navigateTo(page) {
    if (!pages[page]) return;

    Object.values(pages).forEach(p => { if (p) p.style.display = 'none'; });
    pages[page].style.display = '';

    navLinks.forEach(l => l.classList.toggle('active', l.dataset.page === page));
    $$('.sbn-btn').forEach(b => b.classList.toggle('active', b.dataset.page === page));

    // Update body dataset for responsive mobile header vs search bar toggle
    document.body.dataset.activePage = page;

    // Sync mobile header title
    const mobileTitle = $('#mobilePageTitle');
    if (mobileTitle) {
      const titles = {
        home: 'MusicFlow',
        search: 'Search',
        library: 'Your Library',
        mood: 'AI DJ Studio',
        profile: 'Your Stats',
        charts: 'Charts',
        trending: 'Trending',
        'ai-discover': 'AI Discover'
      };
      mobileTitle.textContent = titles[page] || 'MusicFlow';
    }

    // Auto-focus search input when switching to search
    if (page === 'search') {
      setTimeout(() => {
        const inp = $('#searchInput');
        if (inp) inp.focus();
      }, 80);
    }

    // Page-specific renders
    if (page === 'home') renderHomePage();
    if (page === 'library') {
      renderLibrary();
      if (typeof DownloadedSongsManager !== 'undefined') {
        DownloadedSongsManager.updateCount();
      }
    }
    if (page === 'profile') renderProfile();
    if (page === 'search') renderSearchHistory();
    if (page === 'mood') MoodFlowManager.renderPage();
    if (page === 'charts') ChartsManager.init();
    if (page === 'trending') TrendingManager.init();
    if (page === 'ai-discover') AiDiscoverManager.init();

    closeMobileSidebar();
  }

  /* ================================================================
     SEARCH
     ================================================================ */
  // The dropdown and the search itself are debounced separately on purpose.
  // 300ms is short enough for the suggestions to feel live while still
  // collapsing a burst of keystrokes into one request. The full search keeps its
  // original 700ms because every one of those spawns a yt-dlp process on the
  // server; firing them at 300ms to shave a third of a second off would trade a
  // snappier dropdown for a slower app.
  const SUGGEST_DEBOUNCE_MS = 150;
  const SEARCH_DEBOUNCE_MS = 250;
  // Past this a suggestion list stops being a shortcut and becomes a page.
  const SUGGEST_MAX = 9;
  // Bounded, so a long typing session cannot grow the cache without limit.
  const SUGGEST_CACHE_MAX = 40;
  // Below two characters every remote result is noise, and it would be one
  // request per letter of the alphabet.
  const SUGGEST_MIN_REMOTE = 2;

  // Inline so opening the dropdown never waits on a request. Coloured by
  // .sug-icon, sized by the stylesheet.
  const SUG_ICONS = {
    recent: '<svg class="sug-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
    song: '<svg class="sug-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
    artist: '<svg class="sug-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v1a7 7 0 0 1-14 0v-1"/><line x1="12" y1="19" x2="12" y2="22"/></svg>',
    playlist: '<svg class="sug-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 5h11"/><path d="M3 10h11"/><path d="M3 15h7"/><circle cx="18" cy="16" r="3"/><path d="M21 16V7"/></svg>',
    popular: '<svg class="sug-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>',
  };

  // Rows are sorted into this order before rendering, so each heading is emitted
  // exactly once no matter which order the sections were collected in.
  const SUG_GROUPS = [
    ['recent', 'Recent searches'],
    ['song', 'Songs'],
    ['artist', 'Artists'],
    ['playlist', 'Your playlists'],
    ['popular', 'From your listening'],
  ];
  const SUG_ORDER = {};
  const SUG_LABELS = {};
  SUG_GROUPS.forEach(([kind, label], i) => { SUG_ORDER[kind] = i; SUG_LABELS[kind] = label; });

  const SuggestionEngine = {
    timer: null,
    controller: null,
    reqId: 0,
    // Normalized query -> remote suggestion array. Backspacing through a word
    // and retyping it is the single most common thing a person does in a search
    // box, and it must never cost a second request.
    cache: new Map(),
    rows: [],        // the rendered .suggestion-item elements, in visual order
    items: [],       // their descriptors, index-aligned with `rows`
    activeIndex: -1, // keyboard cursor; -1 means "nothing highlighted"

    init() {
      if (!searchSuggestions) return;
      // One delegated listener, bound once. The old code re-bound a handler to
      // every row on every keystroke; delegation is O(1) listeners instead of
      // O(rows) and cannot accumulate duplicates.
      searchSuggestions.addEventListener('click', (e) => {
        const row = e.target && e.target.closest ? e.target.closest('.suggestion-item') : null;
        if (row) this.choose(row);
      });
      // The pointer has to move the same cursor the keyboard uses, or Enter
      // fires a different row than the one under the mouse.
      searchSuggestions.addEventListener('mousemove', (e) => {
        const row = e.target && e.target.closest ? e.target.closest('.suggestion-item') : null;
        if (!row) return;
        const i = this.rows.indexOf(row);
        if (i >= 0 && i !== this.activeIndex) { this.activeIndex = i; this.paintCursor(); }
      });
    },

    normQuery(q) { return String(q == null ? '' : q).trim().toLowerCase().replace(/\s+/g, ' '); },

    // Channel names arrive decorated ("… - Topic", "…VEVO"). Same cleanup
    // loadRecommendations() uses, so the two agree on what an artist is called.
    cleanArtist(name) { return String(name == null ? '' : name).replace(/ - Topic|VEVO|Official/gi, '').trim(); },

    isOpen() { return !!searchSuggestions && searchSuggestions.classList.contains('active'); },

    /* ---------------- local sources: no network, ever ---------------- */

    // One pass over the user's own listening. Deliberately not memoized: it is a
    // few hundred small objects at most, and any signature cheap enough to be
    // worth caching on (lengths, newest id) goes stale on an unlike-then-like,
    // which would show artists the user no longer has.
    artistCounts() {
      const counts = new Map();
      const bump = (song, weight) => {
        const a = this.cleanArtist(song && song.channel);
        if (a) counts.set(a, (counts.get(a) || 0) + weight);
      };
      for (let i = 0; i < history.length; i++) bump(history[i] && history[i].song, 1);
      // A like is a stronger signal than a play, so it counts double.
      for (let i = 0; i < likedSongs.length; i++) bump(likedSongs[i], 2);
      return counts;
    },

    rankedArtists(nq, limit) {
      const counts = this.artistCounts();
      const out = [];
      counts.forEach((n, name) => {
        if (!nq || this.normQuery(name).includes(nq)) out.push([name, n]);
      });
      out.sort((a, b) => b[1] - a[1]);
      return out.slice(0, limit).map(x => x[0]);
    },

    // Songs the user already has. Liked first, then played, then anything filed
    // in a playlist; deduped on id so a liked-and-played track appears once.
    matchLibrarySongs(nq, limit) {
      const out = [];
      const seen = new Set();
      const consider = (s) => {
        if (out.length >= limit) return;
        if (!s || !s.id || typeof s.title !== 'string' || seen.has(s.id)) return;
        if (!this.normQuery(s.title).includes(nq) && !this.normQuery(s.channel).includes(nq)) return;
        seen.add(s.id);
        out.push(s);
      };
      for (let i = 0; i < likedSongs.length && out.length < limit; i++) consider(likedSongs[i]);
      for (let i = 0; i < history.length && out.length < limit; i++) consider(history[i] && history[i].song);
      for (let i = 0; i < playlists.length && out.length < limit; i++) {
        const songs = playlists[i].songs;
        for (let j = 0; j < songs.length && out.length < limit; j++) consider(songs[j]);
      }
      return out;
    },

    // Everything that can be answered from memory. Rendered immediately on every
    // keystroke so the dropdown never waits on the network to show something.
    localRows(nq) {
      const rows = [];
      const seenQuery = new Set();
      const addQuery = (kind, text, sub) => {
        const key = this.normQuery(text);
        if (!key || seenQuery.has(key)) return;
        seenQuery.add(key);
        rows.push({ kind, label: text, sub: sub || '', query: text });
      };

      if (!nq) {
        // Focused with an empty box: the quick way back to a recent search, plus
        // the artists this listener actually plays. Zero requests.
        for (let i = 0; i < searchHistory.length && i < 5; i++) addQuery('recent', searchHistory[i]);
        for (const a of this.rankedArtists('', 4)) addQuery('popular', a, 'You play this a lot');
        return rows;
      }

      let n = 0;
      for (let i = 0; i < searchHistory.length && n < 4; i++) {
        if (this.normQuery(searchHistory[i]).includes(nq)) { addQuery('recent', searchHistory[i]); n++; }
      }

      // Personalization: a title the user has liked or played is a better guess
      // than anything a scrape returns, so these rank above the remote rows.
      for (const s of this.matchLibrarySongs(nq, 3)) {
        rows.push({ kind: 'song', label: s.title, sub: this.cleanArtist(s.channel) || 'In your library', song: s });
      }

      for (const a of this.rankedArtists(nq, 3)) addQuery('artist', a, 'Artist');

      let p = 0;
      for (let i = 0; i < playlists.length && p < 2; i++) {
        const pl = playlists[i];
        if (typeof pl.name !== 'string' || !this.normQuery(pl.name).includes(nq)) continue;
        rows.push({
          kind: 'playlist', label: pl.name, plId: pl.id,
          sub: pl.songs.length === 1 ? '1 song' : `${pl.songs.length} songs`,
        });
        p++;
      }
      return rows;
    },

    /* ---------------- remote source: debounced and cached ---------------- */

    // Entry point for every keystroke.
    onQuery(raw) {
      if (!searchSuggestions) return;
      const nq = this.normQuery(raw);
      clearTimeout(this.timer);
      const cached = this.cache.get(nq);
      this.paint(this.merge(nq, cached));
      if (nq.length < SUGGEST_MIN_REMOTE || cached) return;
      this.timer = setTimeout(() => this.fetchRemote(nq), SUGGEST_DEBOUNCE_MS);
    },

    async fetchRemote(nq) {
      this.abort();
      const controller = new AbortController();
      this.controller = controller;
      const id = ++this.reqId;
      // null means "we learned nothing", which is different from "there are no
      // suggestions". Only the second is worth caching.
      let items = null;
      try {
        const timeoutId = setTimeout(() => { try { controller.abort(); } catch (e) {} }, 8000);
        const res = await fetch(`/api/suggestions?q=${encodeURIComponent(nq)}`, { signal: controller.signal });
        clearTimeout(timeoutId);
        if (res.ok) items = this.sanitize(await res.json());
      } catch (e) {
        // Aborted, offline, or malformed JSON. The local rows are already up.
      } finally {
        if (this.controller === controller) this.controller = null;
      }
      if (id !== this.reqId || items === null) return;
      this.remember(nq, items);
      // A slow response must never repaint over a query the user has moved past.
      if (this.normQuery(searchInput && searchInput.value) !== nq) return;
      this.paint(this.merge(nq, items));
    },

    abort() {
      if (this.controller) { try { this.controller.abort(); } catch (e) {} this.controller = null; }
    },

    // /api/suggestions returns playable rows ({id, title, channel}) on Node and
    // autocomplete query strings ({id: "", title, channel: ""}) on Android.
    sanitize(data) {
      if (!Array.isArray(data)) return [];
      const out = [];
      const seen = new Set();
      for (let i = 0; i < data.length && out.length < 6; i++) {
        const d = data[i];
        if (!d || typeof d !== 'object') continue;
        const title = typeof d.title === 'string' ? d.title.trim() : '';
        if (!title || typeof d.id !== 'string') continue;
        const id = d.id;
        const dedupeKey = id ? `id:${id}` : `q:${this.normQuery(title)}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        if (!id) {
          out.push({ id: '', title, channel: '', isQuery: true });
        } else {
          out.push({ id, title, channel: this.cleanArtist(d.channel) });
        }
      }
      return out;
    },

    remember(nq, items) {
      // A plain Map as an LRU: delete-then-set moves a key to the end, so the
      // first key is always the coldest one.
      if (this.cache.has(nq)) this.cache.delete(nq);
      this.cache.set(nq, items);
      while (this.cache.size > SUGGEST_CACHE_MAX) {
        this.cache.delete(this.cache.keys().next().value);
      }
    },

    // Local rows plus whatever remote rows add something new, sorted into group
    // order and capped. Stable sort keeps library songs above remote ones.
    merge(nq, remote) {
      const rows = this.localRows(nq);
      if (Array.isArray(remote) && remote.length) {
        const seen = new Set(rows.map(r => this.normQuery(r.label)));
        for (const r of remote) {
          const key = this.normQuery(r.title);
          if (seen.has(key)) continue;
          seen.add(key);
          if (r.isQuery || !r.id) {
            rows.push({ kind: 'song', isQuery: true, label: r.title, sub: 'Search', query: r.title });
          } else {
            rows.push({ kind: 'song', label: r.title, sub: r.channel || 'Song', song: r });
          }
        }
      }
      rows.sort((a, b) => SUG_ORDER[a.kind] - SUG_ORDER[b.kind]);
      return rows.slice(0, SUGGEST_MAX);
    },

    /* ---------------- rendering and selection ---------------- */

    paint(items) {
      if (!searchSuggestions) return;
      if (!items.length) { this.close(); return; }
      // Keep the cursor on the same row across a repaint: the remote rows land
      // while the user may already be arrowing down the local ones.
      const prev = this.items[this.activeIndex];
      let html = '';
      let group = null;
      items.forEach((item) => {
        if (item.kind !== group) {
          group = item.kind;
          html += `<div class="sug-group">${esc(SUG_LABELS[group] || '')}</div>`;
        }
        const act = item.kind === 'playlist'
          ? `data-action="playlist" data-plid="${escId(item.plId)}"`
          : (item.kind === 'song' && item.song
            ? `data-action="play" data-id="${escId(item.song && item.song.id)}"`
            : `data-action="search" data-query="${esc(item.query || item.label)}"`);
        const iconSvg = item.isQuery
          ? '<svg class="sug-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>'
          : (SUG_ICONS[item.kind] || SUG_ICONS.recent);
        html += `<div class="suggestion-item" role="option" data-type="${esc(item.kind)}" ${act} title="${esc(this.hint(item))}">`
          + iconSvg
          + `<span class="sug-text">${esc(item.label)}</span>`
          + (item.sub ? `<span class="sug-sub">${esc(item.sub)}</span>` : '')
          + '</div>';
      });
      searchSuggestions.innerHTML = html;
      searchSuggestions.classList.add('active');
      if (searchInput) searchInput.setAttribute('aria-expanded', 'true');
      this.items = items;
      this.rows = Array.prototype.slice.call(searchSuggestions.querySelectorAll('.suggestion-item'));
      this.activeIndex = prev ? items.findIndex(i => this.same(i, prev)) : -1;
      this.paintCursor();
    },

    same(a, b) {
      return a.kind === b.kind && a.label === b.label
        && (a.plId || '') === (b.plId || '')
        && ((a.song && a.song.id) || '') === ((b.song && b.song.id) || '');
    },

    hint(item) {
      if (item.kind === 'song') return `Play "${item.label}"`;
      if (item.kind === 'playlist') return `Open playlist "${item.label}"`;
      return `Search for "${item.label}"`;
    },

    paintCursor() {
      for (let i = 0; i < this.rows.length; i++) {
        this.rows[i].classList.toggle('sug-active', i === this.activeIndex);
      }
      const el = this.rows[this.activeIndex];
      if (el && el.scrollIntoView) { try { el.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
    },

    close() {
      clearTimeout(this.timer);
      this.abort();
      this.rows = [];
      this.items = [];
      this.activeIndex = -1;
      if (searchSuggestions) {
        searchSuggestions.innerHTML = '';
        searchSuggestions.classList.remove('active');
      }
      if (searchInput) searchInput.setAttribute('aria-expanded', 'false');
    },

    // Returns true when the key was consumed, so the caller leaves it alone.
    onKeydown(e) {
      const open = this.isOpen() && this.rows.length > 0;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        // Only swallow the arrow when there is a list to walk; otherwise the
        // caret must keep working in an ordinary text box.
        if (!open) return false;
        e.preventDefault();
        const n = this.rows.length;
        const step = e.key === 'ArrowDown' ? 1 : -1;
        this.activeIndex = this.activeIndex < 0
          ? (step > 0 ? 0 : n - 1)
          : (this.activeIndex + step + n) % n;
        this.paintCursor();
        return true;
      }
      if (e.key === 'Escape') {
        if (!open) return false;
        this.close();
        return true;
      }
      if (e.key === 'Enter' && open && this.activeIndex >= 0) {
        e.preventDefault();
        this.choose(this.rows[this.activeIndex]);
        return true;
      }
      return false;
    },

    choose(row) {
      if (!row) return;
      const action = row.dataset.action;
      const item = this.items[this.rows.indexOf(row)];
      // Read everything off the row first: close() drops the descriptors.
      this.close();
      clearTimeout(searchTimeout);

      if (action === 'playlist') {
        navigateTo('library');
        showPlaylistDetail(row.dataset.plid);
        return;
      }
      if (action === 'play' && item && item.song) {
        // Save the chosen song title as an intentional search before playing.
        if (typeof commitSearchHistory === 'function' && item.song.title) {
          commitSearchHistory(item.song.title);
        }
        navigateTo('search');
        playSong(item.song);
        return;
      }
      const q = row.dataset.query;
      if (!q) return;
      if (searchInput) searchInput.value = q;
      if (searchClear) searchClear.classList.add('visible');
      navigateTo('search');
      doSearch(q, { save: true });
    },
  };

  function onSearchInput() {
    const q = searchInput.value.trim();
    searchClear.classList.toggle('visible', q.length > 0);
    clearTimeout(searchTimeout);
    SuggestionEngine.onQuery(q);
    // Live preview only — never save half-typed words to searchHistory!
    if (q.length >= 2) searchTimeout = setTimeout(() => doSearch(q, { save: false }), SEARCH_DEBOUNCE_MS);
  }

  /* ================================================================
     DIRECT STANDALONE CLOUD MUSIC ENGINE (Zero PC Required)
     ================================================================ */
  const CloudMusicEngine = {
    async search(query) {
      try {
        const url = `https://jiosaavn-api.vercel.app/search?query=${encodeURIComponent(query)}`;
        const res = await fetch(url);
        if (!res.ok) throw new Error('Cloud search failed');
        const data = await res.json();
        if (!data || !data.results) return [];
        return data.results.map(s => {
          let thumbUrl = '';
          if (s.images && s.images['500x500']) thumbUrl = s.images['500x500'];
          else if (s.image) thumbUrl = s.image.replace('150x150', '500x500');
          
          return {
            id: s.id,
            title: s.title || s.song,
            channel: s.more_info?.singers || s.primary_artists || s.description || 'Official Release',
            duration: parseInt(s.duration) || 210,
            thumbnail: thumbUrl || s.image,
            isCloud: true
          };
        });
      } catch (e) {
        console.warn('Cloud search error:', e);
        return [];
      }
    },
    async getStreamUrl(songId) {
      try {
        const res = await fetch(`https://jiosaavn-api.vercel.app/song?id=${encodeURIComponent(songId)}`);
        if (!res.ok) return null;
        const song = await res.json();
        if (song.media_urls) {
          return song.media_urls['320_KBPS'] || song.media_urls['160_KBPS'] || song.media_urls['96_KBPS'] || song.media_url;
        }
        return song.media_url || null;
      } catch (e) {
        console.warn('Cloud stream error:', e);
        return null;
      }
    },
    async getTrending() {
      try {
        const queries = ['Top Bollywood Hits', 'Global Billboard Hot 100', 'Trending Hindi Hits', 'Punjabi Hits'];
        const q = queries[Math.floor(Math.random() * queries.length)];
        return await this.search(q);
      } catch (e) {
        return [];
      }
    }
  };

  async function doSearch(query, { save = false } = {}) {
    query = (query || '').trim().replace(/\s+/g, ' ').slice(0, 300);
    if (!query) return;

    // Detect if this is a YouTube link or direct Video ID
    const directYtId = extractYouTubeId(query);
    const isYtLink = !!directYtId && (query.includes('youtu') || query.includes('youtube.com') || /^[a-zA-Z0-9_-]{11}$/.test(query.trim()));

    // Detect if this is a lyrics query
    const isExplicitLyrics = !isYtLink && (isLyricsSearchMode || /^lyrics?:/i.test(query));
    let effectiveQuery = isYtLink ? query : query.replace(/^lyrics?:/i, '').trim();

    // Auto-fix spelling before search if not raw lyrics and not a YouTube link
    const originalQuery = effectiveQuery;
    if (!isExplicitLyrics && !isYtLink) {
      effectiveQuery = QueryCleaner.clean(effectiveQuery);
    }
    const wasCorrected = !isExplicitLyrics && !isYtLink && QueryCleaner.lastCorrected && QueryCleaner.lastCorrected !== originalQuery;

    if (activeSearchController) activeSearchController.abort();
    const requestId = ++searchRequestId;
    const controller = new AbortController();
    activeSearchController = controller;
    lastQuery = effectiveQuery;
    navigateTo('search');

    // Only commit intentional searches to history (Enter/Search, suggestion tap, tag, voice).
    if (save) {
      commitSearchHistory(effectiveQuery);
    }

    resultsHeader.style.display = 'flex';
    if (isYtLink) {
      resultsTitle.innerHTML = `🔗 YouTube Link Match <span class="card-ytlink-badge" style="margin-left:8px;vertical-align:middle;">${esc(directYtId)}</span>`;
    } else if (isExplicitLyrics) {
      resultsTitle.innerHTML = `🎤 Lyrics Matches for \u201c${esc(effectiveQuery)}\u201d <span class="card-lyrics-badge" style="margin-left:8px;vertical-align:middle;">✨ 100% Accurate Finder</span>`;
    } else if (wasCorrected) {
      resultsTitle.innerHTML = `Results for \u201c${esc(effectiveQuery)}\u201d <span class="search-correction">\ud83d\udd24 corrected from \u201c${esc(originalQuery)}\u201d</span>`;
      if (searchInput) searchInput.value = effectiveQuery;
    } else {
      resultsTitle.textContent = `Results for \u201c${effectiveQuery}\u201d`;
    }
    showSkeletons();
    searchLoading.classList.add('active');

    // 0ms Instant Retrieval from IndexedDB
    const cacheKey = 'search_' + (isExplicitLyrics ? 'lyr_' : '') + effectiveQuery.toLowerCase();
    let servedFromCache = false;
    if (typeof IndexedDBCache !== 'undefined') {
      const cached = await IndexedDBCache.get(cacheKey);
      if (requestId !== searchRequestId) return;
      if (cached && Array.isArray(cached) && cached.length > 0) {
        servedFromCache = true;
        searchResults = cached;
        renderResults(cached);
        searchLoading.classList.remove('active');
        if (cached._cachedAt && (Date.now() - cached._cachedAt < 1800000)) {
          return;
        }
      }
    }

    try {
      let results = [];
      let searchAttempted = false;
      let searchSucceeded = false;

      if (isExplicitLyrics) {
        // Query specialized lyrics search engine
        searchAttempted = true;
        let timeoutId = null;
        try {
          timeoutId = setTimeout(() => controller.abort(), 16000);
          const res = await fetch(`/api/lyrics-search?q=${encodeURIComponent(effectiveQuery)}`, { signal: controller.signal });
          if (res.ok) {
            searchSucceeded = true;
            const data = await res.json();
            if (data && Array.isArray(data.results) && data.results.length > 0) {
              results = data.results;
            }
          }
        } catch (e) {
          if (e && e.name === 'AbortError' && requestId !== searchRequestId) return;
        } finally {
          if (timeoutId) clearTimeout(timeoutId);
        }

        // Fallback to standard lyrics query if lyrics search returned empty
        if (!results || results.length === 0) {
          try {
            const res = await fetch(`/api/search?q=${encodeURIComponent(effectiveQuery + ' lyrics')}`, { signal: controller.signal });
            if (res.ok) {
              searchSucceeded = true;
              const items = await res.json();
              results = (items || []).map(item => Object.assign({}, item, { isLyricsMatch: true, confidence: 85, matchedSnippet: effectiveQuery }));
            }
          } catch (e) {
            if (e && e.name === 'AbortError' && requestId !== searchRequestId) return;
          }
        }
      } else {
        // Standard high-performance search (with direct YouTube link support)
        searchAttempted = true;
        let timeoutId = null;
        try {
          timeoutId = setTimeout(() => controller.abort(), 15000);
          const res = await fetch(`/api/search?q=${encodeURIComponent(effectiveQuery)}`, { signal: controller.signal });
          if (res.ok) {
            searchSucceeded = true;
            results = await res.json();
            if (isYtLink && results && results.length > 0) {
              toast(`🔗 Loaded YouTube track: ${results[0].title || directYtId}`);
            }
          }
        } catch (e) {
          if (e && e.name === 'AbortError' && requestId !== searchRequestId) return;
        } finally {
          if (timeoutId) clearTimeout(timeoutId);
        }

        if ((!results || results.length === 0) && !controller.signal.aborted) {
          const cloudRes = await CloudMusicEngine.search(effectiveQuery).catch(() => []);
          if (cloudRes && cloudRes.length > 0) {
            results = cloudRes;
            searchSucceeded = true;
          }
        }

        // Smart lyrics detection fallback: if query looks like lyrics (> 4 words) and gave few results, check lyrics
        if ((!results || results.length < 3) && !isYtLink && effectiveQuery.split(' ').length >= 4 && !controller.signal.aborted) {
          try {
            const lres = await fetch(`/api/lyrics-search?q=${encodeURIComponent(effectiveQuery)}`, { signal: controller.signal });
            if (lres.ok) {
              searchSucceeded = true;
              const ldata = await lres.json();
              if (ldata && Array.isArray(ldata.results) && ldata.results.length > 0) {
                const existingIds = new Set((results || []).map(r => r.id));
                const freshLyrics = ldata.results.filter(r => !existingIds.has(r.id));
                results = [...freshLyrics, ...(results || [])];
              }
            }
          } catch (e) {}
        }
      }

      if (requestId !== searchRequestId) return;

      if (searchAttempted && !searchSucceeded && (!results || results.length === 0)) {
        if (!servedFromCache) {
          throw new Error('Search request failed');
        }
        return;
      }

      searchResults = results || [];
      if (searchResults.length > 0 && typeof IndexedDBCache !== 'undefined') {
        searchResults._cachedAt = Date.now();
        IndexedDBCache.set(cacheKey, searchResults, 86400000);
      }
      if (searchResults.length === 0) {
        resultsGrid.innerHTML = `
          <div class="empty-msg" style="grid-column:1/-1;text-align:center;padding:40px 20px;">
            <p style="font-size:16px;font-weight:600;margin-bottom:8px;">No songs found for \u201c${esc(effectiveQuery)}\u201d</p>
            <p style="color:var(--text-secondary);font-size:13px;">${isYtLink ? 'The video might be private, deleted, or age-restricted.' : isExplicitLyrics ? 'Try typing a different line or fewer words from the lyrics.' : 'Try checking spelling or tap 🎤 Lyrics to search by lyrics.'}</p>
          </div>`;
      } else {
        renderResults(searchResults);
        // Pre-warm top 5 search results (256 KB RAM HeadCache) so tapping any song starts in <10ms!
        if (window.MusicFlowAndroid) {
          searchResults.slice(0, 5).forEach((track) => {
            if (track && !track.isCloud && !track.isLocal && !track.isDownloaded && isStreamableTrackId(track.id)) {
              fetch(buildPrefetchUrl(track)).catch(() => {});
            }
          });
        }
      }
    } catch (err) {
      if (err.name === 'AbortError' || requestId !== searchRequestId) return;
      resultsGrid.innerHTML = `
        <div class="search-error-box" style="grid-column:1/-1;">
          <p class="empty-msg">Search failed. Please check your connection.</p>
          <button class="pill-action-btn" id="retryBtn" type="button">↻ Try again</button>
        </div>`;
      $('#retryBtn')?.addEventListener('click', () => doSearch(lastQuery || query, { save: false }));
    } finally {
      if (requestId === searchRequestId) searchLoading.classList.remove('active');
    }
  }

  function clearSearch() {
    if (activeSearchController) activeSearchController.abort();
    searchRequestId++;
    searchInput.value = '';
    searchClear.classList.remove('visible');
    // Otherwise the dropdown kept showing matches for a query that is no longer
    // in the box, and Enter would fire one of them.
    SuggestionEngine.close();
    resultsGrid.innerHTML = '';
    resultsHeader.style.display = 'none';
    searchResults = [];
    renderSearchHistory();
  }

  // The search page and the home page show the same recent-search pills, so one
  // renderer paints both. Two near-copies is exactly how renderResults drifted
  // away from renderRecommendationCards.
  const HISTORY_TARGETS = [
    ['#searchHistorySection', '#searchHistoryTags'],
    ['#homeHistorySection', '#homeHistoryTags'],
  ];

  function renderSearchHistory() {
    for (let i = 0; i < HISTORY_TARGETS.length; i++) {
      const section = $(HISTORY_TARGETS[i][0]);
      const tags = $(HISTORY_TARGETS[i][1]);
      // Missing markup used to throw here and abort whatever called it.
      if (!section || !tags) continue;
      if (searchHistory.length === 0) {
        section.style.display = 'none';
        // Clear the pills too: otherwise "Clear" hides a row that still holds
        // the old queries, and they reappear the next time it is shown.
        tags.innerHTML = '';
        continue;
      }
      section.style.display = '';
      tags.innerHTML = searchHistory.slice(0, 12)
        .map(h => `<div class="history-chip"><button class="history-tag" type="button" data-query="${esc(h)}"><svg class="ht-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg><span class="ht-text">${esc(h)}</span></button><button class="history-tag-del" type="button" data-remove-query="${esc(h)}" aria-label="Remove ${esc(h)} from recent searches" title="Remove">×</button></div>`).join('');
    }
  }

  function showSkeletons() {
    let h = '';
    for (let i = 0; i < 6; i++) h += `<div class="skeleton-card"><div class="skeleton-thumb"></div><div class="skeleton-info"><div class="skeleton-line"></div><div class="skeleton-line"></div></div></div>`;
    resultsGrid.innerHTML = h;
  }

  // Was a 48-line near-copy of renderRecommendationCards that drifted out of sync:
  // it offered a Download button for cloud and local tracks (which downloadSong()
  // always refuses) and it never grew the newer card actions. One renderer means
  // search results and every other grid behave identically by construction.
  // The empty case is handled by the caller, which shows "No results found."
  function renderResults(results) {
    renderRecommendationCards(resultsGrid, results, { saveQueryOnPlay: true });
  }

  /* ================================================================
     PLAYER
     ================================================================ */
  let audioRetryCount = 0;

  // Changing crossOrigin restarts the resource-selection algorithm, so it has
  // to be set before src and only when it actually changes.
  function applyCrossOrigin(mode) {
    const current = audioPlayer.getAttribute('crossorigin');
    if (mode === null) {
      if (current !== null) audioPlayer.removeAttribute('crossorigin');
    } else if (current !== mode) {
      audioPlayer.setAttribute('crossorigin', mode);
    }
  }

  // Every call site used to be `audioPlayer.play().catch(() => {})`, so a
  // blocked autoplay or an unsupported codec looked identical to "nothing
  // happened at all". Errors are now surfaced, minus the two rejection types
  // that are normal (a superseded src, and the element's own error event which
  // already owns the retry/skip logic).
  function startPlayback(song) {
    if (typeof AudioOutputManager !== 'undefined' && AudioOutputManager.currentDeviceId && AudioOutputManager.currentDeviceId !== 'default') {
      AudioOutputManager.applySinkId(AudioOutputManager.currentDeviceId).catch(() => {});
    }
    if (typeof EqualizerManager !== 'undefined' && EqualizerManager.updateVolume) {
      EqualizerManager.updateVolume();
    }
    const attempt = audioPlayer.play();
    if (!attempt || typeof attempt.catch !== 'function') return;
    PlaybackDiagnostics.record('play()', { songId: song && song.id });
    attempt.then(() => {
      EqualizerManager.resumeContext();
      if (typeof EqualizerManager !== 'undefined' && EqualizerManager.updateVolume) {
        EqualizerManager.updateVolume();
      }
    }).catch(err => {
      if (currentSong !== song) return;
      const name = err && err.name;
      if (name === 'AbortError') return;
      if (name === 'NotAllowedError') {
        toast('Press play to start audio — your browser blocked autoplay.');
        return;
      }
      console.warn('[player] play() failed:', name, err && err.message);
      if (name !== 'NotSupportedError') {
        toast(`Could not play "${String(song.title || 'track').slice(0, 24)}".`);
      }
    });
  }

  const isStreamableTrackId = (id) => typeof id === 'string' && (/^[a-zA-Z0-9_-]{11}$/.test(id) || /^sv_[a-zA-Z0-9_-]{4,24}$/.test(id));
  function buildStreamUrl(song, extra = '') {
    if (!song || !song.id) return '';
    const params = [`quality=${encodeURIComponent(audioQuality)}`];
    if (song.title) params.push(`title=${encodeURIComponent(String(song.title).slice(0, 100))}`);
    if (song.channel) params.push(`artist=${encodeURIComponent(String(song.channel).slice(0, 80))}`);
    if (extra) params.push(extra);
    return `/api/stream/${encodeURIComponent(song.id)}?${params.join('&')}`;
  }
  function buildPrefetchUrl(song) {
    if (!song || !song.id) return '';
    const params = [`quality=${encodeURIComponent(audioQuality)}`];
    if (song.title) params.push(`title=${encodeURIComponent(String(song.title).slice(0, 100))}`);
    if (song.channel) params.push(`artist=${encodeURIComponent(String(song.channel).slice(0, 80))}`);
    return `/api/prefetch/${encodeURIComponent(song.id)}?${params.join('&')}`;
  }

  function playSong(song) {
    if (!song || !song.id) return;
    if (PlaybackController.shouldIgnoreDuplicatePlay(song)) return;
    const token = PlaybackController.beginTrack(song);
    if (YouTubeDirectPlayer.isActive) {
      YouTubeDirectPlayer.stop();
    }
    if (ResumeManager.safetyTimer) {
      clearTimeout(ResumeManager.safetyTimer);
      ResumeManager.safetyTimer = null;
    }
    recordListenTime();
    audioRetryCount = 0;

    let idx = queue.findIndex(s => s.id === song.id);
    if (idx === -1) { queue.push(song); idx = queue.length - 1; }
    currentIndex = idx;
    currentSong = song;
    noteSongPlayed(song);

    StreamWatchdog.onTrackChange(song);
    CrossfadeManager.onTrackStart(song);

    npThumbnail.src = thumb(song);
    const _npWrap = $('#npThumbWrap');
    if (_npWrap) _npWrap.classList.remove('art-missing');
    npTitle.textContent = song.title;
    npChannel.textContent = song.channel;
    updateLikeBtn();

    isSeeking = false;
    pendingSeekTarget = null;
    const initDur = (song && Number(song.duration) > 0) ? Number(song.duration) : 0;
    npDuration.textContent = initDur > 0 ? fmtTime(initDur) : '0:00';
    npCurrentTime.textContent = '0:00';
    npProgressFill.style.width = '0%';
    npProgressThumb.style.left = '0%';

    PlaybackController.transition(PLAYBACK_STATES.LOADING);

    PlaybackController.expectedPauseSource = 'track_switch';
    PlaybackDiagnostics.record('beginTrack', { songId: song.id, note: song.isDownloaded ? 'offline' : song.isLocal ? 'local' : song.isCloud ? 'cloud' : 'stream' });
    if (song.isDownloaded) {
      audioPlayer.pause();
      if (song.streamUrl) {
        audioPlayer.src = song.streamUrl;
        startPlayback(song);
      } else if (typeof DownloadedSongsManager !== 'undefined') {
        DownloadedSongsManager.resolveStreamUrl(song).then(url => {
          if (!PlaybackController.isCurrentToken(token, song)) return;
          if (!url) {
            PlaybackController.transition(PLAYBACK_STATES.FAILED, { reason: 'Offline file missing', songId: song.id });
            toast('Downloaded offline file not found.');
            return;
          }
          audioPlayer.src = url;
          startPlayback(song);
        }).catch(() => {
          if (PlaybackController.isCurrentToken(token, song)) {
            PlaybackController.transition(PLAYBACK_STATES.FAILED, { reason: 'Offline file load error', songId: song.id });
            toast('Could not load downloaded offline file.');
          }
        });
      }
    } else if (song.isLocal) {
      audioPlayer.pause();
      LocalFileManager.resolveStreamUrl(song).then(url => {
        if (!PlaybackController.isCurrentToken(token, song)) return;
        if (!url) {
          PlaybackController.transition(PLAYBACK_STATES.FAILED, { reason: 'Local file missing', songId: song.id });
          toast('This local file is no longer stored. Re-import it from your device.');
          return;
        }
        audioPlayer.src = url;
        startPlayback(song);
      }).catch(() => {
        if (PlaybackController.isCurrentToken(token, song)) {
          PlaybackController.transition(PLAYBACK_STATES.FAILED, { reason: 'Local file load error', songId: song.id });
          toast('Could not load local audio file.');
        }
      });
    } else if (song.isCloud) {
      applyCrossOrigin(EqualizerManager.audioCtx ? 'anonymous' : null);
      if (song.streamUrl) {
        audioPlayer.src = song.streamUrl;
        startPlayback(song);
      } else {
        audioPlayer.pause();
        CloudMusicEngine.getStreamUrl(song.id).then(url => {
          if (!PlaybackController.isCurrentToken(token, song)) return;
          if (url) {
            song.streamUrl = url;
            audioPlayer.src = url;
            startPlayback(song);
          } else {
            PlaybackController.transition(PLAYBACK_STATES.FAILED, { reason: 'Cloud stream URL unavailable', songId: song.id });
            toast(`Could not start "${String(song.title || 'track').slice(0, 24)}".`);
          }
        }).catch(() => {
          if (PlaybackController.isCurrentToken(token, song)) {
            PlaybackController.transition(PLAYBACK_STATES.FAILED, { reason: 'Cloud service unreachable', songId: song.id });
            toast('Could not reach the music service.');
          }
        });
      }
    } else {
      if (YouTubeDirectPlayer.isActive) {
        YouTubeDirectPlayer.stop();
      }
      applyCrossOrigin(null);
      const preloaded = typeof QueuePreloader !== 'undefined' ? QueuePreloader.getResolvedUrl(song.id) : null;
      // Play direct 320 kbps CDN URL straight from Akamai/Azure (zero proxy bottleneck, 15-20 MB/s!)
      const directCdn = (audioQuality !== 'low' && typeof song.directUrl === 'string' && song.directUrl.startsWith('https://')) ? song.directUrl : null;
      audioPlayer.src = directCdn || preloaded || buildStreamUrl(song);
      startPlayback(song);
    }

    // History
    addToHistory(song);

    updateQueueUI();
    ResumeManager.saveQueueState();
    highlightResults();
    toast(`▶ ${song.title}`);

    // Update Floating Orb, Dynamic Island, PiP, Spotify Mobile & MediaSession
    AppleOrbController.updateSong(song, isPlaying);
    DynamicIslandHeaderManager.updateSong(song, isPlaying);
    CanvasPiPManager.updateSong(song);
    SpotifyMobileController.syncSong(song);
    updateMediaSession(song);

    // Trigger Predictive Pre-loader, Synced Lyrics, Dynamic Ambient Theme & Daily Diary
    if (typeof QueuePreloader !== 'undefined') QueuePreloader.onTrackChange(currentIndex);
    if (typeof SyncedLyricsManager !== 'undefined') SyncedLyricsManager.onTrackChange(song);
    if (typeof AmbientThemeExtractor !== 'undefined') AmbientThemeExtractor.onTrackChange(song);
    if (typeof DailyDiaryManager !== 'undefined') DailyDiaryManager.onSongPlayed(song);

    // Set document title
    document.title = `${song.title} — MusicFlow`;

    // Fetch lyrics only when the panel is open to keep track changes responsive.
    if ($('#lyricsPanel')?.classList.contains('open')) fetchLyrics(song.id);
  }

  function togglePlayPause(source = 'user') {
    if (YouTubeDirectPlayer.isActive) {
      if (isPlaying) {
        PlaybackController.pause({ source });
      } else {
        PlaybackController.resume();
      }
      return;
    }
    if (!audioPlayer.getAttribute('src') && currentSong && currentSong.id) {
      playSong(currentSong);
      return;
    }
    if (!audioPlayer.src || currentIndex < 0) return;
    if (audioPlayer.paused || PlaybackController.state === PLAYBACK_STATES.FAILED) {
      PlaybackController.resume();
    } else {
      PlaybackController.pause({ source });
    }
  }

  function setPlayState(playing) {
    isPlaying = playing;
    const playIcon = $('.play-icon');
    const pauseIcon = $('.pause-icon');
    if (playIcon) playIcon.style.display = playing ? 'none' : '';
    if (pauseIcon) pauseIcon.style.display = playing ? '' : 'none';
    if (playPauseBtn) playPauseBtn.title = playing ? 'Pause' : 'Play';
    if (nowPlayingBar) nowPlayingBar.classList.toggle('playing', playing);
    if (document.body) document.body.classList.toggle('is-paused', !playing);
    if (typeof CanvasPiPManager !== 'undefined' && document.pictureInPictureElement) {
      if (playing && !document.hidden) CanvasPiPManager.startRenderLoop();
      else { CanvasPiPManager.stopRenderLoop(); CanvasPiPManager.drawFrame(); }
    }
    
    // Sync with Apple Orb, Dynamic Island, Spotify Mobile & MediaSession
    AppleOrbController.setPlaying(playing);
    DynamicIslandHeaderManager.setPlaying(playing);
    SpotifyMobileController.syncPlayState(playing);
    // Keep mediaSession + native bridge synchronized without triggering redundant calls
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
    } else {
      syncBridgePlaybackState(playing);
    }
    if (!window.MusicFlowAndroid) {
      syncBridgePlaybackState(playing);
    }
  }

  /* ----------------------------------------------------------------
     Shuffle bookkeeping.

     Picking a random index every time replayed tracks while others never came
     up at all, never stopped when repeat was off, and left Prev with no idea
     what had actually been played. A bag of unplayed ids fixes the first two;
     playOrderHistory fixes Prev.
     ---------------------------------------------------------------- */
  let playOrderHistory = [];  // song ids in the order they really played
  let shuffleBag = [];        // ids not yet played in this shuffle cycle

  function resetShuffleBag(excludeId) {
    shuffleBag = queue.map(s => s.id).filter(id => id && id !== excludeId);
  }

  function noteSongPlayed(song) {
    if (!song || !song.id) return;
    if (playOrderHistory[playOrderHistory.length - 1] !== song.id) playOrderHistory.push(song.id);
    if (playOrderHistory.length > 200) playOrderHistory.shift();
    const bi = shuffleBag.indexOf(song.id);
    if (bi !== -1) shuffleBag.splice(bi, 1);
  }

  // Appends fresh recommendations and keeps playing. Returns true if it has
  // taken responsibility for what plays next (asynchronously).
  function tryAutoQueue() {
    // Fall back to the stored value: the checkbox is the source of truth while
    // the page is up, but it may not exist yet on very early track ends.
    const el = $('#settingAutoQueue');
    const enabled = el ? el.checked : Storage.get('autoQueue', true) !== false;
    if (!enabled || !currentSong) return false;
    const startedFor = currentSong;
    toast('♾️ Endless Auto-Queue: Loading next tracks...');
    loadRecommendations(true).then(() => {
      // The user can pick another track or clear the queue while the fetch is in
      // flight. The old code captured an index up front and played queue[n]
      // afterwards, which by then pointed at the wrong slot — or at undefined,
      // silently ending playback right after promising the next track.
      if (currentSong !== startedFor) return;
      const fresh = recommendedSongs.filter(s => s && s.id && !queue.some(q => q.id === s.id));
      if (fresh.length) {
        queue.push(...fresh);
        if (isShuffle) shuffleBag.push(...fresh.map(s => s.id));
        updateQueueUI();
        playSong(fresh[0]);
        return;
      }
      if (repeatMode === 'all' && queue.length) playSong(queue[0]);
      else toast('Nothing more to play — try a search to keep going');
    }).catch(() => toast('Could not load more tracks'));
    return true;
  }

  function playNext() {
    if (!queue.length) return;

    if (isShuffle) {
      // Ids can leave the queue between picks (remove / clear).
      shuffleBag = shuffleBag.filter(id => queue.some(s => s.id === id));
      if (!shuffleBag.length) {
        // Every track in the queue has now been played once. Shuffle used to
        // ignore repeatMode entirely and walk randomly forever.
        if (repeatMode === 'all') resetShuffleBag(currentSong && currentSong.id);
        else if (tryAutoQueue()) return;
        else { PlaybackController.expectedPauseSource = 'end_of_queue'; audioPlayer.pause(); toast('🔀 Shuffle finished — every track played'); return; }
      }
      if (!shuffleBag.length) { PlaybackController.expectedPauseSource = 'end_of_queue'; audioPlayer.pause(); return; }
      const pickId = shuffleBag[Math.floor(Math.random() * shuffleBag.length)];
      const next = queue.find(s => s.id === pickId);
      if (next) playSong(next);
      return;
    }

    const n = currentIndex + 1;
    if (n < queue.length) { playSong(queue[n]); return; }

    // End of the queue. An explicit Repeat All has to win over auto-queue —
    // auto-queue is on by default, so its early `return` meant Repeat ALL never
    // actually looped a playlist, it appended unrelated recommendations instead.
    if (repeatMode === 'all') { playSong(queue[0]); return; }
    if (tryAutoQueue()) return;
    PlaybackController.expectedPauseSource = 'end_of_queue';
    audioPlayer.pause();
  }

  function playPrev() {
    if (!queue.length) return;
    if (audioPlayer.currentTime > 3) { audioPlayer.currentTime = 0; return; }

    // With shuffle on, the previous track is whatever actually played before —
    // not queue[currentIndex - 1], which is a track the user probably never heard.
    if (isShuffle) {
      for (let i = playOrderHistory.length - 2; i >= 0; i--) {
        const prev = queue.find(s => s.id === playOrderHistory[i]);
        if (prev) {
          // Rewind the trail so pressing Prev repeatedly keeps walking back
          // instead of bouncing between two tracks.
          playOrderHistory.length = i;
          playSong(prev);
          return;
        }
      }
      audioPlayer.currentTime = 0;
      return;
    }

    const p = currentIndex - 1;
    if (p >= 0) playSong(queue[p]);
    else if (repeatMode === 'all') playSong(queue[queue.length - 1]);
    else audioPlayer.currentTime = 0;
  }

  function onEnd() {
    recordListenTime();
    PlaybackController.cancelPending();
    PlaybackController.transition(PLAYBACK_STATES.COMPLETED);
    if (SleepTimerManager.consumeStopAfterTrack()) return;
    if (repeatMode === 'one') {
      audioPlayer.currentTime = 0;
      playStartTime = Date.now();
      PlaybackController.transition(PLAYBACK_STATES.LOADING);
      startPlayback(currentSong || {});
    }
    else playNext();
  }

  async function onAudioError() {
    const song = currentSong;
    if (!song) return;

    const code = audioPlayer.error && audioPlayer.error.code;
    if (code === 1 /* MEDIA_ERR_ABORTED */) return;
    if (!audioPlayer.getAttribute('src')) return;

    const kindMap = { 2: 'MEDIA_ERR_NETWORK', 3: 'MEDIA_ERR_DECODE', 4: 'MEDIA_ERR_SRC_NOT_SUPPORTED' };
    const kind = kindMap[code] || 'MEDIA_ERR_UNKNOWN';
    PlaybackController.handleRecoverableError(kind, `audio element error code=${code}`, song, { probe: true });
  }

  function getEffectiveDuration() {
    if (YouTubeDirectPlayer.isActive) {
      const yd = YouTubeDirectPlayer.getDuration();
      if (yd > 0) return yd;
      if (currentSong && Number.isFinite(Number(currentSong.duration)) && Number(currentSong.duration) > 0) {
        return Number(currentSong.duration);
      }
    }
    const ad = Number(audioPlayer.duration);
    if (Number.isFinite(ad) && ad > 0) return ad;
    if (currentSong && Number.isFinite(Number(currentSong.duration)) && Number(currentSong.duration) > 0) {
      return Number(currentSong.duration);
    }
    return 0;
  }

  function onTimeUpdate() {
    if (isSeeking) return;

    if (pendingSeekTarget !== null) {
      if (Date.now() < pendingSeekExpiry) {
        const cur = YouTubeDirectPlayer.isActive ? YouTubeDirectPlayer.getCurrentTime() : (audioPlayer.currentTime || 0);
        if (audioPlayer.seeking || Math.abs(cur - pendingSeekTarget) > 1.5) {
          return;
        }
      }
      pendingSeekTarget = null;
    }

    const c = YouTubeDirectPlayer.isActive ? YouTubeDirectPlayer.getCurrentTime() : (audioPlayer.currentTime || 0);
    const d = getEffectiveDuration();
    if (typeof QueuePreloader !== 'undefined') QueuePreloader.onTimeUpdate(c, d);
    if (typeof SyncedLyricsManager !== 'undefined') SyncedLyricsManager.onTimeUpdate(c);
    if (typeof DailyDiaryManager !== 'undefined') DailyDiaryManager.onTimeUpdate(c);
    npCurrentTime.textContent = fmtTime(c);
    if (d > 0) {
      const p = Math.max(0, Math.min(100, (c / d) * 100));
      npProgressFill.style.width = p + '%';
      npProgressThumb.style.left = p + '%';

      // Sync position with Device Lockscreen, Bluetooth car unit, and Smartwatch
      if ('mediaSession' in navigator && typeof navigator.mediaSession.setPositionState === 'function') {
        try {
          if (Number.isFinite(d) && Number.isFinite(c) && c <= d) {
            navigator.mediaSession.setPositionState({
              duration: d,
              playbackRate: audioPlayer.playbackRate || 1,
              position: Math.max(0, Math.min(d, c))
            });
          }
        } catch (e) {}
      }
    }
    
    // Sync with Apple Orb & Lyrics & Spotify Mobile
    SpotifyMobileController.syncTime(c, d);
    AppleOrbController.updateProgress(c, d);
    syncLyrics(c);
    ResumeManager.note();
    CrossfadeManager.tick();
  }

  function onSeeked() {
    pendingSeekTarget = null;
    onTimeUpdate();
  }

  function onMeta() {
    const dur = getEffectiveDuration();
    if (dur > 0) {
      npDuration.textContent = fmtTime(dur);
    }
    // Duration is only known now, so a pending resume seek can finally be
    // validated and applied.
    ResumeManager.applyPendingSeek();
  }

  /* ================================================================
     RESUME + AUTOPLAY
     Lets the desktop shortcut open straight into whatever was playing
     when the app was last closed, at the second it stopped.
     ================================================================ */
  const ResumeManager = {
    pendingSeek: null,
    lastSaveAt: 0,
    fadeTimer: null,
    safetyTimer: null,

    // Called from onTimeUpdate, which fires ~4x a second. localStorage writes
    // are synchronous, so this is throttled hard.
    note() {
      const now = Date.now();
      if (now - this.lastSaveAt < 5000) return;
      this.lastSaveAt = now;
      this.save();
    },

    save() {
      this.saveQueueState();
      if (!currentSong || !currentSong.id) return;
      const song = Object.assign({}, currentSong);
      delete song.streamUrl;
      Storage.setLocal('resume', {
        song,
        position: Number(audioPlayer.currentTime) || 0,
        duration: Number(audioPlayer.duration) || 0,
        savedAt: Date.now()
      });
    },

    saveQueueState() {
      try {
        const sanitized = (queue || []).slice(0, 150).filter(s => s && s.id).map(s => {
          const c = Object.assign({}, s);
          if (c.isLocal || c.isDownloaded) delete c.streamUrl;
          return c;
        });
        Storage.setLocal('queueState', {
          queue: sanitized,
          currentIndex: currentIndex >= 0 && currentIndex < sanitized.length ? currentIndex : -1,
          playOrderHistory: (playOrderHistory || []).slice(-100),
          shuffleBag: (shuffleBag || []).slice(0, 150),
          savedAt: Date.now(),
        });
      } catch {}
    },

    restoreQueueState() {
      try {
        const qs = Storage.get('queueState', null);
        if (qs && Array.isArray(qs.queue) && qs.queue.length > 0 && queue.length === 0) {
          queue = qs.queue.filter(s => s && s.id);
          if (typeof qs.currentIndex === 'number' && qs.currentIndex >= 0 && qs.currentIndex < queue.length) {
            currentIndex = qs.currentIndex;
            currentSong = queue[currentIndex];
            const saved = Storage.get('resume', null);
            const savedPos = (saved && saved.song && saved.song.id === currentSong.id) ? (Number(saved.position) || 0) : 0;
            this.pendingSeek = savedPos > 5 ? savedPos : null;
            updateTrackUI(currentSong);
            if (npDuration && Number(currentSong.duration) > 0) npDuration.textContent = fmtTime(Number(currentSong.duration));
            if (npCurrentTime && savedPos > 0) npCurrentTime.textContent = fmtTime(savedPos);
          }
          if (Array.isArray(qs.playOrderHistory)) playOrderHistory = qs.playOrderHistory.filter(Boolean);
          if (Array.isArray(qs.shuffleBag)) shuffleBag = qs.shuffleBag.filter(id => queue.some(s => s.id === id));
          updateQueueUI();
        }
      } catch {}
    },

    applyPendingSeek() {
      const target = this.pendingSeek;
      if (target == null) return;
      this.pendingSeek = null;
      const dur = Number(audioPlayer.duration) || 0;
      if (!dur || !isFinite(dur)) return;
      // Never resume inside the last 15 seconds. Landing on a fade-out and
      // immediately skipping is worse than starting the track over.
      if (target > 0 && target < dur - 15) {
        try { audioPlayer.currentTime = target; } catch (e) {}
      }
    },

    // Ramp up from silence so a track resuming mid-phrase does not slam in.
    fadeIn(ms) {
      clearInterval(this.fadeTimer);
      const target = steadyVolume();
      const steps = 24;
      let i = 0;
      this.fadeTimer = setInterval(() => {
        i++;
        audioPlayer.volume = Math.max(0, Math.min(target, (target * i) / steps));
        if (i >= steps) {
          clearInterval(this.fadeTimer);
          this.fadeTimer = null;
          audioPlayer.volume = target;
        }
      }, Math.max(10, Math.floor(ms / steps)));
    },

    wantsAutoplay() {
      try {
        if (new URLSearchParams(location.search).has('autoplay')) return true;
      } catch (e) {}
      return /(^|[#&])autoplay\b/.test(location.hash || '');
    },

    autoplay() {
      const saved = Storage.get('resume', null);
      if (saved && saved.song && saved.song.id) {
        this.start(saved.song, Number(saved.position) || 0);
        return;
      }
      // Nothing to resume — fall back to the most recently played track so the
      // shortcut still starts music. If even that is empty (fresh install),
      // stay silent rather than playing something arbitrary.
      const hist = validHistory();
      if (hist.length) this.start(hist[0].song, 0);
    },

    start(song, position) {
      if (!song || !song.id) return;
      this.pendingSeek = position > 5 ? position : null;
      if (this.safetyTimer) { clearTimeout(this.safetyTimer); this.safetyTimer = null; }

      // Silence before the first sample, then fade up once audio truly starts.
      audioPlayer.volume = 0;
      const onPlaying = () => {
        audioPlayer.removeEventListener('playing', onPlaying);
        if (this.safetyTimer) { clearTimeout(this.safetyTimer); this.safetyTimer = null; }
        this.fadeIn(900);
      };
      audioPlayer.addEventListener('playing', onPlaying);

      // Safety net: if playback never starts — blocked autoplay, dead stream,
      // missing local file — restore the volume. Leaving a silent player behind
      // a full-looking slider is exactly the sleep-timer bug all over again.
      this.safetyTimer = setTimeout(() => {
        this.safetyTimer = null;
        if (currentSong !== song) {
          audioPlayer.removeEventListener('playing', onPlaying);
          return;
        }
        if (!this.fadeTimer && audioPlayer.paused) {
          audioPlayer.removeEventListener('playing', onPlaying);
          audioPlayer.volume = steadyVolume();
        }
      }, 8000);

      playSong(song);
    }
  };

  /* ================================================================
     CROSSFADE  (Settings → Crossfade, 0–3 s)

     Fades the outgoing track's last N seconds down to silence and brings the
     incoming track's first N seconds back up, so a track change has no abrupt
     cut and no silent gap.

     Deliberately a *single-element* fade rather than two overlapping <audio>
     elements, which is the textbook implementation:
       - EqualizerManager calls createMediaElementSource(audioPlayer) once and
         that binding can never be re-pointed or undone. A second element would
         silently lose the EQ, bass boost and spatial audio — no error, just a
         flat sound on every other track.
       - The transcode branch of /api/stream answers with Accept-Ranges: none,
         so seeking a second element to the outgoing position is unreliable, and
         would fail differently for local blobs, cloud URLs and transcodes.
       - All 81 audioPlayer references would have to learn which element is
         live, against the explicit "do not change existing playback logic
         unnecessarily".

     The ramp moves a gain *factor* (0..1) on top of the user's own volume
     instead of writing absolute levels, so dragging the slider or hitting mute
     mid-fade still wins and there is no stale target to restore.
     ================================================================ */

  function clampCrossfadeSeconds(v) {
    // Number('') is 0 and Number('x') is NaN; both mean "off".
    const n = Math.round(Number(v) || 0);
    return n > 0 ? Math.min(10, n) : 0;
  }

  const CrossfadeManager = {
    seconds: 0,
    fadeTimer: null,
    // 'out' = tail fading down, 'in' = head rising, 'idle' = not our business.
    phase: 'idle',
    // The next playSong() should rise from silence.
    _fadeInArmed: false,
    // A crossfade — not the user, not ResumeManager, not the sleep timer — is
    // what put the element volume below the slider. Only then may we restore.
    _leftVolumeLow: false,
    _onPlaying: null,
    _safetyTimer: null,

    init() {
      this.seconds = clampCrossfadeSeconds(Storage.get('crossfade', 0));
      const el = $('#settingCrossfade');
      if (el) {
        el.value = String(this.seconds);
        // 'input', not 'change': the label has to follow the thumb.
        el.addEventListener('input', (e) => this.set(e.target.value));
      }
      this.updateLabel();
    },

    isOn() { return this.seconds > 0; },

    set(v) {
      this.seconds = clampCrossfadeSeconds(v);
      Storage.set('crossfade', this.seconds);
      this.updateLabel();
      // Switching it off halfway through a fade would strand the track silent.
      if (!this.isOn()) this.cancel();
    },

    updateLabel() {
      const label = $('#crossfadeValLabel');
      if (label) label.textContent = this.isOn() ? `${this.seconds}s` : 'Off';
      const el = $('#settingCrossfade');
      if (el && el.value !== String(this.seconds)) el.value = String(this.seconds);
    },

    clearRamp() {
      if (this.fadeTimer) { clearInterval(this.fadeTimer); this.fadeTimer = null; }
    },

    // from/to are gain factors in 0..1, multiplied by the live steady volume on
    // every step. One interval at a time, always cleared, always settling exactly
    // on `to` — a ramp that stops one step early leaves audible residue.
    rampTo(from, to, ms, done) {
      this.clearRamp();
      const steps = Math.max(4, Math.min(60, Math.round(ms / 40)));
      const apply = (f) => {
        try { audioPlayer.volume = Math.max(0, Math.min(1, f * steadyVolume())); } catch (e) {}
      };
      let i = 0;
      apply(from);
      this.fadeTimer = setInterval(() => {
        i++;
        if (i >= steps) {
          this.clearRamp();
          apply(to);
          if (done) done();
          return;
        }
        apply(from + (to - from) * (i / steps));
      }, Math.max(20, Math.round(ms / steps)));
    },

    // Restores only when a crossfade is what lowered the volume. Restoring
    // unconditionally would clobber ResumeManager.start(), which sets volume 0
    // on purpose and runs its own fade-in.
    restoreIfLowered() {
      if (!this._leftVolumeLow) return;
      this._leftVolumeLow = false;
      try { audioPlayer.volume = steadyVolume(); } catch (e) {}
    },

    // One-shot listener + safety timer are held on the instance so a rapid run
    // of skips cannot pile up duplicates or leave a stale timer behind.
    detachPlaying() {
      if (this._onPlaying) {
        audioPlayer.removeEventListener('playing', this._onPlaying);
        this._onPlaying = null;
      }
      if (this._safetyTimer) { clearTimeout(this._safetyTimer); this._safetyTimer = null; }
    },

    cancel() {
      this.clearRamp();
      this.detachPlaying();
      this.phase = 'idle';
      this._fadeInArmed = false;
      this.restoreIfLowered();
    },

    // Called from onTimeUpdate (~4x/sec), so the common "nowhere near the end"
    // case must cost nothing: a few numeric comparisons and no allocation.
    tick() {
      if (!this.isOn()) return;
      // Repeat-one re-plays the same file, so there is no incoming track. Fading
      // here would just dip to silence once per lap.
      if (repeatMode === 'one') { if (this.phase === 'out') this.cancel(); return; }
      // The sleep timer runs its own minute-long fade on this same element. Two
      // ramps sharing one volume land wherever the last interval happened to
      // fire, so the later feature yields to the one already running.
      if (SleepTimerManager.fadeInterval) return;
      if (audioPlayer.paused) return;

      const d = Number(audioPlayer.duration);
      const c = Number(audioPlayer.currentTime);
      // Live streams report Infinity, a fresh element reports NaN.
      if (!isFinite(d) || d <= 0 || !isFinite(c)) return;
      const remaining = d - c;

      if (remaining > this.seconds + 0.25) {
        // Seeked back out of the tail: stop and undo the dip, or the rest of the
        // track plays silent.
        if (this.phase === 'out') this.cancel();
        return;
      }
      if (this.phase !== 'idle') return;
      // Under ~150ms there is no room for a fade, only for a click.
      if (remaining <= 0.15) return;
      if (!this.hasFollowUp()) return;

      this.phase = 'out';
      this._fadeInArmed = true;
      this._leftVolumeLow = true;
      this.rampTo(1, 0, Math.max(150, remaining * 1000));
    },

    // Nothing after this track means playback simply stops, and fading out would
    // clip the ending for no reason. Mirrors how tryAutoQueue() resolves the
    // auto-queue setting: the checkbox while the page is up, storage otherwise.
    hasFollowUp() {
      if (repeatMode === 'all') return queue.length > 0;
      if (isShuffle) return shuffleBag.length > 0;
      if (currentIndex >= 0 && currentIndex < queue.length - 1) return true;
      const el = $('#settingAutoQueue');
      return el ? !!el.checked : Storage.get('autoQueue', true) !== false;
    },

    onTrackStart(song) {
      this.clearRamp();
      this.detachPlaying();
      const armed = this._fadeInArmed && this.isOn() && !audioPlayer.muted;
      this._fadeInArmed = false;
      if (!armed) {
        this.phase = 'idle';
        // Covers the track *after* a fade that never got its fade-in (dead
        // stream, blocked autoplay): without this it would play at volume 0.
        this.restoreIfLowered();
        return;
      }

      this.phase = 'in';
      this._leftVolumeLow = true;
      try { audioPlayer.volume = 0; } catch (e) {}
      const onPlaying = () => {
        this.detachPlaying();
        // Skipped again while this one was still buffering.
        if (currentSong !== song) { this.phase = 'idle'; this.restoreIfLowered(); return; }
        this.rampTo(0, 1, this.seconds * 1000, () => {
          this.phase = 'idle';
          this._leftVolumeLow = false;
        });
      };
      this._onPlaying = onPlaying;
      audioPlayer.addEventListener('playing', onPlaying);
      // Safety net: if audio never starts at all, put the volume back rather
      // than leaving a silent player behind a full-looking slider.
      this._safetyTimer = setTimeout(() => {
        this._safetyTimer = null;
        if (this.phase === 'in' && !this.fadeTimer) {
          this.detachPlaying();
          this.phase = 'idle';
          this.restoreIfLowered();
        }
      }, 8000);
    },

    onPause() {
      // Some browsers pause the element as it ends. That pause *is* the
      // crossfade boundary — cancelling here would disarm the fade-in the next
      // track is about to use.
      if (audioPlayer.ended) return;
      // playSong() deliberately pauses before swapping src on the local and
      // cloud paths, which fires 'pause' *after* the fade-in was set up.
      // Cancelling on that would undo the fade for exactly those two sources —
      // and a real user pause during a fade-in needs no handling either: the
      // ramp finishes at the user's own level, which is where it was heading.
      if (this.phase === 'in') return;
      this.cancel();
    },

    onPlay() {
      // A fade-in already set up owns the volume; leave it alone.
      if (this.phase === 'in') return;
      // Otherwise this is the user restarting a track we had faded to silence
      // (last in the queue, or a skip that failed). That path is
      // togglePlayPause -> startPlayback, which never touches playSong, so
      // without this the player stays mute behind a full slider.
      this.cancel();
    }
  };


  // Shuffle & Repeat
  function toggleShuffle() {
    isShuffle = !isShuffle;
    $('#shuffleBtn')?.classList.toggle('active', isShuffle);
    Storage.set('shuffle', isShuffle);
    // Start a fresh cycle so turning shuffle on plays everything else in the
    // queue once before repeating anything.
    if (isShuffle) resetShuffleBag(currentSong && currentSong.id);
    else shuffleBag = [];
    if (isMobileSheetOpen()) reflectMobileSheetState();
    if (typeof SpotifyMobileController !== 'undefined' && SpotifyMobileController.syncShuffleRepeat) {
      SpotifyMobileController.syncShuffleRepeat();
    }
    toast(isShuffle ? 'Shuffle ON' : 'Shuffle OFF');
  }

  function toggleRepeat() {
    const modes = ['off', 'all', 'one'];
    repeatMode = modes[(modes.indexOf(repeatMode) + 1) % 3];
    $('#repeatBtn')?.classList.toggle('active', repeatMode !== 'off');
    Storage.set('repeat', repeatMode);
    updateRepeatIcon();
    if (isMobileSheetOpen()) reflectMobileSheetState();
    if (typeof SpotifyMobileController !== 'undefined' && SpotifyMobileController.syncShuffleRepeat) {
      SpotifyMobileController.syncShuffleRepeat();
    }
    toast('Repeat: ' + repeatMode.toUpperCase());
  }

  function updateRepeatIcon() {
    const btn = $('#repeatBtn');
    if (!btn) return;
    if (repeatMode === 'one') btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/><text x="12" y="16" text-anchor="middle" fill="currentColor" stroke="none" font-size="9" font-weight="bold">1</text></svg>`;
    else btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>`;
  }

  // Volume
  // Where the element volume belongs when nothing is fading. `muted` and the
  // slider were combined by hand in four places; a fade that read one of them
  // wrong is silent, so there is now exactly one definition.
  function steadyVolume() {
    return audioPlayer && audioPlayer.muted ? 0 : volume;
  }

  function toggleMute() {
    audioPlayer.muted = !audioPlayer.muted;
    // Any fade (crossfade, resume, sleep timer) can leave the element volume at
    // or near zero, which `muted` hides completely. Unmuting would then appear
    // to do nothing at all, so put the user's level back on the way out.
    if (!audioPlayer.muted) audioPlayer.volume = volume;
    setMuteIcon(audioPlayer.muted);
    if (typeof EqualizerManager !== 'undefined' && EqualizerManager.updateVolume) {
      EqualizerManager.updateVolume();
    }
    updateVolumeUI();
  }


  function setMuteIcon(muted) {
    const on = $('.vol-on-icon'), off = $('.vol-off-icon');
    if (on) on.style.display = muted ? 'none' : '';
    if (off) off.style.display = muted ? '' : 'none';
    setMobileMuteIcon(muted);
  }

  function updateVolumeUI() {
    const v = steadyVolume();
    if (npVolumeFill) npVolumeFill.style.width = (v * 100) + '%';
    if (npVolumeThumb) npVolumeThumb.style.left = (v * 100) + '%';
    const mobile = $('#mobileVolumeRange');
    if (mobile) mobile.value = String(Math.round(v * 100));
  }

  function startVolChange(e) {
    e.preventDefault(); updateVolEvt(e);
    // touchmove has to be non-passive and preventDefault, or the page scrolls
    // underneath the finger while the slider is being dragged.
    const mv = (ev) => { if (ev.cancelable) ev.preventDefault(); updateVolEvt(ev); };
    const up = () => {
      document.removeEventListener('mousemove', mv);
      document.removeEventListener('mouseup', up);
      document.removeEventListener('touchmove', mv);
      document.removeEventListener('touchend', up);
      document.removeEventListener('touchcancel', up);
    };
    document.addEventListener('mousemove', mv); document.addEventListener('mouseup', up);
    document.addEventListener('touchmove', mv, { passive: false });
    document.addEventListener('touchend', up);
    document.addEventListener('touchcancel', up);
  }

  function updateVolEvt(e) {
    if (ResumeManager.fadeTimer) { clearInterval(ResumeManager.fadeTimer); ResumeManager.fadeTimer = null; }
    const r = npVolumeBar.getBoundingClientRect();
    const x = e.touches ? e.touches[0].clientX : e.clientX;
    volume = Math.max(0, Math.min(1, (x - r.left) / r.width));
    audioPlayer.volume = volume; audioPlayer.muted = false;
    setMuteIcon(false);
    if (typeof EqualizerManager !== 'undefined' && EqualizerManager.updateVolume) {
      EqualizerManager.updateVolume();
    }
    updateVolumeUI(); Storage.set('volume', volume);
  }

  // Shared by the keyboard shortcuts and the mobile volume slider so all three
  // entry points clear mute and repaint the icon the same way.
  function setVolume(v) {
    if (ResumeManager.fadeTimer) { clearInterval(ResumeManager.fadeTimer); ResumeManager.fadeTimer = null; }
    volume = Math.max(0, Math.min(1, v));
    audioPlayer.volume = volume;
    if (YouTubeDirectPlayer.isActive) {
      YouTubeDirectPlayer.setVolume(volume);
    }
    // Nudging the volume while muted used to appear to do nothing at all:
    // updateVolumeUI() reports 0 whenever muted is set.
    if (volume > 0 && audioPlayer.muted) { audioPlayer.muted = false; setMuteIcon(false); }
    if (typeof EqualizerManager !== 'undefined' && EqualizerManager.updateVolume) {
      EqualizerManager.updateVolume();
    }
    updateVolumeUI();
    Storage.set('volume', volume);
  }

  // Seeking
  function updateSeekUI(fraction) {
    seekFraction = Math.max(0, Math.min(1, fraction));
    const pct = seekFraction * 100;
    npProgressFill.style.width = pct + '%';
    npProgressThumb.style.left = pct + '%';
    const d = getEffectiveDuration();
    if (d > 0) {
      npCurrentTime.textContent = fmtTime(seekFraction * d);
    }
  }

  function getFractionFromEvent(e) {
    const r = npProgressBar.getBoundingClientRect();
    if (!r.width) return 0;
    const clientX = e.touches && e.touches.length > 0
      ? e.touches[0].clientX
      : (e.changedTouches && e.changedTouches.length > 0 ? e.changedTouches[0].clientX : e.clientX);
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width));
  }

  function startSeek(e) {
    if (!audioPlayer.src && (!currentSong || !currentSong.id)) return;
    if (e.cancelable) e.preventDefault();
    isSeeking = true;
    npProgressBar?.classList.add('seeking');
    document.body.classList.add('is-scrubbing-progress');

    const frac = getFractionFromEvent(e);
    updateSeekUI(frac);

    const onMove = (ev) => {
      if (ev.cancelable) ev.preventDefault();
      const f = getFractionFromEvent(ev);
      updateSeekUI(f);
    };

    const onEnd = (ev) => {
      if (ev.cancelable) ev.preventDefault();
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onEnd);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onEnd);
      document.removeEventListener('touchcancel', onEnd);

      const finalFrac = getFractionFromEvent(ev);
      updateSeekUI(finalFrac);

      const d = getEffectiveDuration();
      if (d > 0 && Number.isFinite(finalFrac)) {
        const targetTime = Math.max(0, Math.min(d - 0.2, finalFrac * d));
        pendingSeekTarget = targetTime;
        pendingSeekExpiry = Date.now() + 2500;
        npCurrentTime.textContent = fmtTime(targetTime);
        try {
          if (YouTubeDirectPlayer.isActive) {
            YouTubeDirectPlayer.seek(targetTime);
          } else {
            audioPlayer.currentTime = targetTime;
          }
        } catch (err) {
          console.warn('Seek error:', err);
        }
      }

      isSeeking = false;
      npProgressBar?.classList.remove('seeking');
      document.body.classList.remove('is-scrubbing-progress');
    };

    document.addEventListener('mousemove', onMove, { passive: false });
    document.addEventListener('mouseup', onEnd);
    document.addEventListener('touchmove', onMove, { passive: false });
    document.addEventListener('touchend', onEnd);
    document.addEventListener('touchcancel', onEnd);
  }

  function updateQualityLabel() { $('#qualityLabel').textContent = audioQuality === 'high' ? 'HQ' : 'LQ'; }

  /* ================================================================
     LIKES / DISLIKES
     ================================================================ */
  function isLiked(id) { return likedSongs.some(s => s.id === id); }
  function isDisliked(id) { return dislikedSongs.some(s => s.id === id); }

  function toggleLike(song) {
    if (!song || !song.id) return;
    if (isLiked(song.id)) {
      likedSongs = likedSongs.filter(s => s.id !== song.id);
      toast('Removed from Likes');
    } else {
      likedSongs.unshift(song);
      // Liking something previously disliked has to clear the dislike, otherwise
      // it stays suppressed from recommendations while showing a filled heart.
      if (isDisliked(song.id)) {
        dislikedSongs = dislikedSongs.filter(s => s.id !== song.id);
        Storage.set('dislikes', dislikedSongs);
      }
      toast('❤️ Added to Likes');
    }
    Storage.set('likes', likedSongs);
    updateLikeBtn();
    reflectLikeStateInDom(song.id);
  }

  // Dislike is a signal, not a delete: the track keeps playing but stops being
  // suggested. Skipping immediately would make the button feel like a Next button.
  function toggleDislike(song) {
    if (!song || !song.id) return;
    if (isDisliked(song.id)) {
      dislikedSongs = dislikedSongs.filter(s => s.id !== song.id);
      toast('Removed from Dislikes');
    } else {
      dislikedSongs.unshift(song);
      if (dislikedSongs.length > 300) dislikedSongs = dislikedSongs.slice(0, 300);
      if (isLiked(song.id)) {
        likedSongs = likedSongs.filter(s => s.id !== song.id);
        Storage.set('likes', likedSongs);
      }
      toast('👎 Won’t suggest this again');
    }
    Storage.set('dislikes', dislikedSongs);
    updateLikeBtn();
    reflectLikeStateInDom(song.id);
  }

  // The same card markup is rendered into #recommendedGrid, #recentlyPlayedGrid,
  // #tasteGrid, #likedResultsGrid, #moodResultsGrid and #activePlaylistGrid, but
  // only #resultsGrid was ever re-rendered after a like. Everywhere else the
  // heart never changed, so users clicked again and silently re-toggled.
  // Updating the buttons in place also avoids re-rendering (and scroll-jumping)
  // every visible grid.
  function reflectLikeStateInDom(songId) {
    const liked = isLiked(songId);
    const disliked = isDisliked(songId);
    document.querySelectorAll(`.result-card[data-id="${escId(songId)}"] [data-action="like"]`).forEach(btn => {
      btn.classList.toggle('liked', liked);
      const svg = btn.querySelector('svg');
      if (svg) svg.setAttribute('fill', liked ? 'currentColor' : 'none');
    });
    document.querySelectorAll(`.result-card[data-id="${escId(songId)}"] [data-action="dislike"]`).forEach(btn => {
      btn.classList.toggle('disliked', disliked);
      const svg = btn.querySelector('svg');
      if (svg) svg.setAttribute('fill', disliked ? 'currentColor' : 'none');
    });
    // Counters that quietly went stale alongside the hearts.
    const lc = $('#likedCount');
    if (lc) lc.textContent = `${likedSongs.length} song${likedSongs.length === 1 ? '' : 's'}`;
    const sl = $('#statLiked');
    if (sl) sl.textContent = likedSongs.length;

    // Liked Songs is a view *of* the like list, so a removal has to drop the card.
    const likedSection = $('#likedSongsListSection');
    if (likedSection && likedSection.style.display !== 'none') {
      const grid = $('#likedResultsGrid');
      if (grid) renderRecommendationCards(grid, likedSongs, { emptyMessage: 'No liked songs yet. Tap the heart on any track.' });
    }
    if (searchResults.length) renderResults(searchResults);
  }

  function updateLikeBtn() {
    const btn = $('#npLikeBtn');
    if (btn && currentSong) btn.classList.toggle('liked', isLiked(currentSong.id));
    const dbtn = $('#npDislikeBtn');
    if (dbtn && currentSong) dbtn.classList.toggle('disliked', isDisliked(currentSong.id));
    SpotifyMobileController.updateLike();
    if (isMobileSheetOpen()) reflectMobileSheetState();
  }

  function showLikedSongs() {
    const section = $('#likedSongsListSection');
    const grid = $('#likedResultsGrid');
    if (!section || !grid) return;
    if (section.style.display === 'none') {
      section.style.display = '';
      renderRecommendationCards(grid, likedSongs);
    } else {
      section.style.display = 'none';
    }
  }

  function playLikedSongs() {
    if (!likedSongs.length) { toast('No liked songs'); return; }
    queue = [...likedSongs]; currentIndex = -1;
    updateQueueUI(); playSong(queue[0]);
  }

  /* ================================================================
     PLAYLISTS
     ================================================================ */
  let currentPlaylistId = null;

  function openCreatePlaylist() {
    $('#playlistModalTitle').textContent = 'Create Playlist';
    if ($('#modalAiPromptInput')) $('#modalAiPromptInput').value = '';
    if ($('#playlistNameInput')) $('#playlistNameInput').value = '';
    $('#modalTabAiBtn')?.classList.add('active');
    $('#modalTabManualBtn')?.classList.remove('active');
    if ($('#modalAiTab')) $('#modalAiTab').style.display = '';
    if ($('#modalManualTab')) $('#modalManualTab').style.display = 'none';
    $('#playlistModal').style.display = '';
    $('#modalAiPromptInput')?.focus();
  }

  function savePlaylist() {
    const name = $('#playlistNameInput').value.trim();
    if (!name) return;
    const pl = { id: 'pl_' + Date.now(), name, songs: [] };
    playlists.push(pl);
    Storage.set('playlists', playlists);
    $('#playlistModal').style.display = 'none';
    renderLibrary();
    toast('Playlist created: ' + name);
  }

  function openAddToPlaylist(song) {
    addToPlaylistSong = song;
    const list = $('#playlistSelectList');
    if (!playlists.length) {
      list.innerHTML = '<p class="empty-msg">No playlists. Create one first!</p>';
    } else {
      list.innerHTML = playlists.map(pl => `<div class="playlist-select-item" data-plid="${escId(pl.id)}"><span class="psi-icon">📂</span><span class="psi-name">${esc(pl.name)} (${pl.songs.length})</span></div>`).join('');
      list.querySelectorAll('.playlist-select-item').forEach(item => {
        item.addEventListener('click', () => {
          const pl = playlists.find(p => p.id === item.dataset.plid);
          if (pl) {
            if (pl.songs.some(s => s.id === addToPlaylistSong.id)) { toast('Already in playlist'); }
            else {
              pl.songs.push(addToPlaylistSong);
              Storage.set('playlists', playlists);
              toast('Added to ' + pl.name);
              // Nothing here refreshed the UI, so the "N songs" count on the
              // playlist card and the open playlist grid both kept showing the
              // old contents. syncPlaylistCardCount exists for exactly this and
              // updates .pc-count in place (renderLibrary would force-hide the
              // active playlist section).
              syncPlaylistCardCount(pl);
              if (currentPlaylistId === pl.id) renderActivePlaylist();
            }
          }
          $('#addToPlaylistModal').style.display = 'none';
        });
      });
    }
    $('#addToPlaylistModal').style.display = '';
  }

  function showPlaylistDetail(plId) {
    const pl = playlists.find(p => p.id === plId);
    if (!pl) return;
    currentPlaylistId = plId;

    // Otherwise the Liked Songs list stays open above and it is unclear which
    // list the buttons below act on.
    const likedSec = $('#likedSongsListSection');
    if (likedSec) likedSec.style.display = 'none';

    const sec = $('#activePlaylistSection');
    if (!sec) return;
    sec.style.display = '';
    renderActivePlaylist();
    // The section sits below the playlist grid, so on a short window a click
    // could otherwise appear to do nothing at all.
    try { sec.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { sec.scrollIntoView(); }
  }

  /**
   * Redraws the open playlist in place. Split out from showPlaylistDetail
   * because removing a song has to refresh the grid without re-running the
   * scroll — being yanked back to the top after every removal would be awful.
   *
   * Re-rendering after each change is also what keeps removal accurate: the
   * cards carry their array index, so stale indices would delete the wrong row.
   */
  function renderActivePlaylist() {
    const pl = playlists.find(p => p.id === currentPlaylistId);
    if (!pl) return null;

    const title = $('#activePlaylistTitle');
    if (title) title.textContent = '📂 ' + pl.name;

    const count = $('#activePlaylistCount');
    if (count) count.textContent = pl.songs.length === 1 ? '1 song' : `${pl.songs.length} songs`;

    const grid = $('#activePlaylistGrid');
    if (grid) {
      renderRecommendationCards(grid, pl.songs, {
        removable: true,
        emptyMessage: 'Nothing in this playlist yet. Add songs from Home or Search using the + button on any card.',
      });
    }

    syncPlaylistCardCount(pl);
    return pl;
  }

  /**
   * Keeps the "N songs" label on the library grid card in step with the open
   * playlist. renderLibrary() would do this too, but it also force-hides the
   * detail section — calling it here would slam the playlist shut on every
   * removal.
   */
  function syncPlaylistCardCount(pl) {
    const grid = $('#playlistGrid');
    if (!grid || !pl) return;
    const card = grid.querySelector(`.playlist-card[data-plid="${escId(pl.id)}"] .pc-count`);
    if (card) card.textContent = pl.songs.length + ' songs';
  }

  /**
   * Removing a song re-renders the grid, which slides the *next* song's card
   * up under the cursor. A double click — or an impatient second click — would
   * then delete a second, different song that the user never aimed at. Ignoring
   * a repeat within this window costs nothing (a deliberate second removal
   * still works a moment later) and prevents that.
   */
  const PLAYLIST_REMOVE_GUARD_MS = 350;
  let lastPlaylistRemoveAt = 0;

  /**
   * Removes one song from the currently open playlist.
   *
   * Takes the rendered index *and* the expected song so the two can be
   * cross-checked. Index alone is wrong if the array shifted under us; id alone
   * is wrong if the same track appears twice (older data can contain duplicates
   * even though both add paths now dedupe). Index-with-verification is the only
   * option that is right in both cases.
   */
  function removeSongFromPlaylist(idx, expected) {
    const pl = playlists.find(p => p.id === currentPlaylistId);
    if (!pl) { toast('No playlist is open'); return; }
    if (!expected || !expected.id) { toast('Could not identify that track'); return; }

    const now = Date.now();
    if (now - lastPlaylistRemoveAt < PLAYLIST_REMOVE_GUARD_MS) return;

    let at = (pl.songs[idx] && pl.songs[idx].id === expected.id)
      ? idx
      : pl.songs.findIndex(s => s && s.id === expected.id);

    if (at < 0) {
      // Already gone — most likely a double click on the same button. Resync
      // rather than removing something else by mistake.
      renderActivePlaylist();
      toast('That track is no longer in this playlist');
      return;
    }

    lastPlaylistRemoveAt = now;
    const [removed] = pl.songs.splice(at, 1);
    Storage.set('playlists', playlists);
    renderActivePlaylist();

    // Undo instead of a confirm dialog: removal is one click on a small button
    // next to four others, so it needs to be reversible, but a prompt on every
    // single removal would make clearing out a playlist miserable.
    const label = (removed && removed.title) ? removed.title : 'Track';
    undoToast(`Removed ${label.length > 42 ? label.slice(0, 42) + '…' : label}`, () => {
      const target = playlists.find(p => p.id === pl.id);
      if (!target) { toast('That playlist no longer exists'); return; }
      if (target.songs.some(s => s && s.id === removed.id)) { toast('Already back in the playlist'); return; }
      // Restore to where it was, not to the end, so undo really is an undo.
      target.songs.splice(Math.min(at, target.songs.length), 0, removed);
      // Undoing means the user is still working in this list; don't make them
      // wait out the double-click guard before they can remove something else.
      lastPlaylistRemoveAt = 0;
      Storage.set('playlists', playlists);
      if (currentPlaylistId === target.id) renderActivePlaylist();
      else { syncPlaylistCardCount(target); renderLibrary(); }
      toast('Restored');
    });
  }

  function playCurrentPlaylist() {
    const pl = playlists.find(p => p.id === currentPlaylistId);
    if (!pl || !pl.songs.length) { toast('Playlist is empty'); return; }
    queue = [...pl.songs]; currentIndex = -1;
    updateQueueUI(); playSong(queue[0]);
  }

  async function deleteCurrentPlaylist() {
    const pl = playlists.find(p => p.id === currentPlaylistId);
    if (!pl) { toast('No playlist selected'); return; }
    // Deleting is irreversible and the button sits next to Play/Download, so it
    // asks first rather than silently discarding a playlist on a stray click.
    if (!(await showConfirmDialog({ title: 'Delete Playlist', message: `Delete the playlist "${pl.name}"? This cannot be undone.`, confirmText: 'Delete', danger: true }))) return;
    playlists = playlists.filter(p => p.id !== currentPlaylistId);
    Storage.set('playlists', playlists);
    currentPlaylistId = null;
    const sec = $('#activePlaylistSection');
    if (sec) sec.style.display = 'none';
    renderLibrary();
    toast('Playlist deleted');
  }

  function renderLibrary() {
    const likedCountEl = $('#likedCount');
    if (likedCountEl) likedCountEl.textContent = likedSongs.length + ' songs';
    if (typeof DownloadedSongsManager !== 'undefined') DownloadedSongsManager.updateCount();
    const likedSec = $('#likedSongsListSection');
    if (likedSec) likedSec.style.display = 'none';
    const activePlSec = $('#activePlaylistSection');
    if (activePlSec) activePlSec.style.display = 'none';

    const grid = $('#playlistGrid');
    if (grid) {
      if (!playlists.length) {
        grid.innerHTML = '<p class="empty-msg" id="noPlaylists">No playlists yet. Create one!</p>';
      } else {
        grid.innerHTML = playlists.map(pl => `<div class="playlist-card" data-plid="${escId(pl.id)}"><div class="pc-icon">📂</div><div class="pc-name">${esc(pl.name)}</div><div class="pc-count">${pl.songs.length} songs</div></div>`).join('');
        grid.querySelectorAll('.playlist-card').forEach(c => {
          c.addEventListener('click', () => showPlaylistDetail(c.dataset.plid));
        });
      }
    }

    renderLocalSongs();
    applyLibraryFilter();
  }

  // Imported local tracks were pushed into the queue and nowhere else, so after
  // a reload they sat in storage with no way to reach them.
  function renderLocalSongs() {
    const section = $('#localSongsSection');
    const grid = $('#localSongsGrid');
    if (!section || !grid) return;

    const songs = (typeof LocalFileManager !== 'undefined' && Array.isArray(LocalFileManager.localSongs))
      ? LocalFileManager.localSongs : [];

    if (!songs.length) { section.style.display = 'none'; grid.innerHTML = ''; return; }
    section.style.display = '';
    const count = $('#localSongsCount');
    if (count) count.textContent = `${songs.length} song${songs.length === 1 ? '' : 's'}`;
    renderRecommendationCards(grid, songs, { emptyMessage: 'No local files imported yet.' });
  }

  /* ================================================================
     LIBRARY FILTER
     Searches playlist names plus every song the user owns — liked,
     local, and the contents of each playlist — because with a real
     library the only way to find a track was to scroll.
     ================================================================ */
  let libraryFilterQuery = '';
  let libraryFilterTimer = null;

  function normalizeForFilter(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function collectLibrarySongs() {
    // Dedupe by id: the same track is routinely liked *and* in two playlists,
    // and showing it three times makes the results look broken.
    const seen = new Set();
    const out = [];
    const push = (s) => {
      if (!s || !s.id || seen.has(s.id)) return;
      seen.add(s.id);
      out.push(s);
    };
    likedSongs.forEach(push);
    if (typeof LocalFileManager !== 'undefined' && Array.isArray(LocalFileManager.localSongs)) {
      LocalFileManager.localSongs.forEach(push);
    }
    playlists.forEach(pl => (pl.songs || []).forEach(push));
    return out;
  }

  function applyLibraryFilter() {
    const q = normalizeForFilter(libraryFilterQuery);
    const status = $('#libraryFilterStatus');
    const section = $('#libraryFilterSection');
    const grid = $('#libraryFilterGrid');
    const clearBtn = $('#libraryFilterClear');

    if (clearBtn) clearBtn.style.display = q ? '' : 'none';

    // Reset: unhide every playlist card and drop the results section.
    if (!q) {
      document.querySelectorAll('#playlistGrid .playlist-card').forEach(c => { c.style.display = ''; });
      const stale = $('#playlistFilterEmpty');
      if (stale) stale.remove();
      if (section) section.style.display = 'none';
      if (grid) grid.innerHTML = '';
      if (status) status.style.display = 'none';
      renderLocalSongs();
      return;
    }

    const cards = Array.from(document.querySelectorAll('#playlistGrid .playlist-card'));
    let plMatches = 0;
    cards.forEach(c => {
      const pl = playlists.find(p => String(p.id) === c.dataset.plid);
      const hit = pl ? normalizeForFilter(pl.name).includes(q) : false;
      c.style.display = hit ? '' : 'none';
      if (hit) plMatches++;
    });

    const plGrid = $('#playlistGrid');
    let plEmpty = $('#playlistFilterEmpty');
    if (plGrid && cards.length && !plMatches) {
      if (!plEmpty) {
        plEmpty = document.createElement('p');
        plEmpty.className = 'empty-msg';
        plEmpty.id = 'playlistFilterEmpty';
        plEmpty.style.gridColumn = '1/-1';
        plGrid.appendChild(plEmpty);
      }
      // textContent: the query is user input and must not reach innerHTML.
      plEmpty.textContent = 'No playlist names match that.';
    } else if (plEmpty) {
      plEmpty.remove();
    }

    const songMatches = collectLibrarySongs().filter(s =>
      normalizeForFilter(s.title).includes(q) || normalizeForFilter(s.channel || s.artist).includes(q)
    );

    if (section && grid) {
      section.style.display = '';
      const count = $('#libraryFilterCount');
      if (count) count.textContent = `${songMatches.length} song${songMatches.length === 1 ? '' : 's'}`;
      renderRecommendationCards(grid, songMatches, { emptyMessage: 'No songs in your library match that.' });
    }

    // Local Files is redundant while filtering — matches already show above.
    const localSec = $('#localSongsSection');
    if (localSec) localSec.style.display = 'none';

    if (status) {
      status.style.display = '';
      status.textContent = `${songMatches.length} song${songMatches.length === 1 ? '' : 's'} and ${plMatches} playlist${plMatches === 1 ? '' : 's'} match "${libraryFilterQuery.trim()}"`;
    }
  }

  function bindLibraryFilter() {
    const input = $('#libraryFilterInput');
    if (input) {
      input.addEventListener('input', (e) => {
        libraryFilterQuery = e.target.value;
        // Debounced: re-rendering the results grid on every keystroke of a
        // 100-track library is visibly janky.
        clearTimeout(libraryFilterTimer);
        libraryFilterTimer = setTimeout(applyLibraryFilter, 140);
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); clearLibraryFilter(); }
      });
    }
    $('#libraryFilterClear')?.addEventListener('click', clearLibraryFilter);
    $('#playLocalBtn')?.addEventListener('click', () => {
      const songs = (typeof LocalFileManager !== 'undefined' && Array.isArray(LocalFileManager.localSongs))
        ? LocalFileManager.localSongs : [];
      if (!songs.length) return toast('No local files imported yet');
      queue = songs.slice();
      currentIndex = -1;
      if (isShuffle) resetShuffleBag(songs[0] && songs[0].id);
      updateQueueUI();
      playSong(songs[0]);
    });
  }

  function clearLibraryFilter() {
    libraryFilterQuery = '';
    clearTimeout(libraryFilterTimer);
    const input = $('#libraryFilterInput');
    if (input) input.value = '';
    applyLibraryFilter();
  }

  /* ================================================================
     BATCH TEXT SONG IMPORTER
     ================================================================ */
  let batchParsedTokens = [];
  let batchTargetPlaylistId = null;
  let isBatchImporting = false;

  function parseBatchText(rawText) {
    if (!rawText || !rawText.trim()) return [];
    const text = rawText.trim();

    // 1. If text contains line breaks, semicolons, or commas, split by delimiter
    if (/[\n;,]/.test(text)) {
      return text
        .split(/[\n;,]+/)
        .map(s => s.trim())
        .filter(s => s.length > 1);
    }

    // 2. Continuous space-separated text (e.g. "siyara keshariya akhari ishk blinglight starboy")
    const knownMultiWords = [
      'akhari ishk', 'aakhri ishq', 'aakhari ishq', 'apna bana le', 'tum hi ho', 'o bedardeya', 'o saathi',
      'blinding lights', 'save your tears', 'die for you', 'shape of you', 'tera ban jaunga',
      'channa mereya', 'lutt putt gaya', 'tere vaaste', 'raataan lambiyan', 'dil diyan gallan',
      'swag se swagat', 'bekhayali', 'pal pal dil ke paas', 'hawayein', 'kaise hua', 've kamleya',
      'ram siya ram', 'deva deva', 'kesariya tera', 'maan meri jaan', 'tu hai kahan', 'kahani suno'
    ];

    let normalized = text;
    const detected = [];

    for (const phrase of knownMultiWords) {
      const regex = new RegExp(`\\b${phrase}\\b`, 'gi');
      if (regex.test(normalized)) {
        detected.push(phrase);
        normalized = normalized.replace(regex, ' ___TOKEN___ ');
      }
    }

    const remainderWords = normalized.split(/\s+/).filter(w => w && w !== '___TOKEN___' && w.length > 1);
    const combined = [...detected, ...remainderWords];
    return combined.length > 0 ? combined : text.split(/\s+/).filter(w => w.length > 1);
  }

  function updateBatchChipsUI() {
    const container = $('#batchChipsContainer');
    const section = $('#batchChipsSection');
    const badge = $('#batchCountBadge');
    const countSub = $('#batchChipsCount');

    if (batchParsedTokens.length === 0) {
      section.style.display = 'none';
      badge.textContent = '0 songs detected';
      return;
    }

    section.style.display = '';
    badge.textContent = `${batchParsedTokens.length} song${batchParsedTokens.length > 1 ? 's' : ''} detected`;
    if (countSub) countSub.textContent = `${batchParsedTokens.length} items`;

    container.innerHTML = batchParsedTokens.map((t, idx) => `
      <div class="batch-chip" data-idx="${idx}">
        <span class="batch-chip-num">${idx + 1}</span>
        <span class="batch-chip-text">${esc(t)}</span>
        <button class="batch-chip-remove" type="button" data-idx="${idx}" title="Remove song">✕</button>
      </div>
    `).join('');

    container.querySelectorAll('.batch-chip-remove').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const i = parseInt(btn.dataset.idx);
        batchParsedTokens.splice(i, 1);
        updateBatchChipsUI();
      });
    });
  }

  function onBatchTextChange() {
    const raw = $('#batchTextarea').value;
    batchParsedTokens = parseBatchText(raw);
    updateBatchChipsUI();
  }

  function openBatchImport(targetPlaylistId = null) {
    batchTargetPlaylistId = targetPlaylistId;
    isBatchImporting = false;

    // Reset fields
    $('#batchTextarea').value = '';
    batchParsedTokens = [];
    updateBatchChipsUI();
    $('#batchProgressBox').style.display = 'none';
    $('#batchProgressFill').style.width = '0%';
    $('#batchResultsPreview').style.display = 'none';
    $('#batchResultsPreview').innerHTML = '';
    $('#batchStartBtn').disabled = false;
    $('#batchStartBtn').textContent = '✨ Import Songs to Playlist';

    // Populate existing playlist dropdown
    const select = $('#batchExistingPlaylistSelect');
    if (playlists.length > 0) {
      select.innerHTML = playlists.map(p => `<option value="${escId(p.id)}">${esc(p.name)} (${p.songs.length} songs)</option>`).join('');
    } else {
      select.innerHTML = '<option value="">No playlists available</option>';
    }

    if (targetPlaylistId) {
      $('#destRadioExisting').checked = true;
      $('#batchNewPlaylistWrap').style.display = 'none';
      $('#batchExistingPlaylistWrap').style.display = '';
      select.value = targetPlaylistId;
    } else {
      $('#destRadioNew').checked = true;
      $('#batchNewPlaylistWrap').style.display = '';
      $('#batchExistingPlaylistWrap').style.display = 'none';
      $('#batchNewPlaylistName').value = 'Imported Mix ' + new Date().toLocaleDateString();
    }

    $('#batchImportModal').style.display = '';
    $('#batchTextarea').focus();
  }

  async function closeBatchImport() {
    if (isBatchImporting) {
      if (!(await showConfirmDialog({ title: 'Cancel Import', message: 'Import is in progress. Are you sure you want to cancel?', confirmText: 'Stop Import', danger: true }))) return;
    }
    $('#batchImportModal').style.display = 'none';
  }

  async function executeBatchImport() {
    if (isBatchImporting) return;
    const queries = batchParsedTokens.length > 0 ? batchParsedTokens : parseBatchText($('#batchTextarea').value);
    if (!queries.length) {
      toast('Please enter at least one song name');
      $('#batchTextarea').focus();
      return;
    }

    const isNew = $('#destRadioNew').checked;
    let targetPl = null;

    if (isNew) {
      const plName = ($('#batchNewPlaylistName').value || '').trim() || 'New Batch Playlist';
      // Deliberately not pushed into `playlists` yet — the old code registered
      // it before awaiting the search, so a failed import left an empty ghost
      // playlist in the library.
      targetPl = { id: 'pl_' + Date.now(), name: plName, songs: [] };
    } else {
      const plId = $('#batchExistingPlaylistSelect').value;
      targetPl = playlists.find(p => p.id === plId);
      if (!targetPl) {
        toast('Please select an existing playlist');
        return;
      }
    }

    const preferOfficial = $('#batchPreferOfficial').checked;

    // UI state: progress
    isBatchImporting = true;
    const startBtn = $('#batchStartBtn');
    startBtn.disabled = true;
    startBtn.textContent = '⏳ Processing...';
    const progBox = $('#batchProgressBox');
    const progFill = $('#batchProgressFill');
    const progStatus = $('#batchProgressStatus');
    const progPercent = $('#batchProgressPercent');
    const previewBox = $('#batchResultsPreview');

    progBox.style.display = '';
    previewBox.style.display = '';
    previewBox.innerHTML = '';
    progFill.style.width = '15%';
    progPercent.textContent = '15%';
    progStatus.textContent = `Connecting & resolving ${queries.length} songs (prioritizing official tracks)...`;

    try {
      progFill.style.width = '40%';
      progPercent.textContent = '40%';

      const res = await fetch('/api/batch-search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ queries, preferOfficial })
      });

      if (!res.ok) throw new Error(`Batch search failed (${res.status})`);
      const data = await res.json();

      progFill.style.width = '85%';
      progPercent.textContent = '85%';
      progStatus.textContent = `Found ${data.found} songs. Finalizing playlist...`;

      let addedCount = 0;
      let htmlResults = '';

      if (data.results && data.results.length > 0) {
        data.results.forEach(({ query, song }) => {
          if (song && song.id) {
            // Avoid duplicate in playlist
            if (!targetPl.songs.some(s => s.id === song.id)) {
              targetPl.songs.push(song);
              addedCount++;
            }
            htmlResults += `
              <div class="batch-res-item">
                <img class="batch-res-thumb" src="${thumb(song)}" alt="" />
                <div class="batch-res-info">
                  <div class="batch-res-title">${esc(song.title)}</div>
                  <div class="batch-res-channel">${esc(song.channel)} • Match for "${esc(query)}"</div>
                </div>
                <span class="batch-res-badge">✓ Added</span>
              </div>
            `;
          }
        });
      }

      // Only now does a brand-new playlist join the library, so a failed
      // search never leaves an empty one behind.
      if (isNew && !playlists.some(p => p.id === targetPl.id)) playlists.push(targetPl);

      Storage.set('playlists', playlists);
      progFill.style.width = '100%';
      progPercent.textContent = '100%';
      progStatus.textContent = `Done! Added ${addedCount} songs to "${targetPl.name}".`;
      previewBox.innerHTML = htmlResults || '<p class="empty-msg">No matching songs could be found.</p>';

      toast(`✨ Added ${addedCount} songs to "${targetPl.name}"`);

      // If viewing library or the updated playlist detail, refresh
      if (pages.library.style.display !== 'none') {
        if (currentPlaylistId === targetPl.id) renderActivePlaylist();
        else renderLibrary();
      }

      startBtn.disabled = false;
      startBtn.textContent = '✓ Completed (Import More)';
    } catch (err) {
      console.error(err);
      toast('⚠️ Error during batch import');
      progStatus.textContent = 'Failed to import songs. Please try again.';
      startBtn.disabled = false;
      startBtn.textContent = 'Try Again';
    } finally {
      isBatchImporting = false;
    }
  }

  /* ================================================================
     HOME RECOMMENDATIONS & SMART RADIO ENGINE
     ================================================================ */
  let recommendedSongs = [];
  let isFetchingRecs = false;

  // Suggestion feeds only. Never used to filter the queue, a playlist or the
  // library: disliking a track must not make music the user explicitly chose
  // disappear from where they put it.
  function dropDisliked(list) {
    if (!Array.isArray(list)) return [];
    if (!dislikedSongs.length) return list.filter(s => s && s.id);
    const blocked = new Set(dislikedSongs.map(s => s.id));
    return list.filter(s => s && s.id && !blocked.has(s.id));
  }

  async function loadRecommendations(forceRefresh = false) {
    const grid = $('#recommendedGrid');
    if (!grid) return;

    if (recommendedSongs.length > 0 && !forceRefresh) {
      renderRecommendationCards(grid, recommendedSongs);
      return;
    }

    if (isFetchingRecs) return;
    isFetchingRecs = true;

    // Show skeletons
    grid.innerHTML = Array.from({ length: 8 }, () => `
      <div class="skeleton-card"><div class="skeleton-thumb"></div><div class="skeleton-info"><div class="skeleton-line"></div><div class="skeleton-line"></div></div></div>
    `).join('');

    // Extract seed artists and tracks from user's history and likes
    const artistCounts = {};
    [...history.map(h => h.song), ...likedSongs].forEach(s => {
      if (s && s.channel) {
        const cleanCh = s.channel.replace(/ - Topic|VEVO|Official/gi, '').trim();
        artistCounts[cleanCh] = (artistCounts[cleanCh] || 0) + 1;
      }
    });

    const topArtists = Object.keys(artistCounts)
      .sort((a, b) => artistCounts[b] - artistCounts[a])
      .slice(0, 3);

    const recentTracks = history.slice(0, 2).map(h => h.song?.title).filter(Boolean);

    const url = `/api/recommendations?seedArtists=${encodeURIComponent(topArtists.join(','))}&seedQueries=${encodeURIComponent(recentTracks.join(','))}${forceRefresh ? '&t=' + Date.now() : ''}`;

    try {
      let data = [];
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15000);
        const res = await fetch(url, { signal: controller.signal });
        clearTimeout(timeoutId);
        if (res.ok) data = await res.json();
      } catch (e) {}

      if (!data || data.length === 0) {
        data = await CloudMusicEngine.getTrending();
      }

      // A dislike has to mean something or the button is decoration. Filtering at
      // the ingest point covers the recommended grid, the taste section, auto-queue
      // and the personalized radio in one place, since they all read this array.
      recommendedSongs = dropDisliked(data);
      Storage.set('cached_recommendations', recommendedSongs.slice(0, 24));
      renderRecommendationCards(grid, recommendedSongs);

      if (topArtists[0]) renderTasteSection(topArtists[0]);
    } catch (err) {
      console.error(err);
      grid.innerHTML = '<p class="empty-msg" style="grid-column:1/-1;text-align:center;">Could not load recommendations.</p>';
    } finally {
      isFetchingRecs = false;
    }
  }

  /**
   * Shared card grid renderer.
   *
   * opts.removable    render a "remove from playlist" button on every card.
   *                   Only the playlist detail grid passes this — the button
   *                   would be meaningless on Home or search results.
   * opts.emptyMessage override the empty-state copy ("No songs available right
   *                   now" is wrong for a playlist the user just emptied).
   */
  function renderRecommendationCards(container, songs, opts) {
    const o = opts || {};
    if (!songs || !songs.length) {
      container.innerHTML = `<p class="empty-msg" style="grid-column:1/-1;text-align:center;">${esc(o.emptyMessage || 'No songs available right now.')}</p>`;
      return;
    }

    // 2-column mobile cards fit cleanly with thumbnail, 2-line title, and
    // one bottom row: channel name (ellipsis) on the left + Like and ⋮ on the right.
    // All secondary actions (Dislike, Download, Play next, Add to playlist,
    // Queue, Song Radio, Remove from playlist) open in #trackActionSheetOverlay.
    container.innerHTML = songs.map((item, i) => {
      const ytLinkBadge = item.isDirectLink ? `
        <div class="card-ytlink-badge">YouTube Link Match</div>` : '';
      const lyricsBadge = item.isLyricsMatch ? `
        <div class="card-lyrics-badge">${item.confidence || 100}% Lyrics Match</div>` : '';
      const lyricsSnippet = item.matchedSnippet ? `
        <div class="card-matched-snippet" title="${esc(item.matchedSnippet)}">“${esc(item.matchedSnippet)}”</div>` : '';

      const hqBadge = item.quality ? `
        <span class="card-hq-badge">${esc(item.quality)}</span>` : '';
      const liked = isLiked(item.id);
      return `
      <div class="result-card ${isCurrent(item.id) ? 'playing' : ''}" data-id="${escId(item.id)}" data-idx="${i}">
        <div class="card-thumbnail">
          <img src="${thumb(item).replace(/\/(hq720|maxresdefault|sddefault)\.jpg(\?.*)?$/i, '/mqdefault.jpg')}" alt="" loading="lazy" decoding="async" width="320" height="180" />
          ${hqBadge}
          <span class="card-duration">${fmtDur(item.duration)}</span>
          <div class="card-play-overlay" data-action="play"><div class="overlay-play-btn"><svg viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg></div></div>
        </div>
        <div class="card-info">
          ${ytLinkBadge}
          ${lyricsBadge}
          <div class="card-title" title="${esc(item.title)}">${esc(item.title)}</div>
          ${lyricsSnippet}
          <div class="card-meta">
            <span class="card-channel">${esc(item.channel)}</span>
            <div class="card-actions">
              <button type="button" class="card-action-btn ${liked ? 'liked' : ''}" data-action="like" title="${liked ? 'Unlike' : 'Like'}" aria-label="${liked ? 'Unlike' : 'Like'} ${esc(item.title)}" aria-pressed="${liked ? 'true' : 'false'}">
                <svg viewBox="0 0 24 24" fill="${liked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
              </button>
              <button type="button" class="card-action-btn card-more-btn" data-action="more" title="More options" aria-label="More options for ${esc(item.title)}">
                <svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
              </button>
            </div>
          </div>
        </div>
      </div>`;
    }).join('');

    if (container.querySelectorAll) {
      container.querySelectorAll('.result-card').forEach(card => {
        card.addEventListener('click', (e) => {
          const i = parseInt(card.dataset.idx, 10);
          const item = songs[i];
          if (!item) return;

          const action = e.target.closest('[data-action]');
          if (action) {
            e.stopPropagation();
            const act = action.dataset.action;
            if (act === 'like') toggleLike(item);
            else if (act === 'more') openTrackMenu(e, item, { removable: !!o.removable, index: i });
            else if (act === 'dislike') toggleDislike(item);
            else if (act === 'queue') addToQueue(item);
            else if (act === 'playnext') playNextInQueue(item);
            else if (act === 'addpl') openAddToPlaylist(item);
            else if (act === 'download') downloadSong(item);
            else if (act === 'removepl') removeSongFromPlaylist(i, item);
            else if (act === 'radio') SongRadioManager.startFromSong(item);
            else {
              if (o.saveQueryOnPlay && lastQuery) commitSearchHistory(lastQuery);
              playSong(item);
            }
          } else {
            if (o.saveQueryOnPlay && lastQuery) commitSearchHistory(lastQuery);
            playSong(item);
          }
        });
      });
    }
  }

  function renderTasteSection(topArtist) {
    const tasteSec = $('#tasteSection');
    const tasteTitle = $('#tasteSectionTitle');
    const tasteGrid = $('#tasteGrid');
    if (!tasteSec || !tasteTitle || !tasteGrid) return;

    if (!topArtist || !history.length) {
      tasteSec.style.display = 'none';
      return;
    }

    tasteSec.style.display = '';
    tasteTitle.textContent = `🔥 More Like ${topArtist}`;

    const related = recommendedSongs.slice(4, 12);
    if (related.length > 0) {
      renderRecommendationCards(tasteGrid, related);
    } else {
      tasteSec.style.display = 'none';
    }
  }

  function startPersonalizedRadio() {
    if (!recommendedSongs.length && !likedSongs.length && !history.length) {
      toast('✨ Generating your personalized mix...');
      loadRecommendations(true).then(() => {
        if (recommendedSongs.length) startPersonalizedRadio();
      });
      return;
    }

    // Blend recommendations + likes + recent songs
    const pool = [...recommendedSongs, ...likedSongs, ...history.map(h => h.song)];
    const seen = new Set();
    const mix = [];
    pool.forEach(s => {
      if (s && s.id && !seen.has(s.id)) {
        seen.add(s.id);
        mix.push(s);
      }
    });

    // Shuffle
    for (let i = mix.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [mix[i], mix[j]] = [mix[j], mix[i]];
    }

    if (mix.length > 0) {
      queue = mix;
      currentIndex = -1;
      updateQueueUI();
      playSong(queue[0]);
      toast('✨ Playing your personalized endless flow');
    } else {
      toast('No songs available to play');
    }
  }

  /* ================================================================
     BROWSE TABS (mood / genre / activity / language)
     ================================================================ */
  // All four panels are already in the page; this only decides which one shows.
  // Switching costs no render and no request — the point of the tabs is to make
  // 32 tiles reachable in one tap instead of one long scroll.
  const BROWSE_KINDS = ['mood', 'genre', 'activity', 'language'];

  const BrowseTabs = {
    init() {
      const strip = $('#browseTabs');
      if (!strip) return;
      // One delegated listener on the strip, bound once from init(). Per-button
      // handlers would stack if this ever ran twice.
      strip.addEventListener('click', (e) => {
        const btn = e.target.closest && e.target.closest('.browse-tab');
        if (btn) this.show(btn.dataset.browse);
      });
      // A value left by an older build, or a hand-edited localStorage, must not
      // hide every panel and leave the section blank.
      const saved = Storage.get('browse_tab', 'mood');
      this.show(BROWSE_KINDS.indexOf(saved) >= 0 ? saved : 'mood');
    },

    show(kind) {
      if (BROWSE_KINDS.indexOf(kind) < 0) return;
      $$('.browse-tab').forEach(t => {
        const on = t.dataset.browse === kind;
        t.classList.toggle('active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      $$('.browse-panel').forEach(p => {
        p.style.display = p.dataset.browsePanel === kind ? '' : 'none';
      });
      // Device-local: which tab you last looked at is not worth a POST.
      Storage.setLocal('browse_tab', kind);
    },
  };

  function renderHomePage() {
    // Dynamic greeting based on time of day
    const hour = new Date().getHours();
    const greetingEl = $('#homeGreeting h1');
    if (greetingEl) {
      if (hour < 12) greetingEl.textContent = 'Good Morning ☀️';
      else if (hour < 17) greetingEl.textContent = 'Good Afternoon 🌤️';
      else if (hour < 21) greetingEl.textContent = 'Good Evening 🌆';
      else greetingEl.textContent = 'Good Night 🌙';
    }

    // Render recently played
    const recentSec = $('#recentlyPlayedSection');
    const recentGrid = $('#recentlyPlayedGrid');
    if (recentSec && recentGrid) {
      if (history.length > 0) {
        recentSec.style.display = '';
        const recentSongs = history.slice(0, 10).map(h => h.song).filter(Boolean);
        renderRecommendationCards(recentGrid, recentSongs);
      } else {
        recentSec.style.display = 'none';
      }
    }

    // Quick-access search history, same list as the search page.
    renderSearchHistory();

    // Load smart recommendations
    loadRecommendations(false);
  }

  /* ================================================================
     SONG LIST RENDERER (reusable for liked, playlist, history)
     ================================================================ */
  function renderSongList(container, songs, type) {
    if (!songs.length) {
      container.innerHTML = '<p class="empty-msg">No songs here yet.</p>';
      return;
    }
    container.innerHTML = songs.map((s, i) => `
      <div class="song-row ${isCurrent(s.id) ? 'active' : ''}" data-idx="${i}">
        <span class="sr-num">${i + 1}</span>
        <div class="sr-thumb"><img src="${thumb(s)}" alt="" loading="lazy" /></div>
        <div class="sr-info"><div class="sr-title">${esc(s.title)}</div><div class="sr-channel">${esc(s.channel)}</div></div>
        <span class="sr-duration">${fmtDur(s.duration)}</span>
        <div class="sr-actions">
          <button class="card-action-btn" data-action="download" title="Download MP3"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></button>
          <button class="card-action-btn" data-action="remove" title="Remove"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
        </div>
      </div>
    `).join('');

    container.querySelectorAll('.song-row').forEach(row => {
      row.addEventListener('click', (e) => {
        const idx = parseInt(row.dataset.idx);
        const action = e.target.closest('[data-action]');
        if (action && action.dataset.action === 'download') {
          e.stopPropagation();
          downloadSong(songs[idx]);
        } else if (action && action.dataset.action === 'remove') {
          e.stopPropagation();
          songs.splice(idx, 1);
          if (type === 'liked') { likedSongs = songs; Storage.set('likes', likedSongs); updateLikeBtn(); }
          else if (type === 'playlist') Storage.set('playlists', playlists);
          renderSongList(container, songs, type);
        } else {
          playSong(songs[idx]);
        }
      });
    });
  }

  /* ================================================================
     QUEUE
     ================================================================ */
  function addToQueue(song) {
    if (queue.some(s => s.id === song.id)) { toast('Already in queue'); return; }
    queue.push(song);
    // Otherwise a track added mid-shuffle would never be picked: the bag is only
    // refilled when it empties.
    if (isShuffle && song.id) shuffleBag.push(song.id);
    updateQueueUI(); toast('Added to queue');
  }

  // "Play Next" jumps the line instead of appending. Nothing starts playing now —
  // that is what clicking the card already does.
  function playNextInQueue(song) {
    if (!song || !song.id) return;

    const existing = queue.findIndex(s => s.id === song.id);
    if (existing !== -1) {
      if (existing === currentIndex) { toast('That track is playing now'); return; }
      // Already queued: move it rather than refusing, which is what the user meant.
      moveQueueItem(existing, currentIndex >= 0 ? currentIndex + 1 : 0, { silent: true });
      toast('⏭️ Playing next');
      return;
    }

    // With nothing playing there is no "after current", so it goes to the front.
    // The insert point is always *after* the cursor (or the cursor is -1), so
    // currentIndex never shifts here — no correction needed, and adding one
    // would double-advance the highlight.
    const at = currentIndex >= 0 ? currentIndex + 1 : 0;
    queue.splice(at, 0, song);
    if (isShuffle && song.id) shuffleBag.push(song.id);
    updateQueueUI();
    toast('⏭️ Playing next');
  }

  // Single source of truth for reordering, used by both drag-and-drop and
  // Play Next. Keeps currentIndex pointing at the same *song*, not the same slot.
  function moveQueueItem(from, to, opts) {
    const o = opts || {};
    if (from < 0 || from >= queue.length) return false;
    // Clamp instead of bailing: dropping past the last row is a legitimate gesture.
    to = Math.max(0, Math.min(to, queue.length - 1));
    if (from === to) return false;

    const playingId = currentIndex >= 0 && queue[currentIndex] ? queue[currentIndex].id : null;
    const [moved] = queue.splice(from, 1);
    queue.splice(to, 0, moved);

    // Recomputing from the id is immune to the off-by-one traps in splice-based
    // index arithmetic (the from<to vs from>to cases differ).
    if (playingId !== null) {
      const found = queue.findIndex(s => s.id === playingId);
      if (found !== -1) currentIndex = found;
    }

    updateQueueUI();
    if (!o.silent) toast('Queue reordered');
    return true;
  }

  function removeFromQueue(idx) {
    if (idx < 0 || idx >= queue.length) return;
    const removed = queue[idx];
    if (removed && removed.id) {
      shuffleBag = shuffleBag.filter(id => id !== removed.id);
    }

    if (idx !== currentIndex) {
      queue.splice(idx, 1);
      if (idx < currentIndex) currentIndex--;
      updateQueueUI();
      toast('Removed from queue');
      return;
    }

    // The X button is rendered on every row including the playing one, so this
    // was a dead click: no toast, no change, nothing. Removing the playing track
    // means moving on — play what follows, or stop if it was the last one.
    queue.splice(idx, 1);
    if (!queue.length) {
      currentIndex = -1;
      currentSong = null;
      audioPlayer.pause();
      if (typeof YouTubeDirectPlayer !== 'undefined' && YouTubeDirectPlayer.isActive) YouTubeDirectPlayer.stop();
      if (typeof npTitle !== 'undefined' && npTitle) npTitle.textContent = 'Select a song';
      if (typeof npChannel !== 'undefined' && npChannel) npChannel.textContent = 'MusicFlow';
      if (typeof document !== 'undefined') document.title = 'MusicFlow';
      updateQueueUI();
      toast('Removed — queue is now empty');
      return;
    }
    const nextIdx = Math.min(idx, queue.length - 1);
    currentIndex = -1;               // playSong recomputes it from the song id
    playSong(queue[nextIdx]);
    toast('Removed from queue');
  }

  function clearQueue() {
    const cur = currentIndex >= 0 ? queue[currentIndex] : null;
    queue = cur ? [cur] : []; currentIndex = cur ? 0 : -1;
    // Stale ids here would make shuffle skip picks and Prev jump to tracks that
    // are no longer queued.
    playOrderHistory = cur && cur.id ? [cur.id] : [];
    shuffleBag = [];
    updateQueueUI(); toast('Queue cleared');
  }

  function toggleQueue() {
    const open = queueSidebar.classList.toggle('open');
    $('#queueToggleBtn').classList.toggle('active', open);
    pageContent.classList.toggle('queue-open', open);
  }

  // Index of the row currently being dragged. Module-scoped rather than captured
  // per-render: updateQueueUI() replaces every row via innerHTML, so a closure
  // variable would be pointing at a detached node by the time drop fires.
  let queueDragFrom = -1;

  function updateQueueUI() {
    queueBadge.textContent = queue.length;
    queueBadge.classList.toggle('visible', queue.length > 0);
    if (typeof ResumeManager !== 'undefined' && ResumeManager.saveQueueState) {
      ResumeManager.saveQueueState();
    }

    if (!queue.length) {
      queueList.innerHTML = '<div class="queue-empty"><p>Queue is empty</p><p class="queue-hint">Search and add songs</p></div>';
      return;
    }

    queueList.innerHTML = queue.map((s, i) => `
      <div class="queue-item ${i === currentIndex ? 'active' : ''}" data-idx="${i}" draggable="true">
        <span class="qi-grip" aria-hidden="true" title="Drag to reorder"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="18" r="1"/></svg></span>
        <div class="qi-thumb"><img src="${thumb(s).replace(/\/(hq720|maxresdefault|sddefault)\.jpg(\?.*)?$/i, '/mqdefault.jpg')}" alt="" loading="lazy" decoding="async" width="44" height="44" /></div>
        <div class="qi-info"><div class="qi-title">${esc(s.title)}</div><div class="qi-channel">${esc(s.channel)}</div></div>
        <button class="qi-btn" data-action="qup" title="Move up" aria-label="Move up"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="18 15 12 9 6 15"/></svg></button>
        <button class="qi-btn" data-action="qdown" title="Move down" aria-label="Move down"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg></button>
        <button class="qi-remove" data-action="remove" title="Remove"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
      </div>
    `).join('');

    queueList.querySelectorAll('.queue-item').forEach(item => {
      item.addEventListener('click', (e) => {
        const idx = parseInt(item.dataset.idx);
        const action = e.target.closest('[data-action]');
        if (action) {
          e.stopPropagation();
          const a = action.dataset.action;
          if (a === 'remove') removeFromQueue(idx);
          // Keyboard/touch-accessible alternative to dragging: a phone cannot
          // produce HTML5 drag events at all, so without these the reorder
          // feature would simply not exist on mobile.
          else if (a === 'qup') moveQueueItem(idx, idx - 1, { silent: true });
          else if (a === 'qdown') moveQueueItem(idx, idx + 1, { silent: true });
          return;
        }
        playSong(queue[idx]);
      });

      item.addEventListener('dragstart', (e) => {
        queueDragFrom = parseInt(item.dataset.idx);
        item.classList.add('dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          // Firefox ignores a drag that carries no payload.
          try { e.dataTransfer.setData('text/plain', String(queueDragFrom)); } catch (err) {}
        }
      });

      item.addEventListener('dragover', (e) => {
        if (queueDragFrom < 0) return;
        e.preventDefault();                        // required to allow a drop
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        const target = parseInt(item.dataset.idx);
        if (target !== queueDragFrom) item.classList.add('drag-over');
      });

      item.addEventListener('dragleave', () => item.classList.remove('drag-over'));

      item.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        item.classList.remove('drag-over');
        const to = parseInt(item.dataset.idx);
        const from = queueDragFrom;
        queueDragFrom = -1;                        // cleared before the re-render
        if (from >= 0 && !isNaN(to)) moveQueueItem(from, to, { silent: true });
      });

      // Fires even when the drag is abandoned outside a drop target, so the
      // dragging class and the stale index cannot survive a cancelled gesture.
      item.addEventListener('dragend', () => {
        queueDragFrom = -1;
        item.classList.remove('dragging');
        queueList.querySelectorAll('.drag-over').forEach(n => n.classList.remove('drag-over'));
      });
    });

    const active = queueList.querySelector('.queue-item.active');
    if (active) active.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  // startSong is optional and only used by voice, which ranks the results and
  // asks for the official release rather than YouTube's first hit. The queue
  // keeps the list in its displayed order either way, so playSong() finds the
  // right index and Next carries on from there.
  function playAllResults(startSong) {
    if (!searchResults.length) return;
    queue = [...searchResults]; currentIndex = -1;
    const first = startSong && startSong.id && queue.some(s => s.id === startSong.id) ? startSong : queue[0];
    updateQueueUI(); playSong(first); toast(`Playing ${queue.length} songs`);
  }

  function highlightResults() {
    resultsGrid.querySelectorAll('.result-card').forEach(c => c.classList.toggle('playing', isCurrent(c.dataset.id)));
  }

  /* ================================================================
     HISTORY & ANALYTICS
     ================================================================ */
  // A "play" the user skipped past in under this many seconds is not a play.
  const HISTORY_MIN_PLAY_SEC = 20;

  function addToHistory(song) {
    if (!song || !song.id) return;

    // Every playSong() lands here, so mashing Next used to write one
    // listenedSec:0 entry per skip. That inflated the profile play counts, the
    // "N plays" in Top Songs, and the artist weighting that seeds
    // recommendations — and re-clicking the playing card duplicated it again.
    const top = history[0];
    if (top && top.song && top.song.id === song.id && (top.listenedSec || 0) < HISTORY_MIN_PLAY_SEC) {
      top.playedAt = new Date().toISOString();
      activeHistoryEntry = top;
      Storage.set('history', history);
      return;
    }
    // recordListenTime() has already closed the clock on the outgoing entry by
    // the time we get here, so a zero there means it was skipped, not played.
    if (top && top === activeHistoryEntry && (top.listenedSec || 0) === 0) history.shift();

    const entry = { song, playedAt: new Date().toISOString(), listenedSec: 0 };
    history.unshift(entry);
    if (history.length > 250) history = history.slice(0, 250);
    // Listen time is attributed to this exact entry rather than to history[0],
    // which stops being the current track as soon as a server sync re-sorts
    // the array.
    activeHistoryEntry = entry;
    Storage.set('history', history);
  }

  // History is merged from localStorage and the server, and older builds wrote
  // entries in different shapes. Any entry without a usable `song` used to throw
  // on `h.song.id` and take the entire profile page down with it.
  function validHistory() {
    if (!Array.isArray(history)) return [];
    return history.filter(h => h && h.song && h.song.id);
  }

  function recordListenTime() {
    if (playStartTime && activeHistoryEntry) {
      const sec = Math.floor((Date.now() - playStartTime) / 1000);
      if (sec > 0) {
        activeHistoryEntry.listenedSec = (activeHistoryEntry.listenedSec || 0) + sec;
        // A play only counts once it clears the skip threshold, and only once per
        // history entry — `counted` is stored on the entry so a pause/resume cycle
        // (which calls this repeatedly for the same track) cannot inflate the total.
        if (!activeHistoryEntry.counted &&
            activeHistoryEntry.listenedSec >= HISTORY_MIN_PLAY_SEC &&
            activeHistoryEntry.song && activeHistoryEntry.song.id) {
          activeHistoryEntry.counted = true;
          bumpPlayCount(activeHistoryEntry.song.id);
        }
        // The entry object may have been dropped by a sync merge; only persist
        // if it is still part of the live array.
        if (history.indexOf(activeHistoryEntry) !== -1) Storage.set('history', history);
      }
    }
    // Always cleared, even when there was nothing to attribute the time to.
    playStartTime = null;
  }

  function bumpPlayCount(songId) {
    if (!songId) return;
    playCounts[songId] = (playCounts[songId] || 0) + 1;
    // History is capped at 250 entries but playCounts is keyed by id and would
    // otherwise grow without bound across years of use. Trim the coldest entries.
    const ids = Object.keys(playCounts);
    if (ids.length > 800) {
      ids.sort((a, b) => playCounts[b] - playCounts[a]);
      const kept = {};
      for (const id of ids.slice(0, 600)) kept[id] = playCounts[id];
      // Never drop the song that just played.
      kept[songId] = playCounts[songId];
      playCounts = kept;
    }
    Storage.set('playCounts', playCounts);
    // Cheap in-place refresh; re-rendering every grid here would fight the
    // scroll position on the page the user is looking at.
    reflectPlayCountInDom(songId);
  }

  function getPlayCount(songId) {
    const n = playCounts[songId];
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function reflectPlayCountInDom(songId) {
    const n = getPlayCount(songId);
    document.querySelectorAll(`.result-card[data-id="${escId(songId)}"] .card-playcount`).forEach(el => {
      el.textContent = n > 0 ? `${n}×` : '';
      el.title = n > 0 ? `Played ${n} time${n === 1 ? '' : 's'}` : '';
    });
  }

  function renderProfile() {
    const hist = validHistory();

    // Stats
    $('#statTotalPlayed').textContent = hist.length;
    const totalMin = Math.floor(hist.reduce((a, h) => a + (h.listenedSec || 0), 0) / 60);
    $('#statMinutes').textContent = totalMin;
    $('#statLiked').textContent = likedSongs.length;
    $('#statPlaylists').textContent = playlists.length;

    // Top Songs
    const songCounts = {};
    hist.forEach(h => {
      const id = h.song.id;
      if (!songCounts[id]) songCounts[id] = { song: h.song, count: 0 };
      songCounts[id].count++;
    });
    const topSongs = Object.values(songCounts).sort((a, b) => b.count - a.count).slice(0, 10);
    const topList = $('#topSongsList');
    if (!topSongs.length) {
      topList.innerHTML = '<p class="empty-msg">Play some songs to see your top tracks!</p>';
    } else {
      topList.innerHTML = topSongs.map((t, i) => `
        <div class="top-item" data-id="${escId(t.song.id)}">
          <span class="ti-rank">${i + 1}</span>
          <div class="ti-thumb"><img src="${thumb(t.song)}" alt="" loading="lazy" /></div>
          <div class="ti-info"><div class="ti-name">${esc(t.song.title)}</div><div class="ti-sub">${esc(t.song.channel)}</div></div>
          <span class="ti-plays">${t.count} plays</span>
        </div>
      `).join('');
      topList.querySelectorAll('.top-item').forEach(item => {
        item.addEventListener('click', () => {
          const s = topSongs.find(t => t.song.id === item.dataset.id);
          if (s) playSong(s.song);
        });
      });
    }

    // Top Artists
    const artistCounts = {};
    hist.forEach(h => {
      const ch = h.song.channel || 'Unknown';
      if (!artistCounts[ch]) artistCounts[ch] = { name: ch, count: 0 };
      artistCounts[ch].count++;
    });
    const topArtists = Object.values(artistCounts).sort((a, b) => b.count - a.count).slice(0, 10);
    const artList = $('#topArtistsList');
    if (!topArtists.length) {
      artList.innerHTML = '<p class="empty-msg">Listen to music to see your top artists!</p>';
    } else {
      artList.innerHTML = topArtists.map((a, i) => `
        <div class="top-item"><span class="ti-rank">${i + 1}</span><div class="ti-info"><div class="ti-name">${esc(a.name)}</div></div><span class="ti-plays">${a.count} plays</span></div>
      `).join('');
    }

    // History list
    const histList = $('#historyList');
    const recentHist = hist.slice(0, 30);
    if (!recentHist.length) {
      histList.innerHTML = '<p class="empty-msg">No listening history yet.</p>';
    } else {
      histList.innerHTML = recentHist.map((h, i) => `
        <div class="song-row" data-idx="${i}">
          <span class="sr-num">${i + 1}</span>
          <div class="sr-thumb"><img src="${thumb(h.song)}" alt="" loading="lazy" /></div>
          <div class="sr-info"><div class="sr-title">${esc(h.song.title)}</div><div class="sr-channel">${esc(h.song.channel)} · ${timeAgo(h.playedAt)}</div></div>
          <span class="sr-duration">${fmtDur(h.song.duration)}</span>
        </div>
      `).join('');
      histList.querySelectorAll('.song-row').forEach(row => {
        row.addEventListener('click', () => {
          const i = parseInt(row.dataset.idx);
          if (recentHist[i] && recentHist[i].song) playSong(recentHist[i].song);
        });
      });
    }

    if (window.DailyDiaryManager && typeof window.DailyDiaryManager.render === 'function') {
      window.DailyDiaryManager.render();
    }
  }



  /* ================================================================
     LYRICS
     ================================================================ */
  let lyricsData = null;
  let lyricsRequestId = 0;

  function toggleLyrics() {
    const panel = $('#lyricsPanel');
    panel.classList.toggle('open');
    $('#lyricsBtn').classList.toggle('active', panel.classList.contains('open'));
    if (panel.classList.contains('open') && currentSong) fetchLyrics(currentSong.id);
  }

  async function fetchLyrics(videoId) {
    const content = $('#lyricsContent');
    const requestId = ++lyricsRequestId;
    if (!videoId || videoId.length !== 11) {
      content.innerHTML = '<p class="lyrics-placeholder">No lyrics available for this track</p>';
      lyricsData = null;
      return;
    }
    content.innerHTML = '<p class="lyrics-placeholder">Loading lyrics...</p>';
    lyricsData = null;

    try {
      const res = await fetch(`/api/lyrics/${videoId}`);
      const data = await res.json();

      if (requestId !== lyricsRequestId || currentSong?.id !== videoId) return;

      if (!data.lines || data.lines.length === 0) {
        content.innerHTML = '<p class="lyrics-placeholder">No lyrics available for this song</p>';
        return;
      }

      lyricsData = data;
      content.innerHTML = data.lines.map((l, i) => `<div class="lyrics-line" data-idx="${i}" data-time="${Number(l.time) || 0}">${esc(l.text)}</div>`).join('');

      // Click to seek
      content.querySelectorAll('.lyrics-line').forEach(line => {
        line.addEventListener('click', () => {
          const t = parseFloat(line.dataset.time);
          if (t && audioPlayer.duration) audioPlayer.currentTime = t;
        });
      });
    } catch {
      if (requestId !== lyricsRequestId) return;
      content.innerHTML = '<p class="lyrics-placeholder">Could not load lyrics</p>';
    }
  }

  // Tracks the line we last auto-scrolled to. Calling scrollIntoView on every
  // timeupdate (~4x/sec) for as long as a line stayed active re-triggered the
  // smooth scroll continuously, so the panel could not be scrolled by hand at all.
  let lyricsScrolledIdx = -1;

  function syncLyrics(time) {
    if (!lyricsData || !lyricsData.synced) return;
    const lines = $$('.lyrics-line');
    let activeIdx = -1;
    for (let i = lyricsData.lines.length - 1; i >= 0; i--) {
      if (time >= lyricsData.lines[i].time) { activeIdx = i; break; }
    }
    lines.forEach((l, i) => l.classList.toggle('active', i === activeIdx));

    if (activeIdx !== lyricsScrolledIdx) {
      lyricsScrolledIdx = activeIdx;
      const el = lines[activeIdx];
      if (el && $('#lyricsPanel')?.classList.contains('open')) {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }
  }

  /* ================================================================
     SHARE & DOWNLOAD
     ================================================================ */
  function shareSong() {
    if (!currentSong) { toast('No song playing'); return; }
    const text = `🎵 ${currentSong.title} — ${currentSong.channel}`;

    // Only YouTube-sourced tracks have a YouTube id. Building a watch?v= URL for
    // a local import or a cloud track produced a dead link like
    // ...?v=local_1712..._a9f3, so those share the title instead.
    const isYouTube = !currentSong.isLocal && !currentSong.isCloud && /^[\w-]{11}$/.test(String(currentSong.id || ''));
    const url = isYouTube ? `https://www.youtube.com/watch?v=${currentSong.id}` : '';

    if (navigator.share) {
      const payload = { title: currentSong.title, text };
      if (url) payload.url = url;
      navigator.share(payload).catch(() => {});
    } else {
      navigator.clipboard.writeText(url ? `${text}\n${url}` : text)
        .then(() => toast(url ? 'Link copied!' : 'Track name copied!'))
        .catch(() => toast('Could not copy'));
    }
  }

  // The server allows only two concurrent MP3 conversions, so an impatient
  // double-click used to spend the whole budget and come back 429.
  const activeDownloads = new Set();

  // Mirrors the server's sanitizer: strips only what is actually illegal in a
  // filename instead of destroying every non-Latin character. The old regex
  // turned every Hindi or Tamil title into an empty string.
  function safeDownloadName(rawTitle) {
    const cleaned = String(rawTitle || '')
      .replace(/[\x00-\x1f\x7f]/g, '')
      .replace(/[\\/:*?"<>|]/g, '')
      .replace(/\s+/g, ' ')
      .replace(/^\.+/, '')
      .trim()
      .slice(0, 120)
      .replace(/[. ]+$/, '')
      .trim();
    return cleaned || 'MusicFlow_Track';
  }

  // Mirrors tidyTrackTitle/buildTrackFilename in server.js so a locally-named file
  // matches what the server would have called it.
  function tidyTrackTitle(rawTitle) {
    return String(rawTitle || '')
      .replace(/\((?:official\s*)?(?:music\s*)?(?:video|audio|lyric[s]?|lyrical|visualizer|hd|4k|full\s*song|full\s*video)[^)]*\)/gi, '')
      .replace(/\[(?:official\s*)?(?:music\s*)?(?:video|audio|lyric[s]?|lyrical|visualizer|hd|4k|full\s*song|full\s*video)[^\]]*\]/gi, '')
      .replace(/\b(?:official\s+(?:video|audio|music\s+video)|lyric\s+video|full\s+video\s+song)\b/gi, '')
      .replace(/[|–—-]\s*$/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function buildTrackFilename(song) {
    const title = tidyTrackTitle(song && song.title);
    const artist = tidyTrackTitle(song && song.channel)
      .replace(/\s*-\s*Topic$/i, '')
      .replace(/\bVEVO$/i, '')
      .trim();
    const id = (song && song.id) ? String(song.id) : '';
    if (!title) return safeDownloadName(artist ? `${artist} - ${id}` : `MusicFlow_${id}`);
    const haveArtist = artist && artist.length > 1;
    const titleHasArtist = haveArtist &&
      title.toLowerCase().replace(/\s+/g, '').includes(artist.toLowerCase().replace(/\s+/g, ''));
    return safeDownloadName(haveArtist && !titleHasArtist ? `${title} - ${artist}` : title);
  }

  // A server name of exactly "Track" (or a bare video id) means yt-dlp's metadata
  // fetch failed and the server fell back to a placeholder. Preferring it is what
  // produced "Track.mp3", "Track (1).mp3", "Track (2).mp3" in the user's folder —
  // in that case the title we already have on the card is strictly better.
  function isPlaceholderName(name) {
    const stem = String(name || '').replace(/\.(mp3|mp4|m4a|webm|mkv|mov)$/i, '').trim();
    return !stem || /^(track|video|audio|musicflow_track|untitled|unknown)$/i.test(stem) ||
      /^[a-zA-Z0-9_-]{11}$/.test(stem);
  }

  function filenameFromDisposition(header) {
    if (!header) return null;
    const utf8 = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
    if (utf8) {
      try { return decodeURIComponent(utf8[1].trim()); } catch (e) {}
    }
    const plain = /filename\s*=\s*"([^"]+)"/i.exec(header) || /filename\s*=\s*([^;]+)/i.exec(header);
    return plain ? plain[1].trim() : null;
  }

  // Human label for a video height. 1440→"2K", 2160→"4K", everything else "<h>p".
  // Used in download toasts so the user sees the same wording as the picker.
  function qualityLabel(height) {
    const h = parseInt(height, 10);
    if (!Number.isFinite(h) || h <= 0) return 'video';
    if (h >= 2160) return '4K (2160p)';
    if (h >= 1440) return '2K (1440p)';
    return `${h}p`;
  }

  let dlBarHideTimer = null;
  let dlBarHideAnimTimer = null;

  async function downloadSong(song, isRetry = false, dlFormat, dlQuality) {
    if (!song || !song.id) { toast('No song selected'); return; }
    if (song.isLocal) {
      const url = await LocalFileManager.resolveStreamUrl(song);
      if (!url) {
        toast('This local file is no longer stored. Re-import it from your device.');
        return;
      }
      const a = document.createElement('a');
      a.href = url;
      const localExt = (/\.([a-z0-9]{2,4})$/i.exec(song.fileName || song.originalName || '') || [])[1];
      a.download = `${buildTrackFilename(song)}.${(localExt || 'mp3').toLowerCase()}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }
    if (song.isCloud) {
      toast('Downloads are available for YouTube search results.');
      return;
    }

    // If no format/quality specified, open the download options modal
    if (!dlFormat && !isRetry) {
      DownloadOptionsManager.open(song);
      return;
    }

    // Use provided or defaults
    const format = dlFormat || 'audio';
    const quality = dlQuality || (format === 'audio' ? '192' : '1080');

    if (activeDownloads.has(song.id)) {
      toast('That download is already running.');
      return;
    }

    activeDownloads.add(song.id);
    const isVideo = format === 'video';
    const ext = isVideo ? 'mp4' : 'mp3';

    // --- Download bar references ---
    const dlBar       = document.getElementById('downloadBar');
    const dlBarTitle   = document.getElementById('dlBarTitle');
    const dlBarMeta    = document.getElementById('dlBarMeta');
    const dlBarPct     = document.getElementById('dlBarPct');
    const dlBarFill    = document.getElementById('dlBarFill');
    const dlBarGlow    = document.getElementById('dlBarGlow');
    const dlBarClose   = document.getElementById('dlBarClose');

    const trackLabel = (song.title || 'track').slice(0, 40);

    // Show the bar
    if (dlBarHideTimer) { clearTimeout(dlBarHideTimer); dlBarHideTimer = null; }
    if (dlBarHideAnimTimer) { clearTimeout(dlBarHideAnimTimer); dlBarHideAnimTimer = null; }
    if (dlBar) {
      dlBar.style.display = '';
      dlBar.className = 'download-bar dl-bar-active';
      dlBar.style.animation = '';
      void dlBar.offsetWidth; // trigger reflow for animation restart
      dlBar.style.animation = '';
    }
    if (dlBarTitle) dlBarTitle.textContent = `⬇️ ${trackLabel}`;
    if (dlBarMeta) dlBarMeta.textContent = `Preparing ${isVideo ? 'video' : 'MP3'} download…`;
    if (dlBarPct) dlBarPct.textContent = '0%';
    if (dlBarFill) { dlBarFill.style.width = '0%'; dlBarFill.classList.remove('dl-bar-indeterminate'); }
    if (dlBarGlow) dlBarGlow.style.left = '0px';

    // Close button handler (cancels active download when clicked during download)
    let dlBarCloseHandler = null;
    if (dlBarClose) {
      dlBarCloseHandler = () => {
        if (activeDownloads.has(song.id)) {
          try { downloadController.abort(); } catch {}
          if (window.MusicFlowAndroid && typeof window.MusicFlowAndroid.cancelNativeDownload === 'function') {
            try { window.MusicFlowAndroid.cancelNativeDownload(String(song.id)); } catch {}
          }
        }
        if (dlBarHideTimer) { clearTimeout(dlBarHideTimer); dlBarHideTimer = null; }
        if (dlBar) {
          dlBar.classList.add('dl-bar-hiding');
          dlBarHideAnimTimer = setTimeout(() => { dlBar.style.display = 'none'; }, 400);
        }
      };
      dlBarClose.onclick = dlBarCloseHandler;
    }

    const hideBarAfterDelay = (ms = 3000) => {
      if (dlBarHideTimer) clearTimeout(dlBarHideTimer);
      if (dlBarHideAnimTimer) clearTimeout(dlBarHideAnimTimer);
      dlBarHideTimer = setTimeout(() => {
        dlBarHideTimer = null;
        if (dlBar && dlBar.style.display !== 'none') {
          dlBar.classList.add('dl-bar-hiding');
          dlBarHideAnimTimer = setTimeout(() => {
            dlBarHideAnimTimer = null;
            if (dlBar.classList.contains('dl-bar-hiding')) dlBar.style.display = 'none';
          }, 400);
        }
      }, ms);
    };

    let objectUrl = null;
    let progressToast = null;
    const downloadController = new AbortController();
    const timeoutDuration = isVideo ? 600000 : 180000;
    let downloadTimeout = setTimeout(() => downloadController.abort(), timeoutDuration);
    const resetDownloadTimeout = () => {
      clearTimeout(downloadTimeout);
      downloadTimeout = setTimeout(() => downloadController.abort(), isVideo ? 180000 : 90000);
    };

    try {
      const params = new URLSearchParams({
        title: song.title || '',
        artist: song.channel || '',
        format: format,
        quality: quality,
      });
      if (window.MusicFlowAndroid) {
        const dlUrl = `/api/download/${encodeURIComponent(song.id)}?${params}`;
        if (typeof window.MusicFlowAndroid.startNativeDownloadAdvanced === 'function') {
          window.MusicFlowAndroid.startNativeDownloadAdvanced(dlUrl, song.title || 'Track', song.channel || '', format, quality);
        } else if (typeof window.MusicFlowAndroid.startNativeDownload === 'function') {
          window.MusicFlowAndroid.startNativeDownload(dlUrl, song.title || 'Track', song.channel || '');
        }
        toast(`Download queued in Android manager (${isVideo ? 'Video' : 'Audio'})`);
        if (dlBar) {
          if (dlBarMeta) dlBarMeta.textContent = 'Queued in Android download manager…';
          if (dlBarPct) dlBarPct.textContent = '…';
          if (dlBarFill) { dlBarFill.style.width = '100%'; dlBarFill.classList.add('dl-bar-indeterminate'); }
        }
        activeDownloads.delete(song.id);
        clearTimeout(downloadTimeout);
        return;
      }
      const response = await fetch(`/api/download/${encodeURIComponent(song.id)}?${params}`, {
        signal: downloadController.signal,
      });

      resetDownloadTimeout();

      if (!response.ok) {
        let detail = `Server responded ${response.status}`;
        try {
          const body = await response.json();
          if (body && body.error) detail = body.error;
        } catch (e) {}
        throw new Error(detail);
      }

      const respCt = String(response.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
      if (respCt && (respCt.startsWith('text/') || respCt === 'application/json' || respCt === 'application/xml' || respCt.startsWith('image/'))) {
        throw new Error(`Invalid media response (${respCt})`);
      }

      // --- Download with progress bar ---
      const contentLength = parseInt(response.headers.get('Content-Length') || '0', 10);

      // Build a persistent progress toast (keep legacy toast too)
      progressToast = document.createElement('div');
      progressToast.className = 'toast dl-progress-toast';
      progressToast.innerHTML =
        `<div class="dl-progress-info">` +
          `<span class="dl-progress-title">⬇️ ${esc(trackLabel)}</span>` +
          `<span class="dl-progress-pct">0%</span>` +
        `</div>` +
        `<div class="dl-progress-track"><div class="dl-progress-fill"></div></div>` +
        `<div class="dl-progress-size"></div>`;
      if (toastContainer) toastContainer.appendChild(progressToast);

      const pctEl = progressToast.querySelector('.dl-progress-pct');
      const fillEl = progressToast.querySelector('.dl-progress-fill');
      const sizeEl = progressToast.querySelector('.dl-progress-size');

      const fmtBytes = (b) => {
        if (b < 1024) return b + ' B';
        if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
        return (b / 1048576).toFixed(1) + ' MB';
      };

      let blob;
      if (response.body && typeof response.body.getReader === 'function' && contentLength > 0) {
        const reader = response.body.getReader();
        const chunks = [];
        let received = 0;
        let lastTime = Date.now();
        let lastBytes = 0;
        let speed = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          resetDownloadTimeout();
          chunks.push(value);
          received += value.length;
          const pct = Math.min(100, Math.round((received / contentLength) * 100));

          // Calculate speed
          const now = Date.now();
          const dt = (now - lastTime) / 1000;
          if (dt >= 0.5) {
            speed = (received - lastBytes) / dt;
            lastBytes = received;
            lastTime = now;
          }
          const speedStr = speed > 0 ? ` • ${fmtBytes(Math.round(speed))}/s` : '';

          // Update toast
          if (pctEl) pctEl.textContent = pct + '%';
          if (fillEl) fillEl.style.width = pct + '%';
          if (sizeEl) sizeEl.textContent = fmtBytes(received) + ' / ' + fmtBytes(contentLength);

          // Update fixed download bar
          if (dlBarPct) dlBarPct.textContent = pct + '%';
          if (dlBarFill) dlBarFill.style.width = pct + '%';
          if (dlBarMeta) dlBarMeta.textContent = `${fmtBytes(received)} / ${fmtBytes(contentLength)}${speedStr}`;
          if (dlBarGlow) dlBarGlow.style.left = `calc(${pct}% - 30px)`;
        }
        // Mark 100% before assembling blob
        if (pctEl) pctEl.textContent = '100%';
        if (fillEl) fillEl.style.width = '100%';
        if (sizeEl) sizeEl.textContent = fmtBytes(received) + ' / ' + fmtBytes(contentLength);
        // Fixed bar 100%
        if (dlBarPct) dlBarPct.textContent = '✅ Done';
        if (dlBarFill) dlBarFill.style.width = '100%';
        if (dlBarGlow) dlBarGlow.style.left = 'calc(100% - 30px)';
        if (dlBar) dlBar.className = 'download-bar dl-bar-done dl-bar-active';
        if (dlBarMeta) dlBarMeta.textContent = `${fmtBytes(received)} — Complete!`;
        blob = new Blob(chunks, { type: response.headers.get('Content-Type') || '' });
      } else {
        // Fallback: no Content-Length or no ReadableStream — indeterminate progress
        if (fillEl) { fillEl.style.width = '100%'; fillEl.style.opacity = '0.4'; }
        if (pctEl) pctEl.textContent = '⏳';
        if (sizeEl) sizeEl.textContent = 'downloading…';
        // Fixed bar indeterminate
        if (dlBarFill) dlBarFill.classList.add('dl-bar-indeterminate');
        if (dlBarPct) dlBarPct.textContent = '⏳';
        if (dlBarMeta) dlBarMeta.textContent = 'Downloading…';
        blob = await response.blob();
        if (pctEl) pctEl.textContent = '100%';
        if (fillEl) { fillEl.style.width = '100%'; fillEl.style.opacity = '1'; }
        if (sizeEl) sizeEl.textContent = fmtBytes(blob.size);
        // Fixed bar done
        if (dlBarFill) { dlBarFill.classList.remove('dl-bar-indeterminate'); dlBarFill.style.width = '100%'; }
        if (dlBarPct) dlBarPct.textContent = '✅ Done';
        if (dlBar) dlBar.className = 'download-bar dl-bar-done dl-bar-active';
        if (dlBarMeta) dlBarMeta.textContent = `${fmtBytes(blob.size)} — Complete!`;
      }

      // Dismiss progress toast with a brief success flash
      if (pctEl) pctEl.textContent = '✅';
      setTimeout(() => { progressToast.classList.add('removing'); setTimeout(() => progressToast.remove(), 300); }, 1500);

      // Auto-hide fixed download bar after 3 seconds
      hideBarAfterDelay(3000);

      if (!blob || blob.size === 0) throw new Error('The server returned an empty file');
      if (contentLength > 0 && blob.size < contentLength) {
        throw new Error(`Incomplete download (${blob.size}/${contentLength} bytes)`);
      }
      try {
        const headText = (await blob.slice(0, 64).text()).replace(/^\uFEFF/, '').trimStart().toLowerCase();
        if (headText.startsWith('<!doctype html') || headText.startsWith('<html') || headText.startsWith('<?xml') || headText.startsWith('{"error"')) {
          throw new Error('Server returned an error page instead of media');
        }
      } catch (sigErr) {
        if (sigErr && sigErr.message && sigErr.message.includes('error page')) throw sigErr;
      }

      // If the server reports the track carried no real video stream, what we got
      // is audio inside a video container. Still save it (better than nothing) but
      // tell the user plainly instead of pretending it's a video.
      const noVideo = isVideo && response.headers.get('X-Video-Available') === 'false';
      // The true frame height of the saved file and what was originally requested,
      // so we can confirm the resolution — or explain honestly when the track
      // simply didn't offer the picked quality.
      const actualHeight = isVideo ? parseInt(response.headers.get('X-Video-Height') || '', 10) : NaN;
      const requestedHeight = isVideo ? parseInt(response.headers.get('X-Video-Requested') || '', 10) : NaN;

      const serverName = filenameFromDisposition(response.headers.get('Content-Disposition'));
      const localName = buildTrackFilename(song);
      let filename = (serverName && !isPlaceholderName(serverName))
        ? safeDownloadName(serverName)
        : localName;
      // Trust the container the server actually produced (mp4/webm/mkv/…), falling
      // back to the requested ext. Strip any existing media extension first so we
      // never emit "Song.mp3.mp4" or "Song.webm.mp4".
      const serverExt = (/\.(mp4|mkv|webm|mov|m4a|mp3)$/i.exec(serverName || '') || [])[1];
      const finalExt = (serverExt || ext).toLowerCase();
      filename = filename.replace(/\.(mp4|mkv|webm|mov|m4a|mp3)$/i, '') + '.' + finalExt;

      // Save audio tracks to in-app Offline Storage (skip huge video blobs to avoid WebView/IDB OOM)
      let offlineSaved = false;
      if (!isVideo && typeof DownloadedSongsManager !== 'undefined') {
        offlineSaved = await DownloadedSongsManager.addTrack(song, blob, filename);
      }
      if (typeof DownloadedSongsManager !== 'undefined' && DownloadedSongsManager.recordHistory) {
        DownloadedSongsManager.recordHistory({ id: song.id, title: song.title || filename, format, quality, status: 'completed', size: blob.size, at: Date.now() });
      }

      // Forward audio bytes to Android native storage & MediaScanner
      if (!isVideo && window.MusicFlowAndroid && typeof window.MusicFlowAndroid.saveTrackToDevice === 'function') {
        try {
          const reader = new FileReader();
          reader.onloadend = () => {
            const res = reader.result;
            if (typeof res === 'string') {
              const base64 = res.split(',')[1];
              if (base64) {
                window.MusicFlowAndroid.saveTrackToDevice(base64, filename, song.title || '', song.channel || song.artist || '');
              }
            }
          };
          reader.readAsDataURL(blob);
        } catch (e) {
          console.warn('[download] native bridge save error:', e);
        }
      }

      objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (noVideo) {
        toast(`⚠️ No video available — saved audio as ${finalExt.toUpperCase()}.`);
      } else if (isVideo && Number.isFinite(actualHeight) && actualHeight > 0) {
        if (Number.isFinite(requestedHeight) && actualHeight < requestedHeight) {
          toast(`⚠️ Saved ${qualityLabel(actualHeight)} (${filename}).`);
        } else {
          toast(`✅ Saved "${filename}" in ${qualityLabel(actualHeight)}.`);
        }
      } else if (!isVideo && offlineSaved) {
        toast(`✅ Saved "${filename}" for Offline playback & Downloads.`);
      } else {
        toast(`✅ Saved "${filename}" to your device downloads.`);
      }
    } catch (err) {
      clearTimeout(downloadTimeout);
      // Dismiss progress bar on error
      if (progressToast) { try { progressToast.remove(); } catch(e) {} progressToast = null; }
      // Update fixed download bar with error state
      if (dlBarTitle) dlBarTitle.textContent = '❌ Download failed';
      if (dlBarPct) dlBarPct.textContent = '';
      if (dlBarFill) { dlBarFill.style.width = '0%'; dlBarFill.classList.remove('dl-bar-indeterminate'); }
      if (dlBar) dlBar.className = 'download-bar';
      hideBarAfterDelay(5000);

      console.warn('[download]', err);
      const isTimeout = err.name === 'AbortError';
      const msg = isTimeout ? `Download timed out (${isVideo ? '10' : '3'} min)` : (err.message || 'unknown error');

      if (!isRetry) {
        const toastEl = document.createElement('div');
        toastEl.className = 'toast';
        const safeErrMsg = esc(msg.length > 40 ? msg.slice(0, 40) + '...' : msg);
        toastEl.innerHTML = `⚠️ Download failed: ${safeErrMsg} <button class="toast-retry-btn" style="margin-left:8px;padding:2px 10px;border-radius:8px;border:1px solid rgba(255,255,255,0.3);background:rgba(255,255,255,0.1);color:#fff;cursor:pointer;font-size:12px;">🔄 Retry</button>`;
        toastEl.querySelector('.toast-retry-btn')?.addEventListener('click', () => {
          toastEl.remove();
          downloadSong(song, true, format, quality);
        });
        if (toastContainer) {
          toastContainer.appendChild(toastEl);
          setTimeout(() => { try { toastEl.remove(); } catch(e) {} }, 8000);
        }
      } else {
        toast(`⚠️ Download failed: ${msg}`);
      }
    } finally {
      clearTimeout(downloadTimeout);
      if (objectUrl) setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
      activeDownloads.delete(song.id);
    }
  }

  /* ================================================================
     DOWNLOAD OPTIONS MODAL MANAGER
     ================================================================ */
  const DownloadOptionsManager = {
    song: null,
    format: 'audio',
    audioQuality: '192',
    videoQuality: '1080',

    init() {
      // Restore last-used preferences
      this.format = Storage.get('dl_format', 'audio');
      this.audioQuality = Storage.get('dl_audio_quality', '192');
      this.videoQuality = Storage.get('dl_video_quality', '1080');

      const modal = $('#downloadOptionsModal');
      if (!modal) return;

      // Close button
      $('#dlModalClose')?.addEventListener('click', () => this.close());

      // Overlay click to close
      modal.addEventListener('click', (e) => {
        if (e.target === modal) this.close();
      });

      // Format toggle
      const toggle = $('#dlFormatToggle');
      if (toggle) {
        toggle.querySelectorAll('.dl-format-btn').forEach(btn => {
          btn.addEventListener('click', () => this.setFormat(btn.dataset.format));
        });
      }

      // Audio quality buttons
      $('#dlAudioQualities')?.querySelectorAll('.dl-quality-option').forEach(btn => {
        btn.addEventListener('click', () => {
          this.audioQuality = btn.dataset.quality;
          Storage.setLocal('dl_audio_quality', this.audioQuality);
          this._highlightQuality('dlAudioQualities', this.audioQuality);
          this._updateEstimate();
        });
      });

      // Video quality buttons
      $('#dlVideoQualities')?.querySelectorAll('.dl-quality-option').forEach(btn => {
        btn.addEventListener('click', () => {
          // Ignore rungs the current track can't actually provide.
          if (btn.disabled || btn.classList.contains('dl-q-unavailable')) return;
          this.videoQuality = btn.dataset.quality;
          Storage.setLocal('dl_video_quality', this.videoQuality);
          this._highlightQuality('dlVideoQualities', this.videoQuality);
          this._updateEstimate();
        });
      });

      // Download button
      $('#dlStartBtn')?.addEventListener('click', () => this._startDownload());

      // One-click downloader refresh — the fix for "only one low resolution is
      // available" when the bundled yt-dlp has gone stale.
      $('#dlUpdateYtdlpBtn')?.addEventListener('click', () => this._updateYtdlp());
    },

    open(song) {
      this.song = song;
      const modal = $('#downloadOptionsModal');
      if (!modal) return;

      // Populate song title
      const titleEl = $('#dlSongTitle');
      if (titleEl) titleEl.textContent = song.title || 'Unknown Track';

      // Reset any prior availability gating, then probe this track's real
      // resolutions so we only offer qualities that actually exist.
      this._resetVideoAvailability();
      this._loadAvailableQualities(song);

      // Restore saved format
      this.setFormat(this.format, true);

      modal.style.display = '';
    },

    // Clears the "only show available" gating back to the full ladder. Called on
    // every open so a low-res track doesn't leave buttons disabled for the next one.
    _resetVideoAvailability() {
      this._availToken = (this._availToken || 0) + 1;
      const grid = $('#dlVideoQualities');
      if (!grid) return;
      grid.querySelectorAll('.dl-quality-option').forEach(btn => {
        btn.disabled = false;
        btn.classList.remove('dl-q-unavailable');
        btn.removeAttribute('title');
      });
      const note = $('#dlVideoNote');
      if (note) { note.textContent = ''; note.style.display = 'none'; }
      const upd = $('#dlUpdateYtdlpBtn');
      if (upd) { upd.style.display = 'none'; upd.disabled = false; upd.classList.remove('updating'); }
    },

    // Fetches the track's real downloadable heights and disables any quality button
    // above the ceiling, auto-selecting the closest available rung. Fail-open: on a
    // network/metadata hiccup every option stays enabled.
    async _loadAvailableQualities(song) {
      if (!song || !song.id || !/^[a-zA-Z0-9_-]{11}$/.test(song.id)) return;
      const token = this._availToken;
      let data;
      try {
        const r = await fetch(`/api/formats/${encodeURIComponent(song.id)}`, { cache: 'no-store' });
        if (!r.ok) return;
        data = await r.json();
      } catch (e) {
        return;
      }
      // A newer open() superseded this probe, or we couldn't tell — leave as-is.
      if (token !== this._availToken) return;
      if (!data || data.hasVideo === null || !data.maxHeight) return;

      const max = data.maxHeight;
      const grid = $('#dlVideoQualities');
      if (!grid) return;

      const buttons = [...grid.querySelectorAll('.dl-quality-option')];
      let firstEnabled = null;
      buttons.forEach(btn => {
        const q = parseInt(btn.dataset.quality, 10);
        const available = q <= max;
        btn.disabled = !available;
        btn.classList.toggle('dl-q-unavailable', !available);
        if (!available) {
          btn.title = `Not available for this track (best is ${max}p)`;
        } else {
          btn.removeAttribute('title');
          if (firstEnabled === null) firstEnabled = btn;
        }
      });

      // If the saved pick is now unavailable, drop to the highest that fits.
      if (parseInt(this.videoQuality, 10) > max) {
        const enabled = buttons.filter(b => !b.disabled);
        const best = enabled.length ? enabled[enabled.length - 1] : null;
        if (best) {
          this.videoQuality = best.dataset.quality;
          this._highlightQuality('dlVideoQualities', this.videoQuality);
          this._updateEstimate();
        }
      }

      const note = $('#dlVideoNote');
      const updBtn = $('#dlUpdateYtdlpBtn');
      if (note) {
        if (max <= 480) {
          // A video that plays in HD/4K on YouTube but reports only ≤480p here
          // almost always means the bundled yt-dlp is too old to extract YouTube's
          // current DASH streams. Offer to fix it in one click instead of sending
          // the user to a terminal — the update applies live, no restart needed.
          note.textContent = `ℹ️ Only ${max}p is available right now. This usually means the downloader is out of date — update it to unlock 720p/1080p/4K.`;
          note.style.display = '';
          if (updBtn) updBtn.style.display = '';
        } else if (max < 2160) {
          // Genuinely not a 4K upload — just say what the ceiling is.
          note.textContent = `ℹ️ This track's best is ${max}p — higher options are unavailable.`;
          note.style.display = '';
          if (updBtn) updBtn.style.display = 'none';
        } else {
          note.textContent = '';
          note.style.display = 'none';
          if (updBtn) updBtn.style.display = 'none';
        }
      }
    },

    // Updates the yt-dlp binary in place via the server, then re-probes the track
    // so the higher resolution rungs light up immediately. This is the one-click
    // remedy for "every option downloads the same one low-res file".
    async _updateYtdlp() {
      const btn = $('#dlUpdateYtdlpBtn');
      const label = $('#dlUpdateYtdlpLabel');
      const song = this.song;
      if (btn && btn.disabled) return;
      if (btn) { btn.disabled = true; btn.classList.add('updating'); }
      if (label) label.textContent = 'Updating downloader…';
      toast('⏳ Updating the downloader — this can take a moment…');
      try {
        const r = await fetch('/api/update-ytdlp', { method: 'POST' });
        const data = await r.json().catch(() => ({}));
        if (r.ok && data && data.ok) {
          toast(`✅ Downloader updated${data.to ? ' to ' + data.to : ''}. Re-checking available resolutions…`);
          // The server cleared its formats cache on update; re-probe the same
          // track so any now-available rungs enable without reopening the modal.
          if (song && this.song && song.id === this.song.id) {
            this._resetVideoAvailability();
            await this._loadAvailableQualities(song);
          }
        } else {
          const msg = (data && data.error) ? String(data.error) : 'Update failed';
          toast(`⚠️ Couldn't update automatically: ${msg.slice(0, 70)}. As a fallback, run "yt-dlp -U" and restart MusicFlow.`);
        }
      } catch (e) {
        toast('⚠️ Update request failed — check your connection and try again.');
      } finally {
        if (btn) { btn.disabled = false; btn.classList.remove('updating'); }
        if (label) label.textContent = 'Update downloader & re-check';
      }
    },

    close() {
      const modal = $('#downloadOptionsModal');
      if (modal) modal.style.display = 'none';
      this.song = null;
    },

    setFormat(fmt, skipSave) {
      this.format = fmt;
      if (!skipSave) Storage.setLocal('dl_format', fmt);

      const toggle = $('#dlFormatToggle');
      if (toggle) {
        toggle.setAttribute('data-active', fmt);
        toggle.querySelectorAll('.dl-format-btn').forEach(b => {
          b.classList.toggle('active', b.dataset.format === fmt);
        });
      }

      const audioGrid = $('#dlAudioQualities');
      const videoGrid = $('#dlVideoQualities');
      if (audioGrid) audioGrid.style.display = fmt === 'audio' ? '' : 'none';
      if (videoGrid) videoGrid.style.display = fmt === 'video' ? '' : 'none';

      // Highlight saved quality
      if (fmt === 'audio') {
        this._highlightQuality('dlAudioQualities', this.audioQuality);
      } else {
        this._highlightQuality('dlVideoQualities', this.videoQuality);
      }

      // Update the download button text
      const startBtn = $('#dlStartBtn');
      if (startBtn) {
        const span = startBtn.querySelector('span');
        if (span) span.textContent = fmt === 'audio' ? 'Download MP3' : 'Download MP4';
      }

      this._updateEstimate();
    },

    _highlightQuality(gridId, quality) {
      const grid = $('#' + gridId);
      if (!grid) return;
      grid.querySelectorAll('.dl-quality-option').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.quality === quality);
      });
    },

    _updateEstimate() {
      const el = $('#dlEstimateText');
      if (!el) return;

      const dur = (this.song && this.song.duration) ? this.song.duration : 240;
      const minutes = dur / 60;
      let sizeMB;

      if (this.format === 'audio') {
        const kbps = parseInt(this.audioQuality) || 192;
        sizeMB = (kbps * minutes * 60) / 8 / 1024;
      } else {
        // Rough video size estimates based on quality
        const videoRates = { '360': 1.5, '480': 2.5, '720': 5, '1080': 8, '1440': 16, '2160': 35 };
        const mbPerMin = videoRates[this.videoQuality] || 8;
        sizeMB = mbPerMin * minutes;
      }

      if (sizeMB < 1) {
        el.textContent = `Estimated size: ~${Math.round(sizeMB * 1024)} KB`;
      } else {
        el.textContent = `Estimated size: ~${sizeMB.toFixed(sizeMB < 10 ? 1 : 0)} MB`;
      }
    },

    async _startDownload() {
      if (!this.song) return;
      const song = this.song;
      const format = this.format;
      const quality = format === 'audio' ? this.audioQuality : this.videoQuality;

      // A very common cause of "I picked MP4 but got MP3" is that the MusicFlow
      // server process is still the OLD build that predates video support — a
      // browser refresh does not restart it. Detect that here (the current server
      // advertises videoDownload:true on /api/health) and tell the user to restart
      // instead of silently handing them an audio file.
      if (format === 'video') {
        const ok = await serverSupportsVideo();
        if (ok === false) {
          toast('⚠️ Please fully restart MusicFlow — the running app is an older version that only makes MP3. Close it completely and reopen (or run restart-musicflow).');
          return;
        }
      }

      this.close();
      downloadSong(song, false, format, quality);
    },
  };

  // Cached probe of the running server's capabilities. Returns true if it can do
  // video, false if it's an old server, null if we couldn't tell (fail-open: we
  // then attempt the download rather than block a working setup).
  let _videoCapCache;
  async function serverSupportsVideo() {
    if (_videoCapCache !== undefined) return _videoCapCache;
    try {
      const r = await fetch('/api/health', { cache: 'no-store' });
      if (!r.ok) { _videoCapCache = null; return null; }
      const data = await r.json();
      _videoCapCache = data && data.videoDownload === true ? true : false;
    } catch (e) {
      _videoCapCache = null;
    }
    return _videoCapCache;
  }

  /* ================================================================
     PLAYLIST BATCH DOWNLOAD (ZIP)
     ================================================================ */
  // Transcoding a whole playlist takes minutes, which is far too long to hold a
  // request open, so the server runs it as a job and we poll for progress.
  const PLAYLIST_DL_POLL_MS = 1500;
  const PLAYLIST_DL_MAX_TRACKS = 50;   // must match MAX_PLAYLIST_TRACKS server-side

  let playlistDlJobId = null;
  let playlistDlTimer = null;
  let playlistDlName = 'Playlist';
  let playlistDlSaved = false;

  // Only real YouTube ids can be transcoded server-side. Local imports are
  // already on the user's disk and cloud tracks have no downloadable source.
  function isDownloadableTrack(s) {
    return !!(s && typeof s.id === 'string' && !s.isLocal && !s.isCloud && (/^[a-zA-Z0-9_-]{11}$/.test(s.id) || /^sv_[a-zA-Z0-9_-]{4,24}$/.test(s.id)));
  }

  function setPlaylistDlProgress(percent, statusText) {
    const fill = $('#playlistDlFill');
    const pct = $('#playlistDlPercent');
    const status = $('#playlistDlStatus');
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    if (fill) fill.style.width = clamped + '%';
    if (pct) pct.textContent = clamped + '%';
    if (status && statusText) status.textContent = statusText;
  }

  function stopPlaylistDlPolling() {
    if (playlistDlTimer) {
      clearInterval(playlistDlTimer);
      playlistDlTimer = null;
    }
  }

  function hidePlaylistDlModal() {
    const modal = $('#playlistDlModal');
    if (modal) modal.style.display = 'none';
  }

  async function startPlaylistDownload() {
    const pl = playlists.find(p => p.id === currentPlaylistId);
    if (!pl) { toast('Open a playlist first'); return; }

    // A job already running: just reopen the progress view instead of starting
    // a second one the server would reject anyway.
    if (playlistDlJobId) {
      const modal = $('#playlistDlModal');
      if (modal) modal.style.display = '';
      return;
    }

    if (!pl.songs || !pl.songs.length) { toast('This playlist is empty'); return; }

    const all = pl.songs.slice();
    const eligible = all.filter(isDownloadableTrack);
    const skipped = all.length - eligible.length;

    if (!eligible.length) {
      toast('Nothing here can be downloaded — local files are already saved, and cloud tracks have no download source.');
      return;
    }

    const tracks = eligible.slice(0, PLAYLIST_DL_MAX_TRACKS);
    const overflow = eligible.length - tracks.length;

    // Tell the user up front what will not be in the zip, rather than letting
    // them discover a short archive afterwards.
    const notes = [];
    if (skipped) notes.push(`${skipped} track${skipped > 1 ? 's' : ''} skipped (local or cloud)`);
    if (overflow) notes.push(`limited to the first ${PLAYLIST_DL_MAX_TRACKS} tracks, ${overflow} left out`);

    playlistDlName = pl.name || 'Playlist';
    playlistDlSaved = false;

    const modal = $('#playlistDlModal');
    const failedBox = $('#playlistDlFailed');
    const saveBtn = $('#playlistDlSaveBtn');
    const cancelBtn = $('#playlistDlCancelBtn');
    const noteEl = $('#playlistDlNote');
    const currentEl = $('#playlistDlCurrent');

    if (failedBox) { failedBox.style.display = 'none'; failedBox.innerHTML = ''; }
    if (saveBtn) saveBtn.style.display = 'none';
    if (cancelBtn) { cancelBtn.style.display = ''; cancelBtn.disabled = false; cancelBtn.textContent = 'Cancel download'; }
    if (currentEl) currentEl.textContent = '';
    if (noteEl) {
      noteEl.textContent = notes.length ? `Note: ${notes.join('; ')}.` : '';
      noteEl.style.display = notes.length ? '' : 'none';
    }
    const subtitle = $('#playlistDlSubtitle');
    if (subtitle) {
      subtitle.textContent = `Converting ${tracks.length} track${tracks.length > 1 ? 's' : ''} to MP3, then bundling them into one zip file. This can take a few minutes.`;
    }
    setPlaylistDlProgress(0, 'Starting…');
    if (modal) modal.style.display = '';

    try {
      const res = await fetch('/api/playlist-download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: playlistDlName,
          tracks: tracks.map(s => ({ id: s.id, title: s.title || s.id })),
        }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        // 409 means another playlist job owns the conversion slots.
        throw new Error(data.error || `Server responded ${res.status}`);
      }

      playlistDlJobId = data.jobId;
      setPlaylistDlProgress(2, `0 of ${data.total} tracks converted`);
      stopPlaylistDlPolling();
      playlistDlTimer = setInterval(pollPlaylistDownload, PLAYLIST_DL_POLL_MS);
      pollPlaylistDownload();
    } catch (err) {
      console.warn('[playlist download]', err);
      failPlaylistDownload(err.message || 'Could not start the download');
    }
  }

  function failPlaylistDownload(message) {
    stopPlaylistDlPolling();
    playlistDlJobId = null;
    const cancelBtn = $('#playlistDlCancelBtn');
    if (cancelBtn) { cancelBtn.textContent = 'Close'; cancelBtn.disabled = false; }
    setPlaylistDlProgress(0, 'Failed');
    const currentEl = $('#playlistDlCurrent');
    if (currentEl) currentEl.textContent = message;
    toast(`⚠️ ${message}`);
  }

  async function pollPlaylistDownload() {
    if (!playlistDlJobId) { stopPlaylistDlPolling(); return; }

    let data;
    try {
      const res = await fetch(`/api/playlist-download/${encodeURIComponent(playlistDlJobId)}`);
      if (res.status === 404) {
        // The job expired or the server restarted mid-run.
        failPlaylistDownload('The download job expired. Please try again.');
        return;
      }
      data = await res.json();
    } catch (err) {
      // A single failed poll is usually a transient blip; keep polling and let
      // a real failure surface on a later tick.
      console.warn('[playlist download poll]', err);
      return;
    }

    const done = (data.completed || 0) + (data.failed || 0);
    const total = data.total || 1;
    const currentEl = $('#playlistDlCurrent');

    if (data.status === 'queued' || data.status === 'downloading') {
      // Converting is the long part, so it owns 0-90% of the bar and zipping
      // gets the rest. A bar that sat at 100% while still working would read
      // as frozen.
      setPlaylistDlProgress((done / total) * 90, `${data.completed || 0} of ${total} tracks converted`);
      if (currentEl) currentEl.textContent = data.current ? `Now converting: ${data.current}` : '';
      renderPlaylistDlFailures(data);
      return;
    }

    if (data.status === 'zipping') {
      setPlaylistDlProgress(95, 'Building the zip file…');
      if (currentEl) currentEl.textContent = '';
      renderPlaylistDlFailures(data);
      return;
    }

    if (data.status === 'ready' || data.status === 'downloaded') {
      stopPlaylistDlPolling();
      setPlaylistDlProgress(100, 'Ready');
      renderPlaylistDlFailures(data);
      const mb = data.size ? (data.size / (1024 * 1024)).toFixed(1) : null;
      if (currentEl) {
        currentEl.textContent = `${data.completed} track${data.completed > 1 ? 's' : ''} bundled${mb ? ` — ${mb} MB` : ''}.`;
      }
      const cancelBtn = $('#playlistDlCancelBtn');
      if (cancelBtn) cancelBtn.textContent = 'Close';
      const saveBtn = $('#playlistDlSaveBtn');
      if (saveBtn) saveBtn.style.display = '';

      // Auto-save once, with the button left visible as a manual fallback in
      // case the browser declines a download this far from the original click.
      if (!playlistDlSaved) {
        playlistDlSaved = true;
        savePlaylistZip();
      }
      return;
    }

    if (data.status === 'cancelled') {
      stopPlaylistDlPolling();
      playlistDlJobId = null;
      hidePlaylistDlModal();
      toast('Download cancelled');
      return;
    }

    if (data.status === 'error') {
      failPlaylistDownload(data.error || 'The download failed');
      return;
    }
  }

  function renderPlaylistDlFailures(data) {
    const box = $('#playlistDlFailed');
    if (!box) return;
    const failedCount = Math.max(0, Math.floor(Number(data.failed) || 0));
    if (!failedCount) { box.style.display = 'none'; box.innerHTML = ''; return; }
    const titles = (data.failedTitles || []).map(t => `<li>${esc(t)}</li>`).join('');
    const more = failedCount > (data.failedTitles || []).length
      ? `<li>and ${failedCount - (data.failedTitles || []).length} more</li>` : '';
    box.innerHTML = `<strong>${failedCount} track${failedCount > 1 ? 's' : ''} could not be downloaded</strong>` +
      `<ul>${titles}${more}</ul>` +
      `<span class="playlist-dl-failed-hint">The rest are still included in the zip.</span>`;
    box.style.display = '';
  }

  // Handed to the browser as a plain link rather than fetched into a blob: an
  // album-sized archive would otherwise sit in JS memory twice, and this way
  // the browser shows its own download progress and handles the save natively.
  function savePlaylistZip() {
    if (!playlistDlJobId) return;
    const a = document.createElement('a');
    a.href = `/api/playlist-download/${encodeURIComponent(playlistDlJobId)}/file`;
    a.download = `${safeDownloadName(playlistDlName)}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('✅ Saving your playlist zip…');
  }

  async function cancelOrClosePlaylistDownload() {
    const jobId = playlistDlJobId;
    stopPlaylistDlPolling();

    // Once the archive exists, this button is just "Close" — cancelling would
    // delete the file the user is in the middle of saving.
    const isFinished = $('#playlistDlSaveBtn') && $('#playlistDlSaveBtn').style.display !== 'none';
    if (isFinished || !jobId) {
      playlistDlJobId = null;
      hidePlaylistDlModal();
      return;
    }

    playlistDlJobId = null;
    hidePlaylistDlModal();
    toast('Cancelling download…');
    try {
      await fetch(`/api/playlist-download/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' });
    } catch (err) {
      // The job aborts on its own when the server notices; nothing to do.
      console.warn('[playlist download cancel]', err);
    }
  }

  /* ================================================================
     MOBILE SIDEBAR
     ================================================================ */
  function toggleMobileSidebar() {
    const sidebar = $('#sidebar');
    sidebar.classList.toggle('open');
    let overlay = $('.sidebar-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'sidebar-overlay';
      document.body.appendChild(overlay);
      overlay.addEventListener('click', closeMobileSidebar);
    }
    overlay.classList.toggle('active', sidebar.classList.contains('open'));
  }

  function closeMobileSidebar() {
    $('#sidebar').classList.remove('open');
    const overlay = $('.sidebar-overlay');
    if (overlay) overlay.classList.remove('active');
  }

  /* ================================================================
     MOBILE PLAYER SHEET
     Below 640px the stylesheet hides .np-right-controls, #shuffleBtn,
     #repeatBtn and .np-like-btn, which left Lyrics, Sleep Timer, EQ,
     Share, Download, Quality, Mute, Volume, Shuffle, Repeat and Like
     completely unreachable on a phone. This sheet delegates to the same
     handlers the desktop buttons use — no duplicated logic, so the two
     paths can't drift apart.
     ================================================================ */
  const MOBILE_SHEET_ACTIONS = [
    ['#mobileLikeBtn', () => { if (currentSong) toggleLike(currentSong); }, { keepOpen: true }],
    ['#mobileDislikeBtn', () => { if (currentSong) toggleDislike(currentSong); }, { keepOpen: true }],
    ['#mobileShuffleBtn', () => toggleShuffle(), { keepOpen: true }],
    ['#mobileRepeatBtn', () => toggleRepeat(), { keepOpen: true }],
    ['#mobileLyricsBtn', () => toggleLyrics()],
    ['#mobileSleepBtn', () => SleepTimerManager.openModal()],
    ['#mobileEqBtn', () => EqualizerManager.openModal()],
    ['#mobileShareBtn', () => shareSong()],
    ['#mobileDownloadBtn', () => { if (currentSong) downloadSong(currentSong); }],
    ['#mobileQualityBtn', () => $('#qualityBtn')?.click(), { keepOpen: true }],
  ];

  function isMobileSheetOpen() {
    return !!$('#mobileSheetOverlay')?.classList.contains('active');
  }

  function openMobileSheet() {
    const ov = $('#mobileSheetOverlay');
    if (!ov) return;
    ov.style.display = '';
    ov.classList.add('active');
    $('#npMoreBtn')?.setAttribute('aria-expanded', 'true');
    reflectMobileSheetState();
  }

  function closeMobileSheet() {
    const ov = $('#mobileSheetOverlay');
    if (!ov) return;
    ov.classList.remove('active');
    ov.style.display = 'none';
    $('#npMoreBtn')?.setAttribute('aria-expanded', 'false');
  }

  function toggleMobileSheet() {
    if (isMobileSheetOpen()) closeMobileSheet(); else openMobileSheet();
  }

  // Keeps the sheet honest about what's currently on. Without this, opening it
  // after toggling shuffle from the keyboard showed shuffle as off.
  function reflectMobileSheetState() {
    if (!$('#mobileSheetOverlay')) return;

    const title = $('#mobileSheetTitle');
    // textContent, not innerHTML: titles come from search results and are untrusted.
    if (title) title.textContent = currentSong ? (currentSong.title || 'Now playing') : 'Player controls';

    $('#mobileShuffleBtn')?.classList.toggle('active', isShuffle);
    $('#mobileRepeatBtn')?.classList.toggle('active', repeatMode !== 'off');
    const rep = $('#mobileRepeatBtn')?.querySelector('span:last-child');
    if (rep) rep.textContent = repeatMode === 'one' ? 'Repeat 1' : repeatMode === 'all' ? 'Repeat All' : 'Repeat';

    $('#mobileLikeBtn')?.classList.toggle('active', !!currentSong && isLiked(currentSong.id));
    $('#mobileDislikeBtn')?.classList.toggle('active', !!currentSong && isDisliked(currentSong.id));
    $('#mobileLyricsBtn')?.classList.toggle('active', !!$('#lyricsPanel')?.classList.contains('open'));
    // SleepTimerManager shows #sleepBadge by writing style.display, it never adds
    // a class. Checking for a 'visible' class (as the queue badge uses) would be
    // dead code: the sleep button would never light up. Read what it writes.
    const sleepBadge = $('#sleepBadge');
    const sleepOn = !!sleepBadge && sleepBadge.style.display !== 'none';
    $('#mobileSleepBtn')?.classList.toggle('active', sleepOn);

    // Local and cloud tracks have no YouTube id, so share/download/lyrics can't work.
    const remoteOnly = !currentSong || currentSong.isLocal || currentSong.isCloud;
    ['#mobileShareBtn', '#mobileDownloadBtn'].forEach(sel => {
      const b = $(sel); if (b) b.disabled = remoteOnly;
    });
    ['#mobileLikeBtn', '#mobileDislikeBtn'].forEach(sel => { const b = $(sel); if (b) b.disabled = !currentSong; });

    setMobileMuteIcon(audioPlayer.muted);
    updateVolumeUI();
  }

  function setMobileMuteIcon(muted) {
    const btn = $('#mobileMuteBtn');
    if (!btn) return;
    btn.classList.toggle('active', !muted);
    btn.title = muted ? 'Unmute' : 'Mute';
  }

  // Unified Track Action Bottom Sheet (shared by song card ⋮ and fullscreen player ⋮)
  let _trackSheetSong = null;
  let _trackSheetCtx = {};

  function closeTrackActionSheet() {
    const ov = $('#trackActionSheetOverlay');
    if (!ov) return;
    ov.classList.remove('active');
    ov.style.display = 'none';
    _trackSheetSong = null;
    _trackSheetCtx = {};
  }

  function openTrackMenu(e, song, ctx = {}) {
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
    if (!song || !song.id) return;
    const ov = $('#trackActionSheetOverlay');
    if (!ov) return;
    _trackSheetSong = song;
    _trackSheetCtx = ctx || {};

    const art = $('#tasThumb');
    const titleEl = $('#tasTitle');
    const artistEl = $('#tasArtist');
    if (art) art.src = cardThumb(song);
    if (titleEl) titleEl.textContent = song.title || 'Unknown';
    if (artistEl) artistEl.textContent = song.channel || '';

    const likeBtn = $('#tasLikeBtn');
    const dislikeBtn = $('#tasDislikeBtn');
    const dlBtn = $('#tasDownloadBtn');
    const rmBtn = $('#tasRemovePlBtn');
    const liked = isLiked(song.id);
    const disliked = isDisliked(song.id);
    if (likeBtn) {
      likeBtn.classList.toggle('active', liked);
      const lbl = likeBtn.querySelector('.tas-label');
      if (lbl) lbl.textContent = liked ? 'Remove from Liked Songs' : 'Like Song';
    }
    if (dislikeBtn) {
      dislikeBtn.classList.toggle('active', disliked);
      const lbl = dislikeBtn.querySelector('.tas-label');
      if (lbl) lbl.textContent = disliked ? 'Remove Not Interested' : 'Dislike / Not Interested';
    }
    if (dlBtn) dlBtn.style.display = (song.isCloud || song.isLocal) ? 'none' : '';
    if (rmBtn) rmBtn.style.display = ctx.removable ? '' : 'none';

    ov.style.display = '';
    ov.classList.add('active');
  }

  function bindTrackActionSheet() {
    const ov = $('#trackActionSheetOverlay');
    if (!ov || ov._mfBound) return;
    ov._mfBound = true;
    ov.addEventListener('click', (e) => {
      if (e.target === ov) closeTrackActionSheet();
    });
    $('#tasCloseBtn')?.addEventListener('click', closeTrackActionSheet);
    $('#tasList')?.addEventListener('click', (e) => {
      const btn = e.target.closest && e.target.closest('.tas-item');
      if (!btn || !_trackSheetSong) return;
      const song = _trackSheetSong;
      const ctx = _trackSheetCtx;
      const act = btn.dataset.tasAction;
      closeTrackActionSheet();
      if (act === 'like') toggleLike(song);
      else if (act === 'dislike') toggleDislike(song);
      else if (act === 'download') downloadSong(song);
      else if (act === 'playnext') playNextInQueue(song);
      else if (act === 'addpl') openAddToPlaylist(song);
      else if (act === 'queue') addToQueue(song);
      else if (act === 'radio') SongRadioManager.startFromSong(song);
      else if (act === 'removepl' && typeof ctx.index === 'number') removeSongFromPlaylist(ctx.index, song);
    });
  }

  function bindMobileSheet() {
    bindTrackActionSheet();
    $('#npMoreBtn')?.addEventListener('click', toggleMobileSheet);
    $('#mobileSheetCloseBtn')?.addEventListener('click', closeMobileSheet);
    // Tap the backdrop to dismiss, but only the backdrop — a tap that lands on
    // the sheet itself must not close it.
    $('#mobileSheetOverlay')?.addEventListener('click', (e) => {
      if (e.target === $('#mobileSheetOverlay')) closeMobileSheet();
    });

    MOBILE_SHEET_ACTIONS.forEach(([sel, fn, opts]) => {
      $(sel)?.addEventListener('click', () => {
        fn();
        // Toggles stay open so several can be flipped in one visit; anything
        // that opens a panel or modal closes the sheet so it isn't buried.
        if (opts && opts.keepOpen) reflectMobileSheetState();
        else closeMobileSheet();
      });
    });

    $('#mobileMuteBtn')?.addEventListener('click', () => { toggleMute(); setMobileMuteIcon(audioPlayer.muted); });

    // 'input' not 'change': change only fires on release, so the volume
    // wouldn't follow the finger.
    $('#mobileVolumeRange')?.addEventListener('input', (e) => {
      const pct = Number(e.target.value);
      setVolume((Number.isFinite(pct) ? pct : 80) / 100);
      setMobileMuteIcon(audioPlayer.muted);
    });
  }

  /* ================================================================
     KEYBOARD SHORTCUT HELP
     ================================================================ */
  function isShortcutHelpOpen() {
    return !!$('#shortcutHelpOverlay')?.classList.contains('active');
  }

  function toggleShortcutHelp(force) {
    const ov = $('#shortcutHelpOverlay');
    if (!ov) return;
    const show = force === undefined ? !isShortcutHelpOpen() : !!force;
    ov.classList.toggle('active', show);
    ov.style.display = show ? '' : 'none';
  }

  function bindShortcutHelp() {
    $('#shortcutHelpCloseBtn')?.addEventListener('click', () => toggleShortcutHelp(false));
    $('#shortcutHelpOverlay')?.addEventListener('click', (e) => {
      if (e.target === $('#shortcutHelpOverlay')) toggleShortcutHelp(false);
    });
    $('#shortcutsBtn')?.addEventListener('click', () => {
      // The button lives inside Settings; leaving Settings open would bury the
      // list the user just asked for behind the modal backdrop.
      if ($('#settingsModal')) $('#settingsModal').style.display = 'none';
      toggleShortcutHelp(true);
    });
  }

  /* Escape used to do nothing, so a modal opened on a device without a visible
     close button was a dead end. Closes exactly one layer per press, topmost
     first, matching what the user sees stacked on screen. */
  function closeTopmostOverlay() {
    // Help sits above .modal-overlay (it's reachable from inside Settings), so
    // it has to be checked first or Escape would close Settings underneath it.
    if (isShortcutHelpOpen()) { toggleShortcutHelp(false); return true; }

    const tasOv = $('#trackActionSheetOverlay');
    if (tasOv && tasOv.classList.contains('active')) { closeTrackActionSheet(); return true; }

    const speedPopup = $('#speedPopup');
    if (speedPopup && speedPopup.style.display === 'flex') { speedPopup.style.display = 'none'; return true; }

    const rubyModal = $('#rubyVoiceModal');
    if (rubyModal && (rubyModal.classList.contains('active') || rubyModal.classList.contains('open') || rubyModal.style.display === 'flex')) {
      if (typeof RubyVoiceUI !== 'undefined' && RubyVoiceUI.close) RubyVoiceUI.close();
      else {
        rubyModal.classList.remove('active');
        rubyModal.style.display = 'none';
      }
      return true;
    }

    const openModal = Array.from(document.querySelectorAll('.modal-overlay'))
      .find(m => m.style.display !== 'none');
    if (openModal) {
      if (openModal.id === 'batchImportModal') { closeBatchImport(); return true; }
      openModal.style.display = 'none';
      return true;
    }

    const sfp = $('#spotifyFullscreenPlayer');
    if (sfp && (sfp.classList.contains('active') || sfp.classList.contains('open'))) {
      if (typeof SpotifyMobileController !== 'undefined' && SpotifyMobileController.closeFullscreen) SpotifyMobileController.closeFullscreen();
      else sfp.classList.remove('active', 'open');
      return true;
    }

    if (isMobileSheetOpen()) { closeMobileSheet(); return true; }

    const sugg = $('#searchSuggestions');
    if (sugg && sugg.classList.contains('active')) { sugg.classList.remove('active'); sugg.innerHTML = ''; return true; }

    if ($('#lyricsPanel')?.classList.contains('open')) { toggleLyrics(); return true; }
    if ($('#queueSidebar')?.classList.contains('open')) { toggleQueue(); return true; }
    if ($('#sidebar')?.classList.contains('open')) { closeMobileSidebar(); return true; }

    return false;
  }

  /* ================================================================
     KEYBOARD SHORTCUTS & GLOBAL HOTKEYS
     ================================================================ */
  function onKeyboard(e) {
    // Browser and OS chords must keep working: without this, Ctrl+D bookmarked
    // *and* downloaded, Ctrl+F opened Pomodoro instead of Find, Ctrl+L hit the
    // address bar and toggled lyrics, Ctrl+P printed and toggled PiP.
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    // SELECT and contenteditable were missing from the guard, so arrow keys used
    // to change the theme dropdown *and* the volume at the same time.
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;

    switch (e.key) {
      case ' ': e.preventDefault(); togglePlayPause(); break;
      case 'ArrowRight': {
        e.preventDefault();
        const d = getEffectiveDuration();
        if (d > 0) {
          const target = Math.min(d - 0.2, (audioPlayer.currentTime || 0) + 5);
          pendingSeekTarget = target;
          pendingSeekExpiry = Date.now() + 2500;
          try { audioPlayer.currentTime = target; } catch (err) {}
          npCurrentTime.textContent = fmtTime(target);
          const p = Math.max(0, Math.min(100, (target / d) * 100));
          npProgressFill.style.width = p + '%';
          npProgressThumb.style.left = p + '%';
        }
        break;
      }
      case 'ArrowLeft': {
        e.preventDefault();
        const d = getEffectiveDuration();
        const target = Math.max(0, (audioPlayer.currentTime || 0) - 5);
        pendingSeekTarget = target;
        pendingSeekExpiry = Date.now() + 2500;
        try { audioPlayer.currentTime = target; } catch (err) {}
        npCurrentTime.textContent = fmtTime(target);
        if (d > 0) {
          const p = Math.max(0, Math.min(100, (target / d) * 100));
          npProgressFill.style.width = p + '%';
          npProgressThumb.style.left = p + '%';
        }
        break;
      }
      case 'ArrowUp': e.preventDefault(); setVolume(volume + 0.05); break;
      case 'ArrowDown': e.preventDefault(); setVolume(volume - 0.05); break;
      case 'm': case 'M': toggleMute(); break;
      case 'n': case 'N': playNext(); break;
      case 'b': case 'B': playPrev(); break;
      case 's': case 'S': toggleShuffle(); break;
      case 'r': case 'R': toggleRepeat(); break;
      case 'p': case 'P':
        if (e.shiftKey) playPrev();
        else CanvasPiPManager.toggle();
        break;
      case 'f': case 'F': PomodoroManager.openModal(); break;
      case 'q': case 'Q': toggleQueue(); break;
      case 'l': case 'L': toggleLyrics(); break;
      case 'h': case 'H': if (currentSong) toggleLike(currentSong); break;
      case 'j': case 'J': if (currentSong) toggleDislike(currentSong); break;
      case 'd': case 'D': if (currentSong) downloadSong(currentSong); break;
      case '/': e.preventDefault(); navigateTo('search'); searchInput?.focus(); break;
      case '?': e.preventDefault(); toggleShortcutHelp(); break;
      case 'Escape': closeTopmostOverlay(); break;
    }
  }

  /* ================================================================
     APPLE FLOATING TRANSPARENT DYNAMIC ORB CONTROLLER
     ================================================================ */
  const AppleOrbController = {
    orb: null,
    core: null,
    capsule: null,
    art: null,
    capsuleArt: null,
    capsuleTitle: null,
    capsuleArtist: null,
    capsuleFill: null,
    orbPlayIcon: null,
    orbPauseIcon: null,
    isExpanded: false,
    isDragging: false,
    hasDragged: false,
    startX: 0,
    startY: 0,
    initialX: 0,
    initialY: 0,

    init() {
      this.orb = $('#appleFloatingOrb');
      if (!this.orb) return;

      this.core = $('#orbCircleCore');
      this.capsule = $('#orbExpandedCapsule');
      this.art = $('#orbArt');
      this.capsuleArt = $('#capsuleArt');
      this.capsuleTitle = $('#capsuleTitle');
      this.capsuleArtist = $('#capsuleArtist');
      this.capsuleFill = $('#capsuleProgressFill');
      this.orbPlayIcon = $('.orb-play-icon');
      this.orbPauseIcon = $('.orb-pause-icon');

      const orbSetting = Storage.get('orb', 'show');
      this.orb.style.display = orbSetting === 'hide' ? 'none' : '';

      // Dragging logic with touch & pointer support
      this.core.addEventListener('pointerdown', (e) => this.onDragStart(e));
      window.addEventListener('pointermove', (e) => this.onDragMove(e));
      window.addEventListener('pointerup', (e) => this.onDragEnd(e));

      // Expand & Collapse
      this.core.addEventListener('click', (e) => {
        if (this.hasDragged) {
          this.hasDragged = false;
          return;
        }
        this.toggleExpand();
      });

      $('#orbCloseBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.collapse();
      });

      $('#orbPlayPauseBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        togglePlayPause();
      });

      $('#orbNextBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        playNext();
      });

      $('#orbPrevBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        playPrev();
      });

      // Quick Switch instant hit
      $('#orbQuickSwitchBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.quickSwitch();
      });

      // PiP & Focus buttons in capsule
      $('#orbPipBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        CanvasPiPManager.toggle();
      });

      $('#orbFocusBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        PomodoroManager.openModal();
      });

      // Seek progress in capsule
      $('#capsuleProgressBar')?.addEventListener('click', (e) => {
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        if (!rect.width) return;
        const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const d = getEffectiveDuration();
        if (d > 0) {
          const target = Math.max(0, Math.min(d - 0.2, pct * d));
          pendingSeekTarget = target;
          pendingSeekExpiry = Date.now() + 2500;
          try { audioPlayer.currentTime = target; } catch (err) {}
          npCurrentTime.textContent = fmtTime(target);
          const p = Math.max(0, Math.min(100, (target / d) * 100));
          npProgressFill.style.width = p + '%';
          npProgressThumb.style.left = p + '%';
        }
      });

      // Restore saved orb position
      const savedPos = Storage.get('orb_pos', null);
      if (savedPos && savedPos.x !== undefined && savedPos.y !== undefined) {
        this.orb.style.left = savedPos.x + 'px';
        this.orb.style.top = savedPos.y + 'px';
        this.orb.style.bottom = 'auto';
        this.orb.style.right = 'auto';
      }
    },

    onDragStart(e) {
      if (this.isExpanded) return;
      this.isDragging = true;
      this.hasDragged = false;
      this.startX = e.clientX;
      this.startY = e.clientY;
      const rect = this.orb.getBoundingClientRect();
      this.initialX = rect.left;
      this.initialY = rect.top;
    },

    onDragMove(e) {
      if (!this.isDragging) return;
      const dx = e.clientX - this.startX;
      const dy = e.clientY - this.startY;
      if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
        this.hasDragged = true;
      }
      const newX = Math.max(10, Math.min(window.innerWidth - 74, this.initialX + dx));
      const newY = Math.max(10, Math.min(window.innerHeight - 150, this.initialY + dy));
      this.orb.style.left = newX + 'px';
      this.orb.style.top = newY + 'px';
      this.orb.style.bottom = 'auto';
      this.orb.style.right = 'auto';
    },

    onDragEnd(e) {
      if (!this.isDragging) return;
      this.isDragging = false;
      if (this.hasDragged) {
        const rect = this.orb.getBoundingClientRect();
        const snapLeft = rect.left < window.innerWidth / 2 ? 20 : window.innerWidth - 84;
        this.orb.style.transition = 'left 0.3s cubic-bezier(0.34, 1.56, 0.64, 1)';
        this.orb.style.left = snapLeft + 'px';
        setTimeout(() => {
          this.orb.style.transition = '';
          Storage.set('orb_pos', { x: snapLeft, y: rect.top });
        }, 300);
      }
    },

    toggleExpand() {
      this.isExpanded ? this.collapse() : this.expand();
    },

    expand() {
      this.isExpanded = true;
      if (this.capsule) this.capsule.style.display = 'block';
      if (this.core) this.core.style.display = 'none';
    },

    collapse() {
      this.isExpanded = false;
      if (this.capsule) this.capsule.style.display = 'none';
      if (this.core) this.core.style.display = 'flex';
    },

    updateSong(song, playing) {
      if (!song) return;
      const artwork = thumb(song);
      if (this.art) this.art.src = artwork;
      if (this.capsuleArt) this.capsuleArt.src = artwork;
      if (this.capsuleTitle) this.capsuleTitle.textContent = song.title || 'MusicFlow';
      if (this.capsuleArtist) this.capsuleArtist.textContent = song.channel || 'Now Playing';
      this.setPlaying(playing);
    },

    setPlaying(playing) {
      if (this.orb) this.orb.classList.toggle('playing', playing);
      if (this.orbPlayIcon) this.orbPlayIcon.style.display = playing ? 'none' : '';
      if (this.orbPauseIcon) this.orbPauseIcon.style.display = playing ? '' : 'none';
    },

    updateProgress(currentTime, duration) {
      if (duration > 0 && this.capsuleFill) {
        const pct = (currentTime / duration) * 100;
        this.capsuleFill.style.width = pct + '%';
      }
    },

    async quickSwitch() {
      toast('⚡ Instant Switch: Finding next track...');
      if (queue.length > currentIndex + 1) {
        playNext();
        return;
      }
      try {
        const res = await fetch(`/api/recommendations?seedQueries=${encodeURIComponent(currentSong?.title || 'trending hits')}`);
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data) && data.length > 0) {
            const nextSong = data[Math.floor(Math.random() * Math.min(6, data.length))];
            playSong(nextSong);
            return;
          }
        }
      } catch {}
      playNext();
    }
  };

  /* ================================================================
     ALWAYS-ON-TOP PICTURE-IN-PICTURE (PiP) MINI PLAYER
     ================================================================ */
  const CanvasPiPManager = {
    video: null,
    canvas: null,
    ctx: null,
    animId: null,
    cachedThumbImg: new Image(),

    init() {
      this.video = $('#pipVideo');
      this.canvas = $('#pipCanvas');
      if (!this.canvas || !this.video) return;

      this.ctx = this.canvas.getContext('2d');
      this.cachedThumbImg.crossOrigin = 'anonymous';

      // PiP Action Buttons
      $('#pipBtn')?.addEventListener('click', () => this.toggle());
      $('#pipBtnTop')?.addEventListener('click', () => this.toggle());
      $('#focusLaunchPipBtn')?.addEventListener('click', () => this.toggle());
      $('#settingLaunchPipBtn')?.addEventListener('click', () => this.toggle());

      this.video.addEventListener('leavepictureinpicture', () => {
        this.stopRenderLoop();
        $('#pipBtn')?.classList.remove('active');
        $('#pipBtnTop')?.classList.remove('active');
      });

      this.video.addEventListener('enterpictureinpicture', () => {
        this.startRenderLoop();
        $('#pipBtn')?.classList.add('active');
        $('#pipBtnTop')?.classList.add('active');
      });
    },

    async toggle() {
      if (document.pictureInPictureElement) {
        try {
          await document.exitPictureInPicture();
          toast('Picture-in-Picture Mini closed');
        } catch {}
        return;
      }

      if (!('pictureInPictureEnabled' in document)) {
        toast('⚠️ Picture-in-Picture is not supported in this browser');
        return;
      }

      try {
        this.drawFrame();
        const stream = this.canvas.captureStream(25);
        this.video.srcObject = stream;
        await this.video.play();
        await this.video.requestPictureInPicture();
        toast('🖼️ Always-On-Top Mini-Player active!');
      } catch (err) {
        console.warn('PiP launch error:', err);
        toast('⚠️ Could not open PiP: ' + (err.message || 'Check browser permissions'));
      }
    },

    startRenderLoop() {
      if (this.animId) cancelAnimationFrame(this.animId);
      if (document.hidden || !isPlaying) { this.drawFrame(); return; }
      const lowEnd = document.documentElement.classList.contains('low-end-mode');
      let lastDraw = 0;
      const loop = (ts) => {
        if (!document.pictureInPictureElement || document.hidden || !isPlaying) {
          this.animId = null;
          return;
        }
        if (!lowEnd || ts - lastDraw >= 33) {
          lastDraw = ts;
          this.drawFrame();
        }
        this.animId = requestAnimationFrame(loop);
      };
      this.animId = requestAnimationFrame(loop);
    },

    stopRenderLoop() {
      if (this.animId) cancelAnimationFrame(this.animId);
      this.animId = null;
    },

    updateSong(song) {
      if (song) {
        this.cachedThumbImg.src = thumb(song);
        this.cachedThumbImg.onload = () => { if (document.pictureInPictureElement) this.drawFrame(); };
        if (document.pictureInPictureElement) this.drawFrame();
      }
    },

    drawFrame() {
      const ctx = this.ctx;
      if (!ctx || !this.canvas) return;
      const w = this.canvas.width;
      const h = this.canvas.height;
      const cs = getComputedStyle(document.documentElement);
      const poster = cs.getPropertyValue('--poster').trim() || '#1F3D2B';
      const ink = cs.getPropertyValue('--poster-ink').trim() || '#F3EBD8';
      const paper = '#FBF6E9';
      const borderInk = '#15130F';

      // Flat Neo-Brutalist solid poster background (zero gradient, zero blur)
      ctx.fillStyle = poster;
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = borderInk;
      ctx.lineWidth = 6;
      ctx.strokeRect(3, 3, w - 6, h - 6);

      // Artwork square sleeve with hard offset shadow
      const artSize = 152;
      const artX = 28;
      const artY = Math.round((h - artSize) / 2);
      ctx.fillStyle = borderInk;
      ctx.fillRect(artX + 6, artY + 6, artSize, artSize);
      ctx.fillStyle = paper;
      ctx.fillRect(artX, artY, artSize, artSize);

      if (this.cachedThumbImg.complete && this.cachedThumbImg.naturalWidth) {
        ctx.drawImage(this.cachedThumbImg, artX, artY, artSize, artSize);
      } else {
        ctx.fillStyle = borderInk;
        ctx.font = 'bold 56px Georgia, serif';
        ctx.fillText('♪', artX + 58, artY + 96);
      }
      ctx.strokeStyle = borderInk;
      ctx.lineWidth = 4;
      ctx.strokeRect(artX, artY, artSize, artSize);

      // Title & Channel
      const textX = artX + artSize + 24;
      ctx.fillStyle = ink;
      ctx.font = 'bold 11px Inter, sans-serif';
      ctx.fillText('MUSICFLOW • NOW PLAYING', textX, artY + 22);

      ctx.font = 'bold 18px Georgia, serif';
      ctx.fillText((currentSong?.title || 'MusicFlow').slice(0, 22), textX, artY + 52);

      ctx.font = '13px Inter, sans-serif';
      ctx.fillText((currentSong?.channel || 'Ready to Play').slice(0, 28), textX, artY + 78);

      // Flat bar meter (static when paused/low-end)
      const bars = 8, barW = 8;
      const lowEnd = document.documentElement.classList.contains('low-end-mode');
      const now = Date.now() / 220;
      for (let i = 0; i < bars; i++) {
        const bh = (isPlaying && !lowEnd) ? Math.abs(Math.sin(now + i * 0.8)) * 26 + 6 : (isPlaying ? 12 + (i % 3) * 6 : 4);
        ctx.fillStyle = ink;
        ctx.fillRect(textX + i * (barW + 5), artY + 120 - bh, barW, bh);
      }

      // Square progress bar
      const progY = h - 28, progW = w - 56, progH = 8;
      const dur = audioPlayer.duration || 1;
      const cur = audioPlayer.currentTime || 0;
      const pct = Math.min(1, cur / dur);
      ctx.fillStyle = paper;
      ctx.fillRect(28, progY, progW, progH);
      ctx.fillStyle = borderInk;
      ctx.fillRect(28, progY, Math.max(progH, Math.round(progW * pct)), progH);
      ctx.strokeStyle = borderInk;
      ctx.lineWidth = 2;
      ctx.strokeRect(28, progY, progW, progH);

      ctx.fillStyle = ink;
      ctx.font = '11px Inter, monospace';
      ctx.fillText(`${fmtTime(cur)} / ${fmtTime(dur)}`, textX + 108, artY + 114);
    }
  };

  /* ================================================================
     POMODORO FOCUS FLOW & SYNTHETIC AMBIENT GENERATOR
     ================================================================ */
  const PomodoroManager = {
    modal: null,
    digits: null,
    label: null,
    ring: null,
    startBtn: null,
    resetBtn: null,
    blocksCompletedEl: null,
    minutesCompletedEl: null,
    
    timer: null,
    totalSeconds: 25 * 60,
    remainingSeconds: 25 * 60,
    isRunning: false,
    currentMode: 'focus',
    blocksCount: Storage.get('pomo_blocks', 0),
    minutesCount: Storage.get('pomo_minutes', 0),

    audioCtx: null,
    ambientNodes: {},

    init() {
      this.modal = $('#focusModalOverlay');
      if (!this.modal) return;

      this.digits = $('#pomodoroDigits');
      this.label = $('#pomodoroStatusLabel');
      this.ring = $('#pomodoroRing');
      this.startBtn = $('#pomodoroStartBtn');
      this.resetBtn = $('#pomodoroResetBtn');
      this.blocksCompletedEl = $('#focusBlocksCompleted');
      this.minutesCompletedEl = $('#focusMinutesCompleted');

      this.updateDisplay();
      this.updateStatsUI();

      // Modal triggers
      $('#focusModeBtn')?.addEventListener('click', () => this.openModal());
      $('#npFocusBtn')?.addEventListener('click', () => this.openModal());
      $('#navFocus')?.addEventListener('click', (e) => {
        e.preventDefault();
        this.openModal();
      });
      $('#focusModalCloseBtn')?.addEventListener('click', () => this.closeModal());
      this.modal.addEventListener('click', (e) => {
        if (e.target === this.modal) this.closeModal();
      });

      // Controls
      this.startBtn?.addEventListener('click', () => this.toggleTimer());
      this.resetBtn?.addEventListener('click', () => this.resetTimer());

      // Presets
      $$('.pomo-preset').forEach(btn => {
        btn.addEventListener('click', () => {
          $$('.pomo-preset').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          const mins = parseInt(btn.dataset.mins) || 25;
          this.currentMode = btn.dataset.type || 'focus';
          this.setDuration(mins);
        });
      });

      // Focus Music Presets
      $$('.focus-preset-card').forEach(card => {
        card.addEventListener('click', () => {
          const query = card.dataset.query;
          if (query) {
            toast(`🎧 Starting: ${card.querySelector('.fp-name').textContent}`);
            searchInput.value = query;
            navigateTo('search');
            doSearch(query, { save: true });
            this.closeModal();
          }
        });
      });

      // Ambient Sound Chips
      $$('.ambient-chip').forEach(chip => {
        chip.addEventListener('click', () => {
          const soundType = chip.dataset.sound;
          this.toggleAmbientSound(soundType, chip);
        });
      });
    },

    openModal() {
      if (this.modal) this.modal.style.display = 'flex';
    },

    closeModal() {
      if (this.modal) this.modal.style.display = 'none';
    },

    setDuration(mins) {
      this.pauseTimer();
      this.totalSeconds = mins * 60;
      this.remainingSeconds = this.totalSeconds;
      if (this.label) this.label.textContent = this.currentMode === 'focus' ? 'Focus Session' : 'Rest Break';
      this.updateDisplay();
    },

    toggleTimer() {
      this.isRunning ? this.pauseTimer() : this.startTimer();
    },

    startTimer() {
      if (this.isRunning) return;
      clearInterval(this.timer);
      this.isRunning = true;
      if (this.startBtn) {
        this.startBtn.textContent = 'Pause';
        this.startBtn.classList.remove('pomodoro-primary');
      }
      this.timer = setInterval(() => this.tick(), 1000);
    },

    pauseTimer() {
      this.isRunning = false;
      if (this.startBtn) {
        this.startBtn.textContent = 'Start Focus';
        this.startBtn.classList.add('pomodoro-primary');
      }
      clearInterval(this.timer);
      this.timer = null;
    },

    resetTimer() {
      this.pauseTimer();
      this.remainingSeconds = this.totalSeconds;
      this.updateDisplay();
    },

    tick() {
      if (this.remainingSeconds > 0) {
        this.remainingSeconds--;
        if (this.currentMode === 'focus') {
          this.minutesCount += (1 / 60);
          if (Math.floor(this.minutesCount) > Storage.get('pomo_minutes', 0)) {
            Storage.set('pomo_minutes', Math.floor(this.minutesCount));
            this.updateStatsUI();
          }
        }
        this.updateDisplay();
      } else {
        this.pauseTimer();
        if (this.currentMode === 'focus') {
          this.blocksCount++;
          Storage.set('pomo_blocks', this.blocksCount);
          this.updateStatsUI();
          toast('🎉 Focus session completed! Great job! Take a short break.');
          this.currentMode = 'break';
          this.setDuration(5);
        } else {
          toast('⚡ Break over! Ready for next session?');
          this.currentMode = 'focus';
          this.setDuration(25);
        }
      }
    },

    updateDisplay() {
      const mins = Math.floor(this.remainingSeconds / 60);
      const secs = this.remainingSeconds % 60;
      if (this.digits) this.digits.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

      if (this.ring) {
        const pct = this.remainingSeconds / this.totalSeconds;
        const offset = 440 * (1 - pct);
        this.ring.style.strokeDashoffset = offset;
      }
    },

    updateStatsUI() {
      if (this.blocksCompletedEl) this.blocksCompletedEl.textContent = this.blocksCount;
      if (this.minutesCompletedEl) this.minutesCompletedEl.textContent = Math.floor(this.minutesCount);
    },

    // Web Audio Synthesizer for ambient noise
    toggleAmbientSound(soundType, chipEl) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        toast('Web Audio not supported');
        return;
      }
      if (!this.audioCtx) {
        this.audioCtx = new AudioCtx();
      }
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume();
      }

      if (this.ambientNodes[soundType]) {
        try {
          const node = this.ambientNodes[soundType];
          delete this.ambientNodes[soundType];
          node.gain.gain.linearRampToValueAtTime(0.001, this.audioCtx.currentTime + 0.4);
          setTimeout(() => {
            try { node.source.stop(); } catch {}
            try { node.source.disconnect(); node.filter.disconnect(); node.gain.disconnect(); } catch {}
          }, 450);
        } catch {}
        chipEl.classList.remove('active');
      } else {
        try {
          const bufferSize = this.audioCtx.sampleRate * 3;
          const buffer = this.audioCtx.createBuffer(1, bufferSize, this.audioCtx.sampleRate);
          const data = buffer.getChannelData(0);
          for (let i = 0; i < bufferSize; i++) {
            data[i] = (Math.random() * 2 - 1) * 0.12;
          }

          const noise = this.audioCtx.createBufferSource();
          noise.buffer = buffer;
          noise.loop = true;

          const filter = this.audioCtx.createBiquadFilter();
          let gainVal = 0.1;

          if (soundType === 'rain') {
            filter.type = 'lowpass';
            filter.frequency.value = 950;
            filter.Q.value = 1.2;
            gainVal = 0.12;
          } else if (soundType === 'waves') {
            filter.type = 'bandpass';
            filter.frequency.value = 450;
            filter.Q.value = 2.5;
            gainVal = 0.14;
          } else if (soundType === 'cafe') {
            filter.type = 'lowpass';
            filter.frequency.value = 650;
            filter.Q.value = 0.8;
            gainVal = 0.09;
          } else { // whitenoise
            filter.type = 'lowpass';
            filter.frequency.value = 1400;
            filter.Q.value = 0.5;
            gainVal = 0.08;
          }

          const gain = this.audioCtx.createGain();
          gain.gain.setValueAtTime(gainVal, this.audioCtx.currentTime);

          noise.connect(filter);
          filter.connect(gain);
          gain.connect(this.audioCtx.destination);
          noise.start();

          this.ambientNodes[soundType] = { source: noise, gain, filter };
          chipEl.classList.add('active');
          const icons = { rain: '🌧️ Rain', waves: '🌊 Ocean Waves', cafe: '☕ Cozy Cafe', whitenoise: '💨 White Noise' };
          toast(`${icons[soundType] || soundType} atmosphere active`);
        } catch (e) {
          console.warn('Ambient synth error:', e);
        }
      }
    }
  };

  /* ================================================================
     MEDIASESSION API INTEGRATION (Desktop & Mobile Lockscreen Controls)
     ================================================================ */
  function setupMediaSessionHandlers() {
    if (!('mediaSession' in navigator)) return;

    navigator.mediaSession.setActionHandler('play', () => { if (!isPlaying) togglePlayPause(); });
    navigator.mediaSession.setActionHandler('pause', () => { if (isPlaying) togglePlayPause(); });
    navigator.mediaSession.setActionHandler('previoustrack', () => playPrev());
    navigator.mediaSession.setActionHandler('nexttrack', () => playNext());
    
    try {
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        const d = getEffectiveDuration();
        if (details.seekTime != null && d > 0) {
          const target = Math.max(0, Math.min(d - 0.2, details.seekTime));
          pendingSeekTarget = target;
          pendingSeekExpiry = Date.now() + 2500;
          try { audioPlayer.currentTime = target; } catch (err) {}
          npCurrentTime.textContent = fmtTime(target);
          const p = Math.max(0, Math.min(100, (target / d) * 100));
          npProgressFill.style.width = p + '%';
          npProgressThumb.style.left = p + '%';
        }
      });
      navigator.mediaSession.setActionHandler('seekforward', () => {
        const d = getEffectiveDuration();
        if (d > 0) {
          const target = Math.min(d - 0.2, (audioPlayer.currentTime || 0) + 10);
          pendingSeekTarget = target;
          pendingSeekExpiry = Date.now() + 2500;
          try { audioPlayer.currentTime = target; } catch (err) {}
          npCurrentTime.textContent = fmtTime(target);
          const p = Math.max(0, Math.min(100, (target / d) * 100));
          npProgressFill.style.width = p + '%';
          npProgressThumb.style.left = p + '%';
        }
      });
      navigator.mediaSession.setActionHandler('seekbackward', () => {
        const d = getEffectiveDuration();
        const target = Math.max(0, (audioPlayer.currentTime || 0) - 10);
        pendingSeekTarget = target;
        pendingSeekExpiry = Date.now() + 2500;
        try { audioPlayer.currentTime = target; } catch (err) {}
        npCurrentTime.textContent = fmtTime(target);
        if (d > 0) {
          const p = Math.max(0, Math.min(100, (target / d) * 100));
          npProgressFill.style.width = p + '%';
          npProgressThumb.style.left = p + '%';
        }
      });
      navigator.mediaSession.setActionHandler('stop', () => {
        audioPlayer.pause();
        audioPlayer.currentTime = 0;
      });
    } catch {}
  }

  function updateMediaSession(song) {
    if (!('mediaSession' in navigator) || !song) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: song.title || 'Unknown Title',
      artist: song.channel || 'MusicFlow',
      album: 'MusicFlow Web',
      artwork: [
        { src: thumb(song), sizes: '512x512', type: 'image/jpeg' }
      ]
    });
    syncBridgeMetadata(song);
  }

  /* ================================================================
     UTILITIES
     ================================================================ */
  function isCurrent(id) { return currentIndex >= 0 && queue[currentIndex] && queue[currentIndex].id === id; }

  // Thumbnails are attacker-influenced: CloudMusicEngine pulls them from a
  // third-party host, and they get persisted into likes/playlists/history. Only
  // http(s) URLs and data:image are allowed to reach a src attribute, so a value
  // like `x" onerror="…` or `javascript:…` can never survive interpolation.
  function thumb(s) {
    const raw = s && s.thumbnail;
    if (typeof raw === 'string' && /^(https?:\/\/|data:image\/)/i.test(raw) && !/["'<>\s]/.test(raw)) return raw;
    const id = String((s && s.id) || '').replace(/[^\w-]/g, '');
    return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  }

  // Right-sized thumbnail for small cards/queues (avoids downloading 130KB hq720.jpg per card)
  function cardThumb(s) {
    const u = thumb(s);
    return u.replace(/\/(hq720|maxresdefault|sddefault)\.jpg(\?.*)?$/i, '/mqdefault.jpg');
  }

  // Ids reach `data-id` / `data-plid` attributes and are compared against stored
  // songs; strip anything that could terminate an attribute or a selector.
  function escId(v) { return String(v == null ? '' : v).replace(/[^\w.-]/g, ''); }

  function fmtDur(sec) {
    if (!sec) return '0:00';
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s2 = Math.floor(sec % 60);
    return h > 0 ? `${h}:${String(m).padStart(2,'0')}:${String(s2).padStart(2,'0')}` : `${m}:${String(s2).padStart(2,'0')}`;
  }

  function fmtTime(sec) { return !sec || isNaN(sec) ? '0:00' : fmtDur(Math.floor(sec)); }

  function extractYouTubeId(urlOrId) {
    if (!urlOrId || typeof urlOrId !== 'string') return null;
    const s = urlOrId.trim();
    if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
    const m = s.match(/(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|v\/|embed\/|shorts\/|live\/|e\/|user\/[^\/]+\/u\/\d+\/))([a-zA-Z0-9_-]{11})/i);
    if (m && m[1]) return m[1];
    const m2 = s.match(/[?&]v=([a-zA-Z0-9_-]{11})/i);
    if (m2 && m2[1]) return m2[1];
    return null;
  }

  // Serializing a text node escapes &, < and > but leaves quotes intact, and
  // esc() output is interpolated into double-quoted attributes (title=, data-query=).
  // A title of `x" onmouseover="…` would break out and land a live handler on the
  // card, so quotes are escaped explicitly here.
  function esc(str) {
    const d = document.createElement('div');
    d.textContent = str == null ? '' : String(str);
    return d.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function timeAgo(dateStr) {
    const diff = Math.floor((Date.now() - new Date(dateStr).getTime()) / 1000);
    if (diff < 60) return 'Just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    return Math.floor(diff / 86400) + 'd ago';
  }

  function actionToast(msg, actions = [], dur = 7000) {
    const t = document.createElement('div');
    t.className = 'toast toast-action';

    const label = document.createElement('span');
    label.className = 'toast-action-msg';
    label.textContent = msg;
    t.appendChild(label);

    let done = false;
    const dismiss = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      t.classList.add('removing');
      setTimeout(() => t.remove(), 300);
    };

    const btnWrap = document.createElement('div');
    btnWrap.className = 'toast-action-btns';
    actions.forEach((a) => {
      if (!a || !a.label) return;
      const btn = document.createElement('button');
      btn.className = 'toast-undo-btn';
      btn.type = 'button';
      btn.textContent = a.label;
      btn.addEventListener('click', () => {
        if (done) return;
        dismiss();
        try { if (typeof a.onClick === 'function') a.onClick(); } catch (e) { console.error('[actionToast] failed', e); }
      });
      btnWrap.appendChild(btn);
    });
    if (btnWrap.children.length) t.appendChild(btnWrap);
    toastContainer.appendChild(t);

    const timer = setTimeout(dismiss, dur);
  }

  function toast(msg, dur = 3000) {
    const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
    toastContainer.appendChild(t);
    setTimeout(() => { t.classList.add('removing'); setTimeout(() => t.remove(), 300); }, dur);
  }

  /**
   * A toast with a single action button, used for undoing a destructive change.
   * Kept separate from toast() so every existing caller keeps its plain-text
   * behaviour, and built with textContent/createElement rather than innerHTML so
   * a song title can never inject markup.
   */
  function undoToast(msg, onUndo, dur = 7000) {
    const t = document.createElement('div');
    t.className = 'toast toast-action';

    const label = document.createElement('span');
    label.className = 'toast-action-msg';
    label.textContent = msg;

    const btn = document.createElement('button');
    btn.className = 'toast-undo-btn';
    btn.type = 'button';
    btn.textContent = 'Undo';

    t.appendChild(label);
    t.appendChild(btn);
    toastContainer.appendChild(t);

    let done = false;
    const dismiss = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      t.classList.add('removing');
      setTimeout(() => t.remove(), 300);
    };

    btn.addEventListener('click', () => {
      if (done) return;
      dismiss();
      try { onUndo(); } catch (e) { console.error('[undo] failed', e); toast('Could not undo that'); }
    });

    // Longer than a normal toast: undo is only useful if there is time to reach it.
    const timer = setTimeout(dismiss, dur);
  }

  /* ================================================================
     10-BAND AUDIO EQUALIZER, BASS BOOST & SPATIAL AUDIO DSP
     ================================================================ */
  const EqualizerManager = {
    audioCtx: null,
    sourceNode: null,
    masterGainNode: null,
    balanceNode: null,
    filters: [],
    bassNode: null,
    widener: null,
    unavailable: false,
    modal: null,
    bands: [60, 170, 310, 600, 1000, 3000, 6000, 12000, 14000, 16000],
    presets: {
      flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      bassboost: [7, 6, 4, 2, 0, 0, 1, 2, 3, 4],
      vocal: [-2, -1, 1, 3, 5, 4, 3, 1, 0, -1],
      rock: [5, 3, 1, -1, -2, 1, 3, 4, 5, 5],
      pop: [-1, 2, 4, 5, 3, -1, -2, 1, 2, 3],
      treble: [-1, -1, 0, 1, 2, 4, 6, 8, 8, 7],
      edm: [8, 6, 3, 0, -2, 2, 4, 6, 7, 8],
      acoustic: [4, 3, 2, 1, 2, 3, 4, 4, 3, 2]
    },

    init() {
      this.modal = $('#eqModal');
      if (!this.modal) return;

      $('#eqBtn')?.addEventListener('click', () => this.openModal());
      $('#eqCloseBtn')?.addEventListener('click', () => this.closeModal());
      $('#eqDoneBtn')?.addEventListener('click', () => this.closeModal());
      this.modal.addEventListener('click', (e) => { if (e.target === this.modal) this.closeModal(); });

            // Speed chips binding
      $$('#eqSpeedButtons .speed-chip').forEach(chip => {
        chip.addEventListener('click', () => {
          $$('#eqSpeedButtons .speed-chip').forEach(c => c.classList.remove('active'));
          chip.classList.add('active');
          const speed = parseFloat(chip.dataset.speed) || 1.0;
          SpeedController.apply(speed);
        });
      });

      $$('.eq-preset-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          $$('.eq-preset-btn').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          const presetKey = btn.dataset.preset;
          if (this.presets[presetKey]) {
            this.activePreset = presetKey;
            this.applyPreset(this.presets[presetKey]);
            this.saveState();
          }
        });
      });

      $$('.eq-slider').forEach(slider => {
        slider.addEventListener('input', (e) => {
          const idx = parseInt(e.target.dataset.band);
          const val = parseFloat(e.target.value);
          const valSpan = e.target.parentElement.querySelector('.eq-val');
          if (valSpan) valSpan.textContent = (val > 0 ? '+' : '') + val + 'dB';
          this.setFilterGain(idx, val);
          $$('.eq-preset-btn').forEach(b => b.classList.remove('active'));
          this.activePreset = null;
          this.saveState();
        });
      });

      $('#bassBoostRange')?.addEventListener('input', (e) => {
        const val = parseFloat(e.target.value);
        $('#bassBoostVal').textContent = val + ' dB';
        this.setBassBoost(val);
        this.saveState();
      });

      $('#spatialAudioToggle')?.addEventListener('change', (e) => {
        const applied = this.setSpatialAudio(e.target.checked);
        if (!applied) {
          // Don't leave the switch claiming a mode that never engaged.
          e.target.checked = false;
          return;
        }
        this.saveState();
        toast(e.target.checked ? '🎧 3D Spatial Audio Active' : '3D Spatial Audio Off');
      });

      $('#stereoBalanceRange')?.addEventListener('input', (e) => {
        const val = Math.max(-1, Math.min(1, parseFloat(e.target.value) || 0));
        this.updateBalanceLabel(val);
        this.setStereoBalance(val);
        this.saveState();
      });

      $('#stereoBalanceResetBtn')?.addEventListener('click', () => {
        const slider = $('#stereoBalanceRange');
        if (slider) slider.value = '0';
        this.updateBalanceLabel(0);
        this.setStereoBalance(0);
        this.saveState();
      });

      $('#monoToggle')?.addEventListener('change', (e) => {
        const applied = this.setMonoMode(e.target.checked);
        if (!applied) {
          e.target.checked = false;
          return;
        }
        this.saveState();
        toast(e.target.checked ? '🔊 Mono Audio Active' : 'Stereo Audio Restored');
      });

      $('#eqResetBtn')?.addEventListener('click', () => {
        this.applyPreset(this.presets.flat);
        $$('.eq-preset-btn').forEach(b => b.classList.remove('active'));
        $('.eq-preset-btn[data-preset="flat"]')?.classList.add('active');
        this.activePreset = 'flat';
        this.setBassBoostUI(0);
        this.setBassBoost(0);
        const bal = $('#stereoBalanceRange');
        if (bal) bal.value = '0';
        this.updateBalanceLabel(0);
        this.setStereoBalance(0);
        const monoEl = $('#monoToggle');
        if (monoEl) monoEl.checked = false;
        this.setMonoMode(false);
        const spatEl = $('#spatialAudioToggle');
        if (spatEl) spatEl.checked = false;
        this.setSpatialAudio(false);
        this.saveState();
      });

      // Every knob in here used to reset on reload — a 10-band curve is real
      // work to dial in and losing it each session made the EQ close to useless.
      this.restoreUI();
    },

    /* ---- persistence ---------------------------------------------------- */
    activePreset: null,

    readSliderGains() {
      return this.bands.map((_, i) => {
        const s = $(`.eq-slider[data-band="${i}"]`);
        const v = s ? parseFloat(s.value) : 0;
        return Number.isFinite(v) ? v : 0;
      });
    },

    saveState() {
      Storage.set('eqState', {
        gains: this.readSliderGains(),
        bass: parseFloat($('#bassBoostRange')?.value) || 0,
        spatial: !!$('#spatialAudioToggle')?.checked,
        balance: Math.max(-1, Math.min(1, parseFloat($('#stereoBalanceRange')?.value) || 0)),
        mono: !!$('#monoToggle')?.checked,
        preset: this.activePreset || null
      });
    },

    updateBalanceLabel(val) {
      const label = $('#stereoBalanceVal');
      if (!label) return;
      const clamped = Math.max(-1, Math.min(1, Number(val) || 0));
      const pct = Math.round(Math.abs(clamped) * 100);
      if (pct < 2) label.textContent = 'Center';
      else label.textContent = clamped < 0 ? `L ${pct}%` : `R ${pct}%`;
    },

    setBassBoostUI(val) {
      const r = $('#bassBoostRange');
      if (r) r.value = String(val);
      const label = $('#bassBoostVal');
      if (label) label.textContent = val + ' dB';
    },

    // UI only. The audio graph is deliberately NOT created here: an
    // AudioContext built outside a user gesture starts suspended, and
    // attaching one to a cross-origin stream silences playback for good. The
    // saved curve is pushed into the graph by ensureAudioContext() instead, the
    // moment a graph legitimately exists.
    restoreUI() {
      const st = Storage.get('eqState', null);
      if (!st || typeof st !== 'object') return;

      const gains = Array.isArray(st.gains) ? st.gains : null;
      if (gains) {
        this.bands.forEach((_, i) => {
          const g = Number(gains[i]);
          if (!Number.isFinite(g)) return;
          const clamped = Math.max(-12, Math.min(12, g));
          const slider = $(`.eq-slider[data-band="${i}"]`);
          if (!slider) return;
          slider.value = String(clamped);
          const valSpan = slider.parentElement?.querySelector('.eq-val');
          if (valSpan) valSpan.textContent = (clamped > 0 ? '+' : '') + clamped + 'dB';
        });
      }

      const bass = Number(st.bass);
      if (Number.isFinite(bass)) this.setBassBoostUI(Math.max(0, Math.min(15, bass)));

      if (st.spatial && $('#spatialAudioToggle')) $('#spatialAudioToggle').checked = true;

      if (Number.isFinite(Number(st.balance))) {
        const clampedBal = Math.max(-1, Math.min(1, Number(st.balance)));
        const balSlider = $('#stereoBalanceRange');
        if (balSlider) balSlider.value = String(clampedBal);
        this.updateBalanceLabel(clampedBal);
      }

      if (st.mono && $('#monoToggle')) $('#monoToggle').checked = true;

      if (st.preset && this.presets[st.preset]) {
        this.activePreset = st.preset;
        $$('.eq-preset-btn').forEach(b => b.classList.toggle('active', b.dataset.preset === st.preset));
      }
    },

    // Called once, right after the filter chain is built.
    applyStoredToGraph() {
      this.readSliderGains().forEach((g, i) => { if (this.filters[i]) this.filters[i].gain.value = g; });
      const bass = parseFloat($('#bassBoostRange')?.value);
      if (this.bassNode && Number.isFinite(bass)) this.bassNode.gain.value = bass;
      const monoOn = !!$('#monoToggle')?.checked;
      if (this.widener) {
        const width = monoOn ? 0 : ($('#spatialAudioToggle')?.checked ? 1.9 : 1);
        this.widener.widthPos.gain.value = width;
        this.widener.widthNeg.gain.value = -width;
      }
      const bal = parseFloat($('#stereoBalanceRange')?.value);
      if (this.balanceNode && Number.isFinite(bal)) {
        this.balanceNode.pan.value = Math.max(-1, Math.min(1, bal));
      }
    },

    ensureAudioContext() {
      if (this.audioCtx) return true;
      if (this.unavailable) return false;

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) { this.unavailable = true; return false; }

      // Refuse to attach while a cross-origin track is loaded — see canAttach().
      if (!this.canAttach()) return false;

      try {
        this.audioCtx = new AudioCtx();
        this.sourceNode = this.audioCtx.createMediaElementSource(audioPlayer);

        let lastNode = this.sourceNode;
        this.filters = this.bands.map((freq, i) => {
          const filter = this.audioCtx.createBiquadFilter();
          filter.type = i === 0 ? 'lowshelf' : i === this.bands.length - 1 ? 'highshelf' : 'peaking';
          filter.frequency.value = freq;
          filter.gain.value = 0;
          lastNode.connect(filter);
          lastNode = filter;
          return filter;
        });

        this.bassNode = this.audioCtx.createBiquadFilter();
        this.bassNode.type = 'lowshelf';
        this.bassNode.frequency.value = 80;
        this.bassNode.gain.value = 0;
        lastNode.connect(this.bassNode);
        lastNode = this.bassNode;

        // Real mid/side stereo widening. The old implementation just set a
        // StereoPanner to 0.35, which shoved the entire mix to the right ear
        // and called it "3D spatial audio".
        this.widener = this.buildWidener(lastNode);

        // True Left/Right Stereo Balance (neutral 0.0 when centered)
        let preMaster = this.widener.output;
        if (typeof this.audioCtx.createStereoPanner === 'function') {
          this.balanceNode = this.audioCtx.createStereoPanner();
          this.balanceNode.pan.value = 0;
          preMaster.connect(this.balanceNode);
          preMaster = this.balanceNode;
        }

        // Master Gain Node: Ensures volume is ALWAYS synchronized through Web Audio
        // and does NOT bypass device or app volume control!
        this.masterGainNode = this.audioCtx.createGain();
        try {
          this.masterGainNode.gain.setValueAtTime(steadyVolume(), this.audioCtx.currentTime);
        } catch (err) {}
        preMaster.connect(this.masterGainNode);
        this.masterGainNode.connect(this.audioCtx.destination);

        // Push the saved curve/bass/spatial state into the fresh graph, or the
        // sliders would show a setting the audio isn't actually using.
        this.applyStoredToGraph();
        if (typeof this.audioCtx.setSinkId === 'function' && typeof AudioOutputManager !== 'undefined') {
          const sid = AudioOutputManager.currentDeviceId === 'default' ? '' : AudioOutputManager.currentDeviceId;
          if (sid) this.audioCtx.setSinkId(sid).catch(() => {});
        }
        return true;
      } catch (e) {
        // createMediaElementSource() cannot be retried or undone, so give up
        // permanently rather than looping on a broken graph.
        this.unavailable = true;
        this.audioCtx = null;
        console.warn('Web Audio EQ unavailable:', e && e.message);
        return false;
      }
    },

    updateVolume() {
      if (this.masterGainNode && this.audioCtx) {
        try {
          const v = steadyVolume();
          this.masterGainNode.gain.setValueAtTime(Math.max(0, Math.min(1, v)), this.audioCtx.currentTime);
        } catch (e) {}
      }
    },

    // Web Audio can only read an <audio> element whose media is same-origin
    // (or CORS-approved). Attaching a MediaElementSource to a cross-origin
    // stream silences it permanently and the connection can never be undone,
    // which is exactly how opening the equalizer used to kill playback.
    canAttach() {
      const src = audioPlayer.currentSrc || audioPlayer.src;
      if (!src) return true;
      if (src.startsWith('blob:') || src.startsWith('data:')) return true;
      try {
        return new URL(src, location.href).origin === location.origin;
      } catch (e) {
        return true;
      }
    },

    // An AudioContext created outside a user gesture starts suspended, and a
    // suspended context routes the element through a dead graph — silence.
    resumeContext() {
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
    },

    buildWidener(input) {
      const ctx = this.audioCtx;
      const splitter = ctx.createChannelSplitter(2);
      const merger = ctx.createChannelMerger(2);

      // mid = (L + R) / 2,  side = (L - R) / 2
      const mid = ctx.createGain();
      const side = ctx.createGain();
      const midFromL = ctx.createGain(); midFromL.gain.value = 0.5;
      const midFromR = ctx.createGain(); midFromR.gain.value = 0.5;
      const sideFromL = ctx.createGain(); sideFromL.gain.value = 0.5;
      const sideFromR = ctx.createGain(); sideFromR.gain.value = -0.5;

      input.connect(splitter);
      splitter.connect(midFromL, 0);
      splitter.connect(midFromR, 1);
      splitter.connect(sideFromL, 0);
      splitter.connect(sideFromR, 1);
      midFromL.connect(mid);
      midFromR.connect(mid);
      sideFromL.connect(side);
      sideFromR.connect(side);

      // L' = mid + width * side,  R' = mid - width * side.
      // width === 1 reconstructs the original stereo image bit-for-bit, so 1 is
      // the neutral value and anything above it widens the image.
      const widthPos = ctx.createGain(); widthPos.gain.value = 1;
      const widthNeg = ctx.createGain(); widthNeg.gain.value = -1;
      side.connect(widthPos);
      side.connect(widthNeg);

      mid.connect(merger, 0, 0);
      mid.connect(merger, 0, 1);
      widthPos.connect(merger, 0, 0);
      widthNeg.connect(merger, 0, 1);

      return { output: merger, widthPos, widthNeg };
    },

    openModal() {
      if (this.modal) this.modal.style.display = 'flex';
      if (this.ensureAudioContext()) {
        this.resumeContext();
      } else if (!this.unavailable) {
        toast('Equalizer is unavailable for this track — it plays from an external source.');
      }
    },

    closeModal() {
      if (this.modal) this.modal.style.display = 'none';
    },

    setFilterGain(index, val) {
      if (!this.ensureAudioContext()) return false;
      this.resumeContext();
      if (this.filters[index]) this.filters[index].gain.value = val;
      return true;
    },

    setBassBoost(val) {
      if (!this.ensureAudioContext()) {
        toast('Bass boost is unavailable for this track.');
        return;
      }
      this.resumeContext();
      if (this.bassNode) this.bassNode.gain.value = val;
    },

    setSpatialAudio(enabled) {
      if (!this.ensureAudioContext()) {
        toast('Spatial audio is unavailable for this track.');
        return false;
      }
      this.resumeContext();
      if (!this.widener) return false;
      // Mono downmix takes precedence (width = 0 outputs exact (L+R)/2 to both ears).
      const monoOn = !!$('#monoToggle')?.checked;
      const width = monoOn ? 0 : (enabled ? 1.9 : 1);
      const now = this.audioCtx.currentTime;
      // Ramp rather than jump, otherwise toggling clicks audibly.
      this.widener.widthPos.gain.setTargetAtTime(width, now, 0.05);
      this.widener.widthNeg.gain.setTargetAtTime(-width, now, 0.05);
      return true;
    },

    setStereoBalance(val) {
      if (!this.ensureAudioContext()) return false;
      this.resumeContext();
      if (!this.balanceNode) return false;
      const clamped = Math.max(-1, Math.min(1, Number(val) || 0));
      const now = this.audioCtx.currentTime;
      this.balanceNode.pan.setTargetAtTime(clamped, now, 0.02);
      return true;
    },

    setMonoMode(enabled) {
      if (!this.ensureAudioContext()) {
        toast('Mono mode is unavailable for this track.');
        return false;
      }
      this.resumeContext();
      if (!this.widener) return false;
      // Mid/Side math: when width = 0, L' = (L+R)/2 and R' = (L+R)/2 (exact mono).
      const width = enabled ? 0 : ($('#spatialAudioToggle')?.checked ? 1.9 : 1);
      const now = this.audioCtx.currentTime;
      this.widener.widthPos.gain.setTargetAtTime(width, now, 0.03);
      this.widener.widthNeg.gain.setTargetAtTime(-width, now, 0.03);
      return true;
    },

    applyPreset(gains) {
      const ready = this.ensureAudioContext();
      if (ready) this.resumeContext();
      gains.forEach((g, i) => {
        if (ready && this.filters[i]) this.filters[i].gain.value = g;
        // Sliders are updated either way so the UI never lies about its state.
        const slider = $(`.eq-slider[data-band="${i}"]`);
        if (slider) {
          slider.value = g;
          const valSpan = slider.parentElement.querySelector('.eq-val');
          if (valSpan) valSpan.textContent = (g > 0 ? '+' : '') + g + 'dB';
        }
      });
      if (!ready) toast('Equalizer is unavailable for the current track.');
    }
  };

  /* ================================================================
     LOCAL MUSIC FILE PLAYER & DRAG & DROP MANAGER
     ================================================================ */

  // A blob: URL only stays valid for the lifetime of the document that created
  // it, so the object URLs older builds persisted into localStorage were dead
  // on every reload — imported tracks appeared in the library but refused to
  // play. The file bytes now live in IndexedDB and a fresh object URL is minted
  // on demand.
  const LocalAudioStore = {
    DB_NAME: 'musicflow_local_audio',
    STORE: 'files',
    dbPromise: null,

    open() {
      if (this.dbPromise) return this.dbPromise;
      const promise = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined' || !indexedDB) {
          reject(new Error('IndexedDB unavailable'));
          return;
        }
        let req;
        try {
          req = indexedDB.open(this.DB_NAME, 1);
        } catch (e) {
          reject(e);
          return;
        }
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(this.STORE)) db.createObjectStore(this.STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
        req.onblocked = () => reject(new Error('IndexedDB blocked'));
      });
      // Don't cache a rejected promise — a later attempt may succeed.
      this.dbPromise = promise;
      promise.catch(() => { if (this.dbPromise === promise) this.dbPromise = null; });
      return promise;
    },

    async tx(mode, fn) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        let transaction;
        try {
          transaction = db.transaction(this.STORE, mode);
        } catch (e) {
          reject(e);
          return;
        }
        let request;
        try {
          request = fn(transaction.objectStore(this.STORE));
        } catch (e) {
          try { transaction.abort(); } catch (e2) {}
          reject(e);
          return;
        }
        // Resolve on complete rather than on request success, so a write is
        // only reported as done once it is actually durable.
        transaction.oncomplete = () => resolve(request ? request.result : undefined);
        transaction.onerror = () => reject(transaction.error || new Error('IndexedDB transaction failed'));
        transaction.onabort = () => reject(transaction.error || new Error('IndexedDB transaction aborted'));
      });
    },

    put(id, blob) { return this.tx('readwrite', (s) => s.put(blob, id)); },
    get(id) { return this.tx('readonly', (s) => s.get(id)); },
    remove(id) { return this.tx('readwrite', (s) => s.delete(id)); },
    keys() { return this.tx('readonly', (s) => s.getAllKeys()); }
  };

  // Imports used to hardcode a 180s duration, which made the seek bar and the
  // queue lie about every local track.
  function readAudioDuration(url) {
    return new Promise((resolve) => {
      let settled = false;
      const probe = document.createElement('audio');
      const done = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(bail);
        try { probe.removeAttribute('src'); probe.load(); } catch (e) {}
        resolve(val);
      };
      // Some containers never report metadata; don't hang the import on them.
      const bail = setTimeout(() => done(0), 5000);
      probe.preload = 'metadata';
      probe.addEventListener('loadedmetadata', () => {
        done(Number.isFinite(probe.duration) && probe.duration > 0 ? Math.round(probe.duration) : 0);
      });
      probe.addEventListener('error', () => done(0));
      probe.src = url;
    });
  }

  /* ================================================================
     AUDIO OUTPUT DEVICE MANAGER
     Handles routing audio to headphones, speakers, or Bluetooth devices
     with automatic headphone-plug-in detection and test chime.
     ================================================================ */
  const AudioOutputManager = {
    devices: [],
    currentDeviceId: 'default',
    currentDeviceLabel: 'System Default Output',
    isSupported: false,
    _chimeUrl: null,
    _previousDeviceIds: new Set(),
    _initialized: false,

    init() {
      // Feature detect HTMLMediaElement setSinkId
      this.isSupported = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
      this.currentDeviceId = Storage.get('audioOutputDeviceId', 'default');
      this.currentDeviceLabel = Storage.get('audioOutputDeviceLabel', 'System Default Output');

      const select = $('#settingAudioDevice');
      const testBtn = $('#audioDeviceTestBtn');
      const refreshBtn = $('#audioDeviceRefreshBtn');
      const unlockBtn = $('#unlockDeviceNamesBtn');

      if (!this.isSupported) {
        if (select) {
          select.innerHTML = '<option value="default">💻 System Default Output</option>';
          select.disabled = true;
        }
        if (testBtn) testBtn.style.display = 'none';
        if (refreshBtn) refreshBtn.style.display = 'none';
        const desc = $('#settingAudioDeviceDesc');
        if (desc) desc.textContent = 'Device switching not supported in this browser (Chrome / Edge recommended)';
        return;
      }

      // Initial scan
      this.refreshDevices(false);

      // Listen for physical device connects/disconnects (headphones, AirPods, Bluetooth headsets, etc.)
      if (navigator.mediaDevices && typeof navigator.mediaDevices.addEventListener === 'function') {
        navigator.mediaDevices.addEventListener('devicechange', () => {
          this.handleDeviceChange();
        });
      }

      // Select change event
      select?.addEventListener('change', async (e) => {
        const selectedId = e.target.value;
        const selectedOpt = e.target.options[e.target.selectedIndex];
        const label = selectedOpt ? selectedOpt.textContent.trim() : selectedId;
        await this.setOutputDevice(selectedId, label, true);
      });

      // Test chime button
      testBtn?.addEventListener('click', () => {
        this.playTestSound();
      });

      // Refresh button
      refreshBtn?.addEventListener('click', async () => {
        const svg = refreshBtn.querySelector('svg');
        if (svg) {
          svg.style.transition = 'transform 0.4s ease';
          svg.style.transform = 'rotate(360deg)';
          setTimeout(() => { svg.style.transform = ''; }, 450);
        }
        await this.refreshDevices(true);
        toast('🔄 Audio devices refreshed');
      });

      // Permission unlock button
      unlockBtn?.addEventListener('click', async () => {
        await this.requestDeviceLabels();
      });

      // Re-scan whenever settings modal opens
      $('#settingsBtn')?.addEventListener('click', () => {
        this.refreshDevices(false);
      });

      // Apply initial saved sinkId
      if (this.currentDeviceId && this.currentDeviceId !== 'default') {
        this.applySinkId(this.currentDeviceId).catch(() => {});
      }

      this._initialized = true;
    },

    async refreshDevices(isManual = false) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;

      try {
        const allDevices = await navigator.mediaDevices.enumerateDevices();
        const audioOutputs = allDevices.filter(d => d.kind === 'audiooutput');
        this.devices = audioOutputs;

        // Determine if device names are hidden by privacy permissions
        const hasLabels = audioOutputs.some(d => d.label && d.label.trim().length > 0);
        const unlockBtn = $('#unlockDeviceNamesBtn');
        if (unlockBtn) {
          unlockBtn.style.display = (audioOutputs.length > 0 && !hasLabels) ? 'inline-block' : 'none';
        }

        const select = $('#settingAudioDevice');
        if (!select) return;

        select.innerHTML = '';

        // Default option
        const defaultOpt = document.createElement('option');
        defaultOpt.value = 'default';
        defaultOpt.textContent = '💻 System Default Output';
        select.appendChild(defaultOpt);

        let deviceFound = this.currentDeviceId === 'default';

        audioOutputs.forEach((dev, idx) => {
          if (dev.deviceId === 'default') return;

          const opt = document.createElement('option');
          opt.value = dev.deviceId;

          const label = dev.label || `Audio Output ${idx + 1}`;
          const lower = label.toLowerCase();
          let icon = '🔊';
          if (lower.includes('headphone') || lower.includes('headset') || lower.includes('earphone') || lower.includes('buds') || lower.includes('airpod') || lower.includes('wh-') || lower.includes('wf-')) {
            icon = '🎧';
          } else if (lower.includes('bluetooth') || lower.includes('wireless') || lower.includes('hands-free')) {
            icon = '📶';
          } else if (lower.includes('speaker') || lower.includes('realtek') || lower.includes('high definition') || lower.includes('stereo')) {
            icon = '🔊';
          }

          opt.textContent = `${icon} ${label}`;
          if (dev.deviceId === this.currentDeviceId) {
            opt.selected = true;
            deviceFound = true;
          }
          select.appendChild(opt);
        });

        if (!deviceFound && this.currentDeviceId !== 'default') {
          select.value = 'default';
          this.currentDeviceId = 'default';
          this.currentDeviceLabel = 'System Default Output';
          Storage.set('audioOutputDeviceId', 'default');
          Storage.set('audioOutputDeviceLabel', 'System Default Output');
          this.applySinkId('').catch(() => {});
        } else {
          select.value = this.currentDeviceId;
        }

        this._previousDeviceIds = new Set(audioOutputs.map(d => d.deviceId));
      } catch (err) {
        console.warn('[AudioOutput] Failed to enumerate devices:', err);
      }
    },

    async handleDeviceChange() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;

      try {
        const allDevices = await navigator.mediaDevices.enumerateDevices();
        const audioOutputs = allDevices.filter(d => d.kind === 'audiooutput');

        const newDevices = audioOutputs.filter(d => d.deviceId !== 'default' && !this._previousDeviceIds.has(d.deviceId));

        await this.refreshDevices(false);

        if (newDevices.length > 0) {
          const newHeadphones = newDevices.find(d => {
            const l = (d.label || '').toLowerCase();
            return l.includes('headphone') || l.includes('headset') || l.includes('earphone') || l.includes('buds') || l.includes('airpod') || l.includes('bluetooth');
          }) || newDevices[0];

          const name = newHeadphones.label || 'Headphones';
          await this.setOutputDevice(newHeadphones.deviceId, name, false);
          toast(`🎧 Headphones connected: ${name}. Audio switched!`, 4000);
        } else {
          if (this.currentDeviceId !== 'default' && !audioOutputs.some(d => d.deviceId === this.currentDeviceId)) {
            await this.setOutputDevice('default', 'System Default Output', false);
            toast('🔊 Audio device disconnected. Switched to Default Output.', 3500);
          }
        }
      } catch (e) {
        console.warn('[AudioOutput] Error during devicechange handling:', e);
      }
    },

    async setOutputDevice(deviceId, deviceLabel = '', showToast = true) {
      this.currentDeviceId = deviceId || 'default';
      this.currentDeviceLabel = deviceLabel || (deviceId === 'default' ? 'System Default Output' : deviceId);
      Storage.set('audioOutputDeviceId', this.currentDeviceId);
      Storage.set('audioOutputDeviceLabel', this.currentDeviceLabel);

      const sinkVal = this.currentDeviceId === 'default' ? '' : this.currentDeviceId;
      const ok = await this.applySinkId(sinkVal);

      const select = $('#settingAudioDevice');
      if (select && select.value !== this.currentDeviceId) {
        select.value = this.currentDeviceId;
      }

      if (showToast) {
        const cleanName = this.currentDeviceLabel.replace(/^[🎧🔊💻📶]\s*/, '');
        const isHp = /headphone|headset|earphone|buds|airpod/i.test(cleanName);
        const icon = isHp ? '🎧' : '🔊';
        if (ok) {
          toast(`${icon} Output switched: ${cleanName}`);
        } else {
          toast(`⚠️ Unable to route audio to ${cleanName}`);
        }
      }
    },

    async applySinkId(sinkVal) {
      let success = true;
      if (audioPlayer && typeof audioPlayer.setSinkId === 'function') {
        try {
          await audioPlayer.setSinkId(sinkVal);
        } catch (e) {
          console.warn('[AudioOutput] audioPlayer.setSinkId error:', e);
          success = false;
        }
      }

      if (typeof EqualizerManager !== 'undefined' && EqualizerManager.audioCtx && typeof EqualizerManager.audioCtx.setSinkId === 'function') {
        try {
          await EqualizerManager.audioCtx.setSinkId(sinkVal);
        } catch (e) {
          console.warn('[AudioOutput] audioCtx.setSinkId error:', e);
          success = false;
        }
      }

      return success;
    },

    async requestDeviceLabels() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
      try {
        toast('🎙️ Unlocking device model names...', 2500);
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(t => t.stop());
        await this.refreshDevices(true);
        toast('✨ Headphone & speaker names unlocked!');
      } catch (err) {
        console.warn('[AudioOutput] Permission request cancelled:', err);
        toast('Permission needed to show full device model names.');
      }
    },

    _getChimeUrl() {
      if (this._chimeUrl) return this._chimeUrl;
      try {
        const sampleRate = 22050;
        const duration = 0.45;
        const numSamples = Math.floor(sampleRate * duration);
        const buffer = new ArrayBuffer(44 + numSamples * 2);
        const view = new DataView(buffer);

        view.setUint32(0, 0x52494646, false); // "RIFF"
        view.setUint32(4, 36 + numSamples * 2, true);
        view.setUint32(8, 0x57415645, false); // "WAVE"
        view.setUint32(12, 0x666d7420, false); // "fmt "
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true); // PCM
        view.setUint16(22, 1, true); // Mono
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate * 2, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        view.setUint32(36, 0x64617461, false); // "data"
        view.setUint32(40, numSamples * 2, true);

        for (let i = 0; i < numSamples; i++) {
          const t = i / sampleRate;
          const env1 = Math.exp(-t * 9) * Math.min(1, t * 200);
          const env2 = t > 0.09 ? Math.exp(-(t - 0.09) * 8) * Math.min(1, (t - 0.09) * 200) : 0;
          const s1 = Math.sin(2 * Math.PI * 523.25 * t) * env1 * 0.35; // C5
          const s2 = Math.sin(2 * Math.PI * 783.99 * t) * env2 * 0.35; // G5
          const s = Math.max(-1, Math.min(1, s1 + s2));
          view.setInt16(44 + i * 2, s * 32767, true);
        }

        const blob = new Blob([buffer], { type: 'audio/wav' });
        this._chimeUrl = URL.createObjectURL(blob);
        return this._chimeUrl;
      } catch (e) {
        console.warn('[AudioOutput] Error generating chime WAV:', e);
        return null;
      }
    },

    async playTestSound() {
      const testBtn = $('#audioDeviceTestBtn');
      if (testBtn) testBtn.classList.add('audio-test-playing');

      const sinkVal = this.currentDeviceId === 'default' ? '' : this.currentDeviceId;
      const chimeUrl = this._getChimeUrl();

      try {
        if (chimeUrl) {
          const testAudio = new Audio(chimeUrl);
          testAudio.volume = Math.max(0.4, (typeof volume !== 'undefined' ? volume : 0.7));
          if (typeof testAudio.setSinkId === 'function' && sinkVal) {
            await testAudio.setSinkId(sinkVal);
          }
          await testAudio.play();
        } else {
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          if (AudioCtx) {
            const ctx = new AudioCtx();
            if (typeof ctx.setSinkId === 'function' && sinkVal) {
              await ctx.setSinkId(sinkVal);
            }
            const osc = ctx.createOscillator();
            const g = ctx.createGain();
            osc.frequency.setValueAtTime(659.25, ctx.currentTime);
            g.gain.setValueAtTime(0.2, ctx.currentTime);
            g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
            osc.connect(g);
            g.connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + 0.45);
            setTimeout(() => ctx.close().catch(() => {}), 500);
          }
        }
      } catch (err) {
        console.warn('[AudioOutput] playTestSound error:', err);
      } finally {
        setTimeout(() => {
          if (testBtn) testBtn.classList.remove('audio-test-playing');
        }, 600);
      }
    }
  };

  /* ================================================================
     YOUTUBE LINK PLAYER & DOWNLOADER MANAGER
     ================================================================ */
  const YouTubeLinkManager = {
    modal: null,
    input: null,
    preview: null,
    resolvedSong: null,
    debounceTimer: null,

    init() {
      this.modal = $('#ytLinkModal');
      this.input = $('#ytLinkInput');
      this.preview = $('#ytLinkPreview');
      if (!this.modal) return;

      $('#ytLinkBtn')?.addEventListener('click', () => this.open());
      $('#ytLinkModalClose')?.addEventListener('click', () => this.close());
      this.modal.addEventListener('click', (e) => {
        if (e.target === this.modal) this.close();
      });

      $('#ytLinkPasteBtn')?.addEventListener('click', async () => {
        try {
          if (navigator.clipboard && navigator.clipboard.readText) {
            const clipText = await navigator.clipboard.readText();
            if (clipText && this.input) {
              this.input.value = clipText.trim();
              this.onInputChanged();
            }
          } else {
            toast('Please paste your YouTube link into the box.');
          }
        } catch (e) {
          toast('Please paste your YouTube link into the box.');
        }
      });

      this.input?.addEventListener('input', () => this.onInputChanged());

      $('#ytLinkPlayBtn')?.addEventListener('click', () => this.play());
      $('#ytLinkDownloadBtn')?.addEventListener('click', () => this.download());
    },

    open(initialUrl = '') {
      if (!this.modal) return;
      this.modal.style.display = 'flex';
      if (this.input) {
        if (initialUrl) this.input.value = initialUrl;
        this.input.focus();
        if (this.input.value) this.onInputChanged();
      }
    },

    close() {
      if (this.modal) this.modal.style.display = 'none';
      this.resolvedSong = null;
    },

    onInputChanged() {
      const val = (this.input?.value || '').trim();
      clearTimeout(this.debounceTimer);
      if (!val) {
        if (this.preview) this.preview.style.display = 'none';
        this.resolvedSong = null;
        return;
      }

      const ytId = extractYouTubeId(val);
      if (!ytId) {
        if (this.preview) this.preview.style.display = 'none';
        return;
      }

      this.debounceTimer = setTimeout(() => {
        this.resolve(val);
      }, 350);
    },

    async resolve(urlOrId) {
      try {
        const res = await fetch(`/api/resolve-link?url=${encodeURIComponent(urlOrId)}`);
        if (res.ok) {
          const data = await res.json();
          if (data && data.song) {
            this.resolvedSong = data.song;
            this.showPreview(data.song);
            return data.song;
          }
        }
      } catch (e) {}
      return null;
    },

    showPreview(song) {
      if (!this.preview) return;
      const thumbEl = $('#ytLinkThumb');
      const titleEl = $('#ytLinkTitle');
      const chanEl = $('#ytLinkChannel');
      const durEl = $('#ytLinkDuration');
      if (thumbEl) thumbEl.src = song.thumbnail || `https://i.ytimg.com/vi/${song.id}/hqdefault.jpg`;
      if (titleEl) titleEl.textContent = song.title || 'YouTube Video';
      if (chanEl) chanEl.textContent = song.channel || 'YouTube';
      if (durEl) durEl.textContent = song.duration ? fmtDur(song.duration) : '';
      this.preview.style.display = 'flex';
    },

    async play() {
      const val = (this.input?.value || '').trim();
      if (!val) {
        toast('Please enter a YouTube link or ID');
        return;
      }

      let song = this.resolvedSong;
      if (!song) {
        toast('Resolving YouTube link...');
        song = await this.resolve(val);
      }

      if (song) {
        this.close();
        playSong(song);
        toast(`▶ Playing from YouTube: ${song.title}`);
      } else {
        const id = extractYouTubeId(val);
        if (id) {
          this.close();
          const fallbackSong = { id, title: 'YouTube Track', channel: 'YouTube', duration: 0 };
          playSong(fallbackSong);
        } else {
          toast('Could not find YouTube video from link.');
        }
      }
    },

    async download() {
      const val = (this.input?.value || '').trim();
      if (!val) {
        toast('Please enter a YouTube link or ID');
        return;
      }

      let song = this.resolvedSong;
      if (!song) {
        toast('Resolving YouTube link for download...');
        song = await this.resolve(val);
      }

      if (!song) {
        const id = extractYouTubeId(val);
        if (id) song = { id, title: 'YouTube Track', channel: 'YouTube', duration: 0 };
      }

      if (song) {
        this.close();
        DownloadOptionsManager.open(song);
      } else {
        toast('Could not resolve YouTube link for download.');
      }
    }
  };

  /* ================================================================
     DOWNLOADED SONGS MANAGER (OFFLINE IN-APP STORAGE & PLAYBACK)
     ================================================================ */
  const DownloadedSongsManager = {
    songs: [],

    init() {
      this.load();
      this.setupUI();
      this.syncNativeOfflineTracks();
    },

    async syncNativeOfflineTracks() {
      if (!window.MusicFlowAndroid) return;
      try {
        let nativeList = [];
        const res = await fetch('/api/offline-tracks', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data)) nativeList = data;
        }
        if (!nativeList.length && typeof window.MusicFlowAndroid.getNativeOfflineTracks === 'function') {
          try {
            const raw = window.MusicFlowAndroid.getNativeOfflineTracks();
            const parsed = JSON.parse(raw || '[]');
            if (Array.isArray(parsed)) nativeList = parsed;
          } catch {}
        }
        if (!nativeList.length) return;
        let changed = false;
        for (const nt of nativeList) {
          if (!nt || !nt.id) continue;
          const idx = this.songs.findIndex(s => s.id === nt.id);
          const merged = Object.assign({}, nt, {
            isLocal: true,
            isDownloaded: true,
            isNativeOffline: true,
            offlineStreamUrl: nt.offlineStreamUrl || `/api/offline-stream/${encodeURIComponent(nt.id)}`,
          });
          if (idx >= 0) {
            this.songs[idx] = Object.assign({}, this.songs[idx], merged);
          } else {
            this.songs.unshift(merged);
            changed = true;
          }
        }
        if (changed) {
          this.save();
          this.render();
        } else {
          this.updateCount();
        }
      } catch {}
    },

    load() {
      const saved = Storage.get('downloaded_songs', []);
      this.songs = Array.isArray(saved) ? saved : [];
      this.updateCount();
    },

    save() {
      Storage.set('downloaded_songs', this.songs);
      this.updateCount();
    },

    updateCount() {
      const el = $('#downloadedCount');
      if (el) {
        el.textContent = `${this.songs.length} song${this.songs.length === 1 ? '' : 's'} • Ready for offline playback`;
      }
    },

    async addTrack(song, blob, filename) {
      if (!song || !song.id || !blob || !blob.size) return false;
      const key = 'dl_' + song.id;
      try {
        await LocalAudioStore.put(key, blob);
      } catch (e) {
        console.warn('[download] could not store blob in LocalAudioStore:', e);
        toast('⚠️ Offline storage full — file downloaded to device only.');
        return false;
      }

      const existingIdx = this.songs.findIndex(s => s.id === song.id);
      const record = {
        id: song.id,
        title: song.title || 'Track',
        artist: song.channel || song.artist || 'Unknown Artist',
        channel: song.channel || song.artist || 'Unknown Artist',
        thumbnail: song.thumbnail || '',
        duration: song.duration || 0,
        filename: filename || `${song.title || 'track'}.mp3`,
        size: blob.size,
        addedAt: Date.now(),
        isLocal: true,
        isDownloaded: true
      };

      if (existingIdx >= 0) {
        this.songs[existingIdx] = record;
      } else {
        this.songs.unshift(record);
      }
      this.save();
      this.render();
      return true;
    },

    recordHistory(entry) {
      try {
        const list = Storage.get('download_history', []);
        const next = Array.isArray(list) ? list : [];
        next.unshift(entry);
        Storage.setLocal('download_history', next.slice(0, 100));
      } catch {}
    },

    liveUrls: new Map(),

    async removeTrack(id) {
      this.songs = this.songs.filter(s => s.id !== id);
      this.save();
      const cachedUrl = this.liveUrls.get(id);
      if (cachedUrl) {
        try { URL.revokeObjectURL(cachedUrl); } catch {}
        this.liveUrls.delete(id);
      }
      if (window.MusicFlowAndroid) {
        fetch(`/api/offline-tracks/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
      }
      try {
        await LocalAudioStore.remove('dl_' + id);
      } catch (e) {}
      this.render();
    },

    async resolveStreamUrl(song) {
      if (!song || !song.id) return null;
      if (song.isNativeOffline || (window.MusicFlowAndroid && song.offlineStreamUrl)) {
        return song.offlineStreamUrl || `/api/offline-stream/${encodeURIComponent(song.id)}`;
      }
      if (this.liveUrls.has(song.id)) return this.liveUrls.get(song.id);
      try {
        const blob = await LocalAudioStore.get('dl_' + song.id);
        if (blob && blob.size > 0) {
          const url = URL.createObjectURL(blob);
          this.liveUrls.set(song.id, url);
          return url;
        }
      } catch (e) {}
      return null;
    },

    render() {
      this.updateCount();
      const sec = $('#downloadedSongsSection');
      const grid = $('#downloadedGrid');
      if (!sec || !grid) return;

      if (!this.songs.length) {
        grid.innerHTML = '<p class="empty-msg" style="padding:24px 12px;text-align:center;color:var(--text-secondary);">No downloaded songs yet.<br><span style="font-size:12px;color:var(--text-muted);">Tap the ⬇️ download button on any song to save it for offline listening!</span></p>';
        return;
      }

      grid.innerHTML = this.songs.map(s => `
        <div class="result-card downloaded-card-item" data-track-id="${esc(s.id)}">
          <div class="rc-thumb-wrap">
            <img class="rc-thumb" src="${thumb(s)}" alt="" loading="lazy" />
            <button class="rc-play-btn" data-track-id="${esc(s.id)}" title="Play offline">
              <svg viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
            </button>
          </div>
          <div class="rc-info">
            <div class="rc-title" title="${esc(s.title)}">${esc(s.title)}</div>
            <div class="rc-channel">${esc(s.artist || s.channel || 'Downloaded')}</div>
            <div style="display:flex;align-items:center;justify-content:space-between;margin-top:6px;">
              <span style="font-size:11px;color:#10b981;font-weight:700;">✅ Offline</span>
              <button class="dl-del-btn" data-track-id="${esc(s.id)}" title="Delete from downloads" style="background:none;border:none;color:#ef4444;cursor:pointer;font-size:14px;padding:2px 6px;">🗑️</button>
            </div>
          </div>
        </div>
      `).join('');

      grid.querySelectorAll('.rc-play-btn').forEach(b => {
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          const s = this.songs.find(x => x.id === b.dataset.trackId);
          if (s) this.play(s);
        });
      });

      grid.querySelectorAll('.result-card').forEach(c => {
        c.addEventListener('click', (e) => {
          if (e.target.closest('.dl-del-btn') || e.target.closest('.rc-play-btn')) return;
          const s = this.songs.find(x => x.id === c.dataset.trackId);
          if (s) this.play(s);
        });
      });

      grid.querySelectorAll('.dl-del-btn').forEach(b => {
        b.addEventListener('click', async (e) => {
          e.stopPropagation();
          const id = b.dataset.trackId;
          const s = this.songs.find(x => x.id === id);
          if (await showConfirmDialog({ title: 'Remove Offline Song', message: `Remove "${s ? s.title : 'this track'}" from offline downloads?`, confirmText: 'Remove', danger: true })) {
            this.removeTrack(id);
            toast('🗑️ Removed from downloads');
          }
        });
      });
    },

    async play(song) {
      const url = await this.resolveStreamUrl(song);
      if (!url) {
        toast('Offline audio file not found. Please re-download.');
        return;
      }
      const playable = Object.assign({}, song, {
        isLocal: true,
        isDownloaded: true,
        streamUrl: url
      });
      playSong(playable);
      toast(`▶️ Playing offline: ${song.title}`);
    },

    playAll() {
      if (!this.songs.length) {
        toast('No downloaded songs to play');
        return;
      }
      queue = this.songs.map(s => Object.assign({}, s, { isLocal: true, isDownloaded: true }));
      currentIndex = 0;
      updateQueueUI();
      this.play(this.songs[0]);
    },

    setupUI() {
      const card = $('#downloadedSongsCard');
      const sec = $('#downloadedSongsSection');
      const hideBtn = $('#hideDownloadedListBtn');
      const playBtn = $('#playDownloadedBtn');
      const playAllBtn = $('#playAllDownloadedBtn');

      if (card && sec) {
        card.addEventListener('click', (e) => {
          if (e.target.closest('#playDownloadedBtn')) return;
          sec.style.display = (sec.style.display === 'none') ? '' : 'none';
          if (sec.style.display !== 'none') {
            this.render();
            sec.scrollIntoView({ behavior: 'smooth' });
          }
        });
      }

      if (playBtn) {
        playBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.playAll();
        });
      }

      if (playAllBtn) {
        playAllBtn.addEventListener('click', () => this.playAll());
      }

      if (hideBtn && sec) {
        hideBtn.addEventListener('click', () => { sec.style.display = 'none'; });
      }
    }
  };

  const LocalFileManager = {
    localSongs: [],
    liveUrls: new Map(),
    persistable: true,

    init() {
      this.loadPersisted();

      const dropzone = $('#localDropzone');
      const input = $('#localFileInput');
      const importBtn = $('#localImportBtn');

      if (importBtn && input) {
        importBtn.addEventListener('click', () => input.click());
      }
      if (dropzone && input) {
        dropzone.addEventListener('click', () => input.click());

        ['dragenter', 'dragover'].forEach(name => {
          document.addEventListener(name, (e) => {
            e.preventDefault();
            dropzone.classList.add('dragover');
          });
        });

        ['dragleave', 'drop'].forEach(name => {
          document.addEventListener(name, (e) => {
            e.preventDefault();
            dropzone.classList.remove('dragover');
          });
        });

        document.addEventListener('drop', (e) => {
          if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            this.handleFiles(e.dataTransfer.files);
          }
        });

        input.addEventListener('change', (e) => {
          if (e.target.files && e.target.files.length > 0) {
            this.handleFiles(e.target.files);
            // Let the same file be re-picked after a failed import.
            e.target.value = '';
          }
        });
      }
    },

    loadPersisted() {
      const saved = Storage.get('local_songs', []);
      this.localSongs = (Array.isArray(saved) ? saved : [])
        .filter(s => s && s.id)
        .map(s => Object.assign({}, s, { streamUrl: null, isLocal: true }));
      this.pruneOrphans();
    },

    // localStorage metadata and IndexedDB bytes can drift apart (site data
    // cleared for one but not the other), which would leave unplayable ghosts.
    async pruneOrphans() {
      try {
        const keys = await LocalAudioStore.keys();
        const stored = new Set(keys || []);
        const before = this.localSongs.length;
        this.localSongs = this.localSongs.filter(s => stored.has(s.id));
        if (this.localSongs.length !== before) this.persist();

        const listed = new Set(this.localSongs.map(s => s.id));
        stored.forEach(key => {
          const k = String(key);
          // Preserve offline downloaded tracks ('dl_*') — only prune orphaned local imports!
          if (k.startsWith('dl_')) return;
          if (!listed.has(key)) LocalAudioStore.remove(key).catch(() => {});
        });
      } catch (e) {
        // No usable IndexedDB (private mode, storage disabled). Local files
        // still work, but only for this session, so drop the stale list
        // instead of showing entries that can never play.
        this.persistable = false;
        this.localSongs = [];
        console.warn('[local] persistent storage unavailable:', e && e.message);
      }
      // pruneOrphans is async, so the list is only final here — render after it
      // or the Local Files section shows ghosts that were just pruned.
      renderLocalSongs();
    },

    persist() {
      if (!this.persistable) return;
      // streamUrl is deliberately dropped — it is only meaningful in this document.
      const meta = this.localSongs.slice(0, 100).map(s => {
        const copy = Object.assign({}, s);
        delete copy.streamUrl;
        return copy;
      });
      Storage.set('local_songs', meta);
    },

    async resolveStreamUrl(song) {
      if (!song || !song.id) return null;
      const cached = this.liveUrls.get(song.id);
      if (cached) { song.streamUrl = cached; return cached; }
      try {
        const blob = await LocalAudioStore.get(song.id);
        if (!blob) return null;
        const url = URL.createObjectURL(blob);
        this.liveUrls.set(song.id, url);
        song.streamUrl = url;
        return url;
      } catch (e) {
        console.warn('[local] could not restore file:', e && e.message);
        return null;
      }
    },

    forget(id) {
      const url = this.liveUrls.get(id);
      if (url) {
        try { URL.revokeObjectURL(url); } catch (e) {}
        this.liveUrls.delete(id);
      }
      LocalAudioStore.remove(id).catch(() => {});
    },

    async handleFiles(fileList) {
      const audioFiles = Array.from(fileList).filter(f =>
        (f.type && f.type.startsWith('audio/')) || /\.(mp3|flac|wav|m4a|aac|ogg|oga|opus|wma)$/i.test(f.name));
      if (!audioFiles.length) {
        toast('No audio files detected');
        return;
      }

      const added = [];
      let storageFailed = false;

      for (const file of audioFiles) {
        const cleanName = file.name.replace(/\.[^/.]+$/, '');
        const parts = cleanName.split('-');
        const title = parts.length > 1 ? parts.slice(1).join('-').trim() : cleanName.trim();
        const channel = parts.length > 1 ? parts[0].trim() : 'Local Audio File';

        const song = {
          id: 'local_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
          title: title || file.name,
          channel: channel || 'Local File',
          duration: 0,
          thumbnail: '/icons/icon-192.png',
          streamUrl: null,
          // Kept so a re-download can restore the real extension; without it a
          // .flac import was saved back with no extension at all.
          fileName: file.name,
          isLocal: true
        };

        const url = URL.createObjectURL(file);
        this.liveUrls.set(song.id, url);
        song.streamUrl = url;
        song.duration = await readAudioDuration(url);

        if (this.persistable) {
          try {
            await LocalAudioStore.put(song.id, file);
          } catch (e) {
            // Usually a quota error on a large file. Keep the track playable
            // for this session rather than aborting the whole import.
            storageFailed = true;
            console.warn('[local] could not persist', file.name, e && e.message);
          }
        }

        this.localSongs.unshift(song);
        // Deliberately not addToQueue() — it toasts once per song.
        if (!queue.some(s => s.id === song.id)) queue.push(song);
        added.push(song);
      }

      if (this.localSongs.length > 100) {
        this.localSongs.slice(100).forEach(s => this.forget(s.id));
        this.localSongs = this.localSongs.slice(0, 100);
      }
      this.persist();

      updateQueueUI();
      renderLocalSongs();
      toast(`🎵 Added ${added.length} local track${added.length === 1 ? '' : 's'}`);
      if (storageFailed || !this.persistable) {
        toast('Some files could not be saved — they will only play this session.');
      }
      if (added.length && !isPlaying) playSong(added[0]);
    }
  };

  /* ================================================================
     SMART SLEEP TIMER MANAGER
     ================================================================ */
  const SleepTimerManager = {
    modal: null,
    timer: null,
    remainingSeconds: 0,
    isFadeStarted: false,
    fadeInterval: null,
    volumeBeforeFade: null,
    stopAfterTrack: false,

    init() {
      this.modal = $('#sleepModal');
      if (!this.modal) return;

      $('#sleepTimerBtn')?.addEventListener('click', () => this.openModal());
      $('#sleepCloseBtn')?.addEventListener('click', () => this.closeModal());
      $('#cancelSleepTimerBtn')?.addEventListener('click', () => this.cancelTimer());
      this.modal.addEventListener('click', (e) => { if (e.target === this.modal) this.closeModal(); });

      $$('.sleep-option-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const mins = btn.dataset.mins;
          if (mins === 'track') {
            this.setTimerTrackEnd();
          } else {
            this.startTimer(parseInt(mins));
          }
          // Marked *after* the call, not before: both startTimer and
          // setTimerTrackEnd begin with cancelTimer(), which clears every
          // .active — so highlighting first meant reopening the modal with a
          // timer running showed nothing selected.
          $$('.sleep-option-btn').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          this.closeModal();
        });
      });
    },

    openModal() {
      if (this.modal) this.modal.style.display = 'flex';
    },

    closeModal() {
      if (this.modal) this.modal.style.display = 'none';
    },

    startTimer(minutes) {
      this.cancelTimer();
      this.remainingSeconds = minutes * 60;
      this.isFadeStarted = false;
      this.updateUI();

      this.timer = setInterval(() => {
        if (this.remainingSeconds > 0) {
          this.remainingSeconds--;
          this.updateUI();

          if (this.remainingSeconds <= 30 && !this.isFadeStarted) {
            this.isFadeStarted = true;
            this.fadeVolumeOut();
          }
        } else {
          this.cancelTimer();
          PlaybackController.expectedPauseSource = 'sleep_timer';
          audioPlayer.pause();
          toast('🌙 Sleep Timer ended. Goodnight!');
        }
      }, 1000);

      toast(`🌙 Sleep timer set for ${minutes} minutes`);
    },

    setTimerTrackEnd() {
      this.cancelTimer();
      this.stopAfterTrack = true;
      const badge = $('#sleepBadge');
      if (badge) {
        badge.style.display = 'inline-block';
        badge.textContent = 'End';
      }
      toast('🌙 Music will stop after this track ends');
    },

    // Called from onEnd(). Returns true if playback should stop here instead of
    // advancing to the next track.
    consumeStopAfterTrack() {
      if (!this.stopAfterTrack) return false;
      this.stopAfterTrack = false;
      PlaybackController.expectedPauseSource = 'sleep_timer';
      audioPlayer.pause();
      const badge = $('#sleepBadge');
      if (badge) badge.style.display = 'none';
      $$('.sleep-option-btn').forEach(b => b.classList.remove('active'));
      toast('🌙 Track ended. Sleep timer activated.');
      return true;
    },

    fadeVolumeOut() {
      this.stopFade();
      const initialVol = audioPlayer.volume;
      // Remember where the volume was so it can be put back. Without this the
      // fade left the player near-silent forever, while the volume slider still
      // showed 80% because the app's `volume` value was never touched.
      this.volumeBeforeFade = initialVol;
      let steps = 30;
      this.fadeInterval = setInterval(() => {
        if (steps > 0 && audioPlayer.volume > 0.02) {
          audioPlayer.volume = Math.max(0, audioPlayer.volume - (initialVol / 30));
          steps--;
        } else {
          this.stopFade();
        }
      }, 1000);
    },

    // Stops the fade without restoring volume (used when the fade completes
    // naturally and the player is about to be paused anyway).
    stopFade() {
      if (this.fadeInterval) {
        clearInterval(this.fadeInterval);
        this.fadeInterval = null;
      }
    },

    // Puts the volume back to whatever the user actually has configured.
    restoreVolume() {
      this.stopFade();
      const target = typeof this.volumeBeforeFade === 'number' && this.volumeBeforeFade > 0.02
        ? this.volumeBeforeFade
        : volume;
      audioPlayer.volume = Math.max(0, Math.min(1, target));
      this.volumeBeforeFade = null;
      this.isFadeStarted = false;
      updateVolumeUI();
    },

    cancelTimer() {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.remainingSeconds = 0;
      this.stopAfterTrack = false;
      // The fade ran on its own interval that cancelTimer() never knew about, so
      // cancelling a timer mid-fade left the volume ramping down to zero.
      this.restoreVolume();
      const badge = $('#sleepBadge');
      if (badge) badge.style.display = 'none';
      const statusBar = $('#sleepStatusBar');
      if (statusBar) statusBar.style.display = 'none';
      $$('.sleep-option-btn').forEach(b => b.classList.remove('active'));
    },

    updateUI() {
      const mins = Math.floor(this.remainingSeconds / 60);
      const secs = this.remainingSeconds % 60;
      const str = `${String(mins).padStart(2,'0')}:${String(secs).padStart(2,'0')}`;

      const badge = $('#sleepBadge');
      if (badge) {
        badge.style.display = '';
        badge.textContent = `${mins}m`;
      }
      const display = $('#sleepTimerDisplay');
      if (display) display.textContent = str;
      const bar = $('#sleepStatusBar');
      if (bar) bar.style.display = 'flex';
    }
  };

  /* ================================================================
     ACCENT COLOR STUDIO & CUSTOM THEME ENGINE
     ================================================================ */
  const ThemeStudioManager = {
    colorMap: {
      indigo: { primary: '#D4AF37', glow: 'rgba(212, 175, 55, 0.28)', hover: '#F0CF65', ink: '#09090B', name: 'Brushed Gold' },
      cyan: { primary: '#2DD4BF', glow: 'rgba(45, 212, 191, 0.26)', hover: '#5EEAD4', ink: '#06201D', name: 'Aqua Cyan' },
      emerald: { primary: '#10B981', glow: 'rgba(16, 185, 129, 0.26)', hover: '#34D399', ink: '#052016', name: 'Emerald' },
      green: { primary: '#F59E0B', glow: 'rgba(245, 158, 11, 0.26)', hover: '#FBBF24', ink: '#171003', name: 'Warm Amber' },
      orange: { primary: '#F97316', glow: 'rgba(249, 115, 22, 0.26)', hover: '#FB923C', ink: '#1A0A02', name: 'Sunset Ember' },
      pink: { primary: '#EC4899', glow: 'rgba(236, 72, 153, 0.26)', hover: '#F472B6', ink: '#FFFFFF', name: 'Electric Rose' },
      purple: { primary: '#8B5CF6', glow: 'rgba(139, 92, 246, 0.28)', hover: '#A78BFA', ink: '#FFFFFF', name: 'Studio Violet' },
      red: { primary: '#EF4444', glow: 'rgba(239, 68, 68, 0.26)', hover: '#F87171', ink: '#FFFFFF', name: 'Crimson' }
    },

    init() {
      const savedColor = Storage.get('accent_color', 'indigo');
      this.applyAccent(savedColor);

      $$('.accent-dot').forEach(dot => {
        dot.addEventListener('click', () => {
          $$('.accent-dot').forEach(d => d.classList.remove('active'));
          dot.classList.add('active');
          const colorKey = dot.dataset.color;
          this.applyAccent(colorKey);
          Storage.set('accent_color', colorKey);
          toast(`🎨 Accent color updated to ${colorKey.toUpperCase()}`);
        });
      });
    },

    applyAccent(key) {
      const c = this.colorMap[key] || this.colorMap.indigo;
      const root = document.documentElement;
      const ink = c.ink || '#09090B';
      root.style.setProperty('--primary', c.primary);
      root.style.setProperty('--primary-glow', c.glow);
      root.style.setProperty('--primary-hover', c.hover);
      root.style.setProperty('--action', c.primary);
      root.style.setProperty('--action-text', ink);
      root.style.setProperty('--accent', c.primary);
      root.style.setProperty('--accent-light', c.hover || c.primary);
      root.style.setProperty('--accent-glow', c.glow);
      root.style.setProperty('--accent-gradient', `linear-gradient(135deg, ${c.primary}, ${c.hover || c.primary})`);

      if (document.body) {
        document.body.style.setProperty('--primary', c.primary);
        document.body.style.setProperty('--action', c.primary);
      }

      let dynStyle = document.getElementById('dynamic-theme-style');
      if (!dynStyle) {
        dynStyle = document.createElement('style');
        dynStyle.id = 'dynamic-theme-style';
        document.head.appendChild(dynStyle);
      }
      dynStyle.textContent = `
        :root, html, body, [data-theme="oled"], [data-theme="dark"] {
          --action: ${c.primary} !important;
          --action-text: ${ink} !important;
          --accent: ${c.primary} !important;
          --primary: ${c.primary} !important;
          --primary-hover: ${c.hover} !important;
          --accent-light: ${c.hover} !important;
          --accent-glow: ${c.glow} !important;
        }
      `;

      const activeDot = $(`.accent-dot[data-color="${key}"]`);
      if (activeDot) {
        $$('.accent-dot').forEach(d => d.classList.remove('active'));
        activeDot.classList.add('active');
      }
    }
  };

  /* ================================================================
     APPLE DYNAMIC ISLAND HEADER CAPSULE MANAGER
     ================================================================ */
  const DynamicIslandHeaderManager = {
    pill: null,
    artThumb: null,
    titleEl: null,
    artistEl: null,
    playIcon: null,
    pauseIcon: null,
    soundwaves: null,

    init() {
      this.pill = $('#dynamicIslandHeader');
      if (!this.pill) return;

      this.artThumb = $('#diArtThumb');
      this.titleEl = $('#diTitle');
      this.artistEl = $('#diArtist');
      this.playIcon = $('.di-play-icon');
      this.pauseIcon = $('.di-pause-icon');
      this.soundwaves = $('#diSoundwaves');

      $('#diPlayPauseBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        togglePlayPause();
      });

      $('#diNextBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        playNext();
      });

      $('#diEqBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        EqualizerManager.openModal();
      });
    },

    updateSong(song, playing) {
      if (!song) return;
      if (this.artThumb) this.artThumb.src = thumb(song);
      if (this.titleEl) this.titleEl.textContent = song.title || 'MusicFlow';
      if (this.artistEl) this.artistEl.textContent = song.channel || 'Now Playing';
      this.setPlaying(playing);
    },

    setPlaying(playing) {
      if (this.playIcon) this.playIcon.style.display = playing ? 'none' : '';
      if (this.pauseIcon) this.pauseIcon.style.display = playing ? '' : 'none';
      if (this.soundwaves) this.soundwaves.style.display = playing ? 'flex' : 'none';
    }
  };

  /* ================================================================
     AI SMART PLAYLIST & MOOD FLOW ENGINE
     ================================================================ */
  const MoodFlowManager = {
    currentStep: 1,
    answers: { emotion: null, activity: null, style: null, energy: 2 },
    customPrompt: '',
    customCount: 15,
    customLanguage: 'all',
    customEnergy: 2,
    currentTitle: '',
    currentEmoji: '✨',
    currentDescription: '',
    moodSongs: [],
    savedPresets: Storage.get('mood_presets', []),
    isGenerating: false,

    surprisePrompts: [
      'Late night Hindi romantic acoustic songs',
      '90s rock ballads for long road trips',
      'High energy gym phonk and beast mode beats',
      'Calm acoustic guitar indie coffee shop morning',
      'Top trending Punjabi party dance hits',
      'Deep focus instrumental study and coding beats',
      'Taylor Swift and Sabrina Carpenter emotional pop',
      'Chill lofi hip hop beats with gentle rainfall',
      '2000s Bollywood nostalgic love anthems',
      'Club dance electronic synthwave and EDM festival'
    ],

    moodQueries: {
      happy: ['happy upbeat songs', 'feel good music playlist', 'uplifting songs 2024'],
      sad: ['sad emotional songs', 'heartbreak songs playlist', 'emotional ballads'],
      chill: ['chill relaxing music', 'lofi chill beats', 'calm vibes playlist'],
      energetic: ['energetic workout music', 'high energy songs', 'pump up music'],
      focus: ['focus study music', 'deep concentration beats', 'alpha waves study'],
      romantic: ['romantic love songs', 'love songs playlist', 'romantic hindi songs'],
      party: ['party dance music', 'club bangers 2024', 'party anthems'],
      nostalgia: ['90s hits playlist', 'retro classic songs', 'old is gold songs'],
      sleep: ['sleep ambient music', 'calm sleep sounds', 'peaceful night music']
    },
    activityQueries: {
      coding: ['coding music beats', 'programming focus music'],
      driving: ['night driving songs', 'drive playlist songs'],
      workout: ['gym workout music', 'beast mode playlist'],
      morning: ['morning vibes music', 'good morning songs'],
      hangout: ['chill hangout songs', 'friends party playlist'],
      rainy: ['rainy day songs', 'monsoon songs playlist'],
      study: ['study music instrumental', 'exam study focus'],
      cooking: ['cooking vibes music', 'kitchen playlist happy']
    },
    styleQueries: {
      global_pop: ['top global pop hits 2024', 'billboard hot 100'],
      bollywood: ['latest bollywood songs 2024', 'hindi hit songs'],
      punjabi: ['punjabi songs latest hits', 'punjabi bhangra mix'],
      lofi: ['lofi hip hop beats study', 'lo-fi chill instrumental'],
      edm: ['edm festival music 2024', 'synthwave retro beats'],
      rock: ['rock music greatest hits', 'indie rock playlist'],
      rnb: ['r&b soul music playlist', 'smooth rnb vibes'],
      kpop: ['kpop hits 2024', 'best kpop songs playlist']
    },
    energyLabels: { 1: '🌙 Mellow', 2: '☀️ Balanced', 3: '⚡ Upbeat', 4: '🔥 Ultra Hype' },

    init() {
      const promptInput = $('#aiCustomPrompt');
      const clearBtn = $('#aiClearPromptBtn');

      promptInput?.addEventListener('input', () => {
        if (clearBtn) clearBtn.style.display = promptInput.value.trim() ? '' : 'none';
      });

      promptInput?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          $('#aiGenerateBtn')?.click();
        }
      });

      clearBtn?.addEventListener('click', () => {
        if (promptInput) {
          promptInput.value = '';
          promptInput.focus();
        }
        clearBtn.style.display = 'none';
      });

      $$('#aiInspireChips .ai-chip').forEach(chip => {
        chip.addEventListener('click', () => {
          const prompt = chip.dataset.prompt;
          if (promptInput) {
            promptInput.value = prompt;
            if (clearBtn) clearBtn.style.display = '';
          }
          this.generateCustomPlaylist({
            prompt,
            count: this.customCount,
            language: this.customLanguage,
            energy: this.customEnergy
          });
        });
      });

      $$('#aiCountSelector .ai-pill-opt').forEach(opt => {
        opt.addEventListener('click', () => {
          $$('#aiCountSelector .ai-pill-opt').forEach(o => o.classList.remove('active'));
          opt.classList.add('active');
          this.customCount = parseInt(opt.dataset.count) || 15;
        });
      });

      $('#aiLanguageSelect')?.addEventListener('change', (e) => {
        this.customLanguage = e.target.value;
      });

      $$('#aiEnergySelector .ai-pill-opt').forEach(opt => {
        opt.addEventListener('click', () => {
          $$('#aiEnergySelector .ai-pill-opt').forEach(o => o.classList.remove('active'));
          opt.classList.add('active');
          this.customEnergy = parseInt(opt.dataset.energy) || 2;
        });
      });

      $('#aiGenerateBtn')?.addEventListener('click', () => {
        const prompt = promptInput?.value.trim() || '';
        if (!prompt) {
          toast('Please enter a description or pick an idea for your playlist');
          promptInput?.focus();
          return;
        }
        this.generateCustomPlaylist({
          prompt,
          count: this.customCount,
          language: this.customLanguage,
          energy: this.customEnergy
        });
      });

      $('#aiSurpriseBtn')?.addEventListener('click', () => {
        const rand = this.surprisePrompts[Math.floor(Math.random() * this.surprisePrompts.length)];
        if (promptInput) {
          promptInput.value = rand;
          if (clearBtn) clearBtn.style.display = '';
        }
        toast(`🎲 Vibe selected: "${rand}"`);
        this.generateCustomPlaylist({
          prompt: rand,
          count: this.customCount,
          language: this.customLanguage,
          energy: this.customEnergy
        });
      });

      $('#regenMoodBtn')?.addEventListener('click', () => {
        const prompt = this.customPrompt || promptInput?.value.trim() || 'trending hits';
        this.generateCustomPlaylist({
          prompt,
          count: this.customCount,
          language: this.customLanguage,
          energy: this.customEnergy,
          autoPlay: false
        });
      });

      $$('.mood-quick-card').forEach(card => {
        card.addEventListener('click', () => {
          const mood = card.dataset.mood;
          this.quickMoodPlay(mood);
        });
      });

      $('#openMoodQuestionnaireBtn')?.addEventListener('click', () => this.openModal());
      $('#moodModalCloseBtn')?.addEventListener('click', () => this.closeModal());
      $('#moodQuestionnaireModal')?.addEventListener('click', (e) => {
        if (e.target === $('#moodQuestionnaireModal')) this.closeModal();
      });
      $('#moodNextBtn')?.addEventListener('click', () => this.nextStep());
      $('#moodBackBtn')?.addEventListener('click', () => this.prevStep());
      $('#moodRandomBtn')?.addEventListener('click', () => this.randomize());

      $('#moodEnergySlider')?.addEventListener('input', (e) => {
        const val = parseInt(e.target.value);
        this.answers.energy = val;
        $('#moodEnergyValue').textContent = this.energyLabels[val] || '';
      });

      document.addEventListener('click', (e) => {
        const chip = e.target.closest('.mood-option-chip');
        if (!chip) return;
        const panel = chip.closest('.mood-step-panel');
        if (!panel) return;
        panel.querySelectorAll('.mood-option-chip').forEach(c => c.classList.remove('selected'));
        chip.classList.add('selected');
      });
    },

    renderPage() {
      const sec = $('#savedMoodPresetsSection');
      const list = $('#savedMoodPresetsList');
      if (sec && list && this.savedPresets.length > 0) {
        sec.style.display = '';
        list.innerHTML = this.savedPresets.map((p, i) => `
          <button class="mood-preset-pill" data-idx="${i}">
            <span>${esc(p.emoji || '🎭')}</span>
            <span>${esc(p.label)}</span>
          </button>
        `).join('');
        list.querySelectorAll('.mood-preset-pill').forEach(pill => {
          pill.addEventListener('click', () => {
            const idx = parseInt(pill.dataset.idx);
            const preset = this.savedPresets[idx];
            if (preset) this.executePreset(preset);
          });
        });
      } else if (sec) {
        sec.style.display = 'none';
      }

      if (this.moodSongs.length > 0) {
        const resSec = $('#moodResultsSection');
        if (resSec) resSec.style.display = '';
        $('#aiResEmoji').textContent = this.currentEmoji || '✨';
        $('#moodResultsTitle').textContent = this.currentTitle || 'Your Custom Mix';
        $('#aiResDesc').textContent = this.currentDescription || `${this.moodSongs.length} tracks`;
        renderRecommendationCards($('#moodResultsGrid'), this.moodSongs, { removable: true });
      }
    },

    async generateCustomPlaylist(opts = {}) {
      const {
        prompt = '',
        count = 15,
        language = 'all',
        energy = 2,
        saveToLibrary = false,
        autoPlay = false
      } = opts;

      this.customPrompt = prompt;
      this.customCount = count;
      this.customLanguage = language;
      this.customEnergy = energy;
      this.isGenerating = true;

      const loader = $('#aiGeneratingLoader');
      const genBtn = $('#aiGenerateBtn');
      const resSec = $('#moodResultsSection');

      if (loader) loader.style.display = 'flex';
      if (genBtn) genBtn.disabled = true;
      if (resSec) resSec.style.display = 'none';
      $('#aiLoaderStatus').textContent = 'Crafting your playlist...';
      $('#aiLoaderSubtext').textContent = 'Analyzing custom choice and vibe...';

      let fetchedSongs = [];
      let smartTitle = '';
      let smartEmoji = '✨';
      let smartDesc = '';

      try {
        try {
          const controller = new AbortController();
          const tid = setTimeout(() => controller.abort(), 18000);
          const res = await fetch('/api/smart-playlist', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt, count, language, energy }),
            signal: controller.signal
          });
          clearTimeout(tid);
          if (res.ok) {
            const data = await res.json();
            if (data.songs && data.songs.length > 0) {
              fetchedSongs = data.songs;
              smartTitle = data.title;
              smartEmoji = data.emoji || '✨';
              smartDesc = data.description;
            }
          }
        } catch (err) {
          console.warn('[SmartPlaylist API fallback]', err);
        }

        if (fetchedSongs.length === 0) {
          $('#aiLoaderSubtext').textContent = 'Gathering top tracks from audio engines...';
          const candidateSongs = [];
          const queryVariants = [
            prompt,
            `${prompt} songs playlist`,
            language && language !== 'all' ? `${prompt} ${language} hits` : `${prompt} best hits`
          ].filter(Boolean);

          for (const q of queryVariants.slice(0, 3)) {
            try {
              const c = new AbortController();
              const t = setTimeout(() => c.abort(), 12000);
              const r = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: c.signal });
              clearTimeout(t);
              if (r.ok) {
                const data = await r.json();
                if (Array.isArray(data)) candidateSongs.push(...data);
              }
            } catch {}
          }

          if (candidateSongs.length < count) {
            try {
              const cloud = await CloudMusicEngine.search(prompt);
              if (Array.isArray(cloud) && cloud.length > 0) candidateSongs.push(...cloud);
            } catch {}
          }

          const seen = new Set();
          const unique = [];
          candidateSongs.forEach(s => {
            if (s && s.id && !seen.has(s.id)) {
              seen.add(s.id);
              const dur = Number(s.duration) || 0;
              if (!dur || (dur >= 30 && dur <= 1800)) {
                unique.push(s);
              }
            }
          });

          for (let i = unique.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [unique[i], unique[j]] = [unique[j], unique[i]];
          }

          fetchedSongs = unique.slice(0, count);

          const pLow = prompt.toLowerCase();
          if (/romantic|love|pyar|heart|ishq/.test(pLow)) { smartEmoji = '❤️'; smartTitle = 'Romantic Melodies'; }
          else if (/gym|workout|phonk|beast|hype/.test(pLow)) { smartEmoji = '🔥'; smartTitle = 'Gym Beast Mode'; }
          else if (/lofi|chill|relax|sleep|study|rain/.test(pLow)) { smartEmoji = '☕'; smartTitle = 'Late Night Chill'; }
          else if (/party|dance|edm|club/.test(pLow)) { smartEmoji = '🎉'; smartTitle = 'Ultimate Party Mix'; }
          else if (/sad|breakup|cry|pain|alone/.test(pLow)) { smartEmoji = '💔'; smartTitle = 'Sad & Emotional Mix'; }
          else if (/retro|90s|80s|2000s|nostalgia|old/.test(pLow)) { smartEmoji = '🕰️'; smartTitle = 'Golden Era Classics'; }
          else if (/punjabi|bhangra/.test(pLow)) { smartEmoji = '⚡'; smartTitle = 'Punjabi Fire Mix'; }
          else if (/bollywood|hindi/.test(pLow)) { smartEmoji = '🎶'; smartTitle = 'Bollywood Hits'; }
          else {
            const words = prompt.split(/\s+/).slice(0, 4).map(w => w.charAt(0).toUpperCase() + w.slice(1));
            smartEmoji = '✨';
            smartTitle = (words.join(' ') || 'Custom') + ' Mix';
          }
          smartDesc = `${fetchedSongs.length} tracks curated for "${prompt}"`;
        }

        if (fetchedSongs.length === 0) {
          try {
            const trending = await CloudMusicEngine.getTrending();
            fetchedSongs = (trending || []).slice(0, count);
            smartEmoji = '🔥';
            smartTitle = 'Trending Hits Mix';
            smartDesc = `${fetchedSongs.length} top trending tracks`;
          } catch {}
        }

        this.moodSongs = fetchedSongs;
        this.currentTitle = smartTitle;
        this.currentEmoji = smartEmoji;
        this.currentDescription = smartDesc;

        if (loader) loader.style.display = 'none';
        if (genBtn) genBtn.disabled = false;
        this.isGenerating = false;

        if (resSec) {
          resSec.style.display = '';
          $('#aiResEmoji').textContent = smartEmoji;
          $('#moodResultsTitle').textContent = smartTitle;
          $('#aiResDesc').textContent = smartDesc;
          renderRecommendationCards($('#moodResultsGrid'), this.moodSongs, { removable: true });
          resSec.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }

        if (saveToLibrary) {
          this.saveAsPlaylist(false);
        }

        if (autoPlay && this.moodSongs.length > 0) {
          this.playMoodMix();
          toast(`${smartEmoji} Playing "${smartTitle}" (${this.moodSongs.length} tracks)`);
        } else {
          toast(`${smartEmoji} Generated "${smartTitle}" with ${this.moodSongs.length} tracks!`);
        }

      } catch (err) {
        console.error('[GenerateCustomPlaylist Error]', err);
        if (loader) loader.style.display = 'none';
        if (genBtn) genBtn.disabled = false;
        this.isGenerating = false;
        toast('⚠️ Had an issue generating mix. Please try again.');
      }
    },

    async quickMoodPlay(mood) {
      const moodConfig = {
        happy: { prompt: 'Happy upbeat feel good songs', emoji: '😊', title: 'Happy & Upbeat Mix', energy: 3 },
        sad: { prompt: 'Sad emotional heartbreak ballads', emoji: '😢', title: 'Sad & Emotional Mix', energy: 1 },
        romantic: { prompt: 'Romantic love melodies acoustic', emoji: '❤️', title: 'Romantic Mix', energy: 2 },
        chill: { prompt: 'Chill relaxing lofi calm beats', emoji: '😌', title: 'Chill & Relaxed Mix', energy: 1 },
        energetic: { prompt: 'High energy workout motivation music', emoji: '💪', title: 'Energetic & Hyped Mix', energy: 4 },
        focus: { prompt: 'Deep focus concentration study beats', emoji: '🧠', title: 'Deep Focus Mix', energy: 2 },
        party: { prompt: 'Party dance hits club bangers', emoji: '🎉', title: 'Party & Dance Mix', energy: 4 },
        sleep: { prompt: 'Sleep calm ambient peaceful night music', emoji: '🌙', title: 'Zen & Sleep Mix', energy: 1 },
        nostalgia: { prompt: '90s 2000s classic retro hits', emoji: '🕰️', title: 'Nostalgic Retro Mix', energy: 2 }
      };

      const cfg = moodConfig[mood] || { prompt: `${mood} music playlist`, emoji: '🎭', title: `${mood.charAt(0).toUpperCase() + mood.slice(1)} Mix`, energy: 2 };
      
      const promptInput = $('#aiCustomPrompt');
      if (promptInput) {
        promptInput.value = cfg.prompt;
        const clearBtn = $('#aiClearPromptBtn');
        if (clearBtn) clearBtn.style.display = '';
      }

      await this.generateCustomPlaylist({
        prompt: cfg.prompt,
        count: this.customCount,
        language: this.customLanguage,
        energy: cfg.energy,
        autoPlay: true
      });
    },

    playMoodMix() {
      if (!this.moodSongs.length) { toast('No mood songs to play'); return; }
      queue = [...this.moodSongs];
      currentIndex = -1;
      updateQueueUI();
      playSong(queue[0]);
    },

    saveAsPlaylist(notify = true) {
      if (!this.moodSongs.length) { toast('No songs to save'); return; }
      const emoji = this.currentEmoji || '✨';
      const title = this.currentTitle || 'My Smart Playlist';
      const plName = `${emoji} ${title}`;
      const pl = { id: 'pl_' + Date.now(), name: plName, songs: [...this.moodSongs] };
      playlists.push(pl);
      Storage.set('playlists', playlists);
      renderLibrary();

      this.savedPresets.unshift({
        label: plName,
        emoji,
        prompt: this.customPrompt || title,
        timestamp: Date.now()
      });
      if (this.savedPresets.length > 10) this.savedPresets = this.savedPresets.slice(0, 10);
      Storage.set('mood_presets', this.savedPresets);

      if (notify) {
        toast(`💾 Saved "${plName}" (${this.moodSongs.length} tracks) to your Library!`);
      }
    },

    async executePreset(preset) {
      if (!preset) return;
      toast(`⚡ Replaying ${preset.label}...`);
      await this.generateCustomPlaylist({
        prompt: preset.prompt || preset.label,
        count: 15,
        energy: 2,
        autoPlay: true
      });
    },

    openModal() {
      this.currentStep = 1;
      this.answers = { emotion: null, activity: null, style: null, energy: 2 };
      this.updateStepUI();
      $('#moodQuestionnaireModal').style.display = 'flex';
      $('#moodGenerating').style.display = 'none';
      $('#moodNavActions').style.display = '';
      $$('.mood-option-chip').forEach(c => c.classList.remove('selected'));
      $('#moodEnergySlider').value = 2;
      $('#moodEnergyValue').textContent = this.energyLabels[2];
    },

    closeModal() {
      $('#moodQuestionnaireModal').style.display = 'none';
    },

    updateStepUI() {
      for (let i = 1; i <= 4; i++) {
        const panel = $(`#moodStep${i}`);
        if (panel) panel.style.display = i === this.currentStep ? '' : 'none';
      }
      $$('.mood-step-dot').forEach(dot => {
        const s = parseInt(dot.dataset.step);
        dot.classList.toggle('active', s === this.currentStep);
        dot.classList.toggle('completed', s < this.currentStep);
      });
      const backBtn = $('#moodBackBtn');
      if (backBtn) backBtn.style.display = this.currentStep > 1 ? '' : 'none';
      const nextBtn = $('#moodNextBtn');
      if (nextBtn) nextBtn.textContent = this.currentStep === 4 ? '⚡ Generate Mood Mix' : 'Next →';
    },

    getSelectedValue(stepNum) {
      const panel = $(`#moodStep${stepNum}`);
      if (!panel) return null;
      const sel = panel.querySelector('.mood-option-chip.selected');
      return sel ? sel.dataset.value : null;
    },

    nextStep() {
      if (this.currentStep === 1) {
        this.answers.emotion = this.getSelectedValue(1);
        if (!this.answers.emotion) { toast('Please select your mood'); return; }
      } else if (this.currentStep === 2) {
        this.answers.activity = this.getSelectedValue(2);
        if (!this.answers.activity) { toast('Please select your activity'); return; }
      } else if (this.currentStep === 3) {
        this.answers.style = this.getSelectedValue(3);
        if (!this.answers.style) { toast('Please select a music style'); return; }
      }

      if (this.currentStep < 4) {
        this.currentStep++;
        this.updateStepUI();
      } else {
        this.answers.energy = parseInt($('#moodEnergySlider')?.value || 2);
        this.closeModal();
        const emotion = this.answers.emotion || '';
        const activity = this.answers.activity || '';
        const style = this.answers.style || '';
        const combinedPrompt = `${emotion} ${activity} ${style} music playlist`.trim();
        this.generateCustomPlaylist({
          prompt: combinedPrompt,
          count: this.customCount,
          energy: this.answers.energy,
          autoPlay: true
        });
      }
    },

    prevStep() {
      if (this.currentStep > 1) {
        this.currentStep--;
        this.updateStepUI();
      }
    },

    randomize() {
      const steps = [1, 2, 3];
      steps.forEach(s => {
        const panel = $(`#moodStep${s}`);
        if (!panel) return;
        const chips = panel.querySelectorAll('.mood-option-chip');
        if (!chips.length) return;
        chips.forEach(c => c.classList.remove('selected'));
        const rand = chips[Math.floor(Math.random() * chips.length)];
        rand.classList.add('selected');
      });
      const randEnergy = Math.floor(Math.random() * 4) + 1;
      $('#moodEnergySlider').value = randEnergy;
      $('#moodEnergyValue').textContent = this.energyLabels[randEnergy];
      this.answers.energy = randEnergy;
      toast('🎲 Randomized! Click Next to generate.');

      this.answers.emotion = this.getSelectedValue(1);
      this.answers.activity = this.getSelectedValue(2);
      this.answers.style = this.getSelectedValue(3);

      this.currentStep = 4;
      this.updateStepUI();
    }
  };

  /* ================================================================
     VOICE ASSISTANT ("Hey My Ruby")
     ================================================================ */
  // Split in two on purpose: VoiceCommands is a pure transcript -> intent parser
  // that touches no browser API, so every phrasing in the spec is testable
  // without a microphone; VoiceAssistant owns the SpeechRecognition lifecycle
  // and does nothing clever with text.

  // Two wake lists, and the difference matters.
  //
  // STRICT is what always-on listening wakes on: a lead word ("hey", "ok", …)
  // followed by the name. The mic is open all day in that mode, so the bare name
  // is not enough — "ruby" turns up in lyrics, in the middle of sentences and in
  // whatever the recognizer makes of background noise, and a false wake while
  // music is playing is the worst thing this feature can do.
  //
  // The loose list adds the bare name and is only used once the phrase has been
  // stripped for parsing, where the tap on the mic (or an already-granted wake)
  // has said "I am talking to you". The name variants are the ways recognizers
  // actually mishear "Ruby"; keeping them costs one string compare each.
  const VOICE_WAKE_NAMES = ['ruby', 'rubi', 'rubby', 'ruuby', 'rubys', 'rube', 'rugby', 'robbie', 'rudy'];
  const VOICE_WAKE_LEADS = ['hey', 'hey my', 'hi', 'hello', 'ok', 'okay', 'yo'];
  const VOICE_WAKE_STRICT = [];
  for (let li = 0; li < VOICE_WAKE_LEADS.length; li++) {
    for (let ni = 0; ni < VOICE_WAKE_NAMES.length; ni++) {
      VOICE_WAKE_STRICT.push(VOICE_WAKE_LEADS[li] + ' ' + VOICE_WAKE_NAMES[ni]);
    }
  }
  const VOICE_WAKE = VOICE_WAKE_STRICT.concat(VOICE_WAKE_NAMES, ['my ruby']);

  // A mood word only counts as a mood when the whole request is about a vibe
  // ("play something relaxing", "play workout music"). "play Workout by Kanye"
  // names a track, so it has to stay a plain search — see moodOf().
  const VOICE_MOODS = [
    { re: /^(?:relax|relaxing|relaxed|chill|chilled|calm|calming|soothing|peaceful|lofi|lo fi|mellow)$/, q: 'relaxing chill lofi music', label: 'something relaxing' },
    { re: /^(?:workout|work out|gym|exercise|running|energetic|energy|pump up|hype)$/, q: 'gym workout motivation songs', label: 'workout music' },
    { re: /^(?:study|studying|focus|focused|concentration|coding|reading)$/, q: 'study music no lyrics deep focus', label: 'focus music' },
    { re: /^(?:party|dance|dancing|club)$/, q: 'party dance hits', label: 'party music' },
    { re: /^(?:sleep|sleepy|bedtime|ambient)$/, q: 'sleep calm ambient music', label: 'sleep music' },
    { re: /^(?:sad|emotional|heartbreak|melancholy)$/, q: 'sad emotional songs', label: 'sad songs' },
    { re: /^(?:happy|upbeat|cheerful|feel good|good mood)$/, q: 'happy upbeat feel good songs', label: 'happy songs' },
    { re: /^(?:romantic|romance|love)$/, q: 'romantic love songs', label: 'romantic songs' },
  ];

  const VoiceCommands = {
    clean(raw) {
      return String(raw == null ? '' : raw)
        .toLowerCase()
        .replace(/['‘’]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .replace(/ (?:please|thanks|thank you|for me)$/, '')
        .trim();
    },

    stripWake(text) {
      let best = '';
      for (let i = 0; i < VOICE_WAKE.length; i++) {
        const w = VOICE_WAKE[i];
        if ((text === w || text.indexOf(w + ' ') === 0) && w.length > best.length) best = w;
      }
      if (!best) return { text: text, woke: false };
      return { text: text.slice(best.length).trim(), woke: true };
    },

    wakeStrict(raw) {
      const t = this.clean(raw);
      if (!t) return false;
      for (let i = 0; i < VOICE_WAKE_STRICT.length; i++) {
        const w = VOICE_WAKE_STRICT[i];
        if (t === w || t.indexOf(w + ' ') === 0) return true;
      }
      return false;
    },

    moodOf(rest) {
      const m = /^(?:me )?(?:some |something |somethin |a bit of |a little )?(.+?)(?: (?:music|song|songs|tunes|tracks|beats|vibes|mix|playlist|stuff))?$/.exec(rest);
      if (!m) return null;
      const word = m[1].trim();
      for (let i = 0; i < VOICE_MOODS.length; i++) {
        if (VOICE_MOODS[i].re.test(word)) return VOICE_MOODS[i];
      }
      return null;
    },

    parse(raw) {
      const cleaned = this.clean(raw);
      if (!cleaned) return { intent: 'empty', text: '', woke: false };
      const woken = this.stripWake(cleaned);
      const t = woken.text;
      if (!t) return { intent: 'wake', text: '', woke: true };
      const R = (intent, extra) => {
        const out = { intent: intent, text: t, woke: woken.woke };
        if (extra) for (const k in extra) out[k] = extra[k];
        return out;
      };

      // ── Transport ──
      if (/^(?:play |go |skip )?(?:to )?next(?: song| track| one)?$/.test(t)
        || /^skip(?: this| it| ahead| forward| song| track| this song| this one)?$/.test(t)) return R('next');

      if (/^(?:play |go )?(?:to )?(?:previous|prev|last)(?: song| track| one)?$/.test(t)
        || /^(?:go )?back(?: a song| one song| a track| one)?$/.test(t)
        || /^(?:restart|replay)(?: this| this song| track| the song)?$/.test(t)) return R('previous');

      if (/^(?:pause|stop|halt|shh|be quiet)(?: it| this| music| the music| playback| playing| the song| the track)?$/.test(t)) return R('pause');

      if (/^(?:play|resume|continue|unpause|un pause|keep playing|carry on)(?: it| this| music| the music| playback| playing| the song| again)?$/.test(t)) return R('resume');

      // ── Favorites (must precede generic "shuffle" so "shuffle my liked songs" keeps intent='liked') ──
      if (/\b(?:liked|favou?rites?)\b/.test(t) && /\b(?:play|start|queue|shuffle|put on|listen to)\b/.test(t)) {
        return R('liked', { shuffle: /\bshuffle\b/.test(t) });
      }

      // ── Volume Controls ──
      if (/\b(?:volume (?:up|increase|higher|louder)|turn (?:it )?up|louder)\b/.test(t)) return R('volumeUp');
      if (/\b(?:volume (?:down|decrease|lower|quieter|softer)|turn (?:it )?down|quieter|softer)\b/.test(t)) return R('volumeDown');
      const volMatch = /\b(?:set )?volume (?:to )?(\d+)(?:%| percent)?\b|\bvolume (\d+)\b/.exec(t);
      if (volMatch) {
        const val = parseInt(volMatch[1] || volMatch[2], 10);
        if (!isNaN(val)) return R('volumeSet', { val: val });
      }
      if (/\b(?:max(?:imum)? volume|full volume|loudest)\b/.test(t)) return R('volumeSet', { val: 100 });
      if (/^(?:mute|silence)$/.test(t)) return R('mute');
      if (/^(?:unmute|un mute)$/.test(t)) return R('unmute');

      // ── Playback Modes & Speed ──
      if (/\bshuffle\b/.test(t)) return R(/\b(?:off|stop|no|disable)\b/.test(t) ? 'shuffleOff' : 'shuffle');
      if (/\b(?:repeat|loop)\b/.test(t)) return R(/\b(?:off|stop|no|disable)\b/.test(t) ? 'repeatOff' : 'repeat');

      const speedMatch = /\b(?:playback )?speed (?:to )?([0-9.]+)(?:x)?\b/.exec(t);
      if (speedMatch) {
        const s = parseFloat(speedMatch[1]);
        if (!isNaN(s) && s >= 0.25 && s <= 3.0) return R('speedSet', { speed: s });
      }
      if (/\b(?:faster|speed up)\b/.test(t)) return R('speedUp');
      if (/\b(?:slower|slow down)\b/.test(t)) return R('speedDown');
      if (/\b(?:normal speed|standard speed|speed 1x)\b/.test(t)) return R('speedSet', { speed: 1.0 });

      // ── Modals & Sheets ──
      if (/\b(?:show|open|view|display) lyrics\b/.test(t)) return R('lyricsShow');
      if (/\b(?:hide|close) lyrics\b/.test(t)) return R('lyricsHide');
      if (/\b(?:show|open|view) (?:queue|up next)\b/.test(t)) return R('queueShow');
      if (/\b(?:hide|close) queue\b/.test(t)) return R('queueHide');
      if (/\b(?:show|open) (?:equalizer|eq|audio settings|sound settings)\b/.test(t)) return R('eqShow');
      if (/\bbass boost(?:er)?\b/.test(t)) return R('bassBoost');

      const sleepMatch = /\b(?:sleep timer|timer) (?:for )?(\d+) (?:minutes|mins?)\b/.exec(t);
      if (sleepMatch) {
        const mins = parseInt(sleepMatch[1], 10);
        if (!isNaN(mins) && mins > 0) return R('sleepTimer', { mins: mins });
      }
      if (/\b(?:cancel|stop) (?:sleep )?timer\b/.test(t)) return R('sleepTimerCancel');

      if (/\b(?:open|fullscreen|maximize) player\b/.test(t)) return R('playerShow');
      if (/\b(?:close|minimize|collapse) player\b/.test(t)) return R('playerHide');

      // ── Actions & Playlists ──
      if (/\b(?:download|save) (?:this|this song|the song|audio)\b/.test(t)) return R('downloadAudio');
      if (/\b(?:download|save) video\b/.test(t)) return R('downloadVideo');
      if (/^(?:like|favourite|favorite|heart|love)(?: this| this song| the song| track)?$/.test(t)) return R('likeTrack');
      if (/^(?:unlike|unfavourite|remove from liked|dislike)$/.test(t)) return R('unlikeTrack');
      if (/^(?:add|save)\b.*\bto\b.*\bplaylists?$/.test(t)) return R('addToPlaylist');

      if (/\b(?:like|similar to) (?:this|it|that|this song|this one|this track|the current song)$/.test(t)
        && /\b(?:something|some|more|anything|songs?|music|stuff|tracks)\b/.test(t)) return R('similar');

      // ── Navigation ──
      if (/\b(?:go to|open) (?:home|main)\b/.test(t)) return R('navHome');
      if (/\b(?:go to|open) (?:search|explore|find)\b/.test(t)) return R('navSearch');
      if (/\b(?:go to|open) (?:library|my library|playlists)\b/.test(t)) return R('navLibrary');
      if (/\b(?:go to|open) (?:mood|moods|flow|ai dj)\b/.test(t)) return R('navMood');

      // ── Info & Help ──
      if (/^(?:whats (?:this|playing|the song|this song)|what song is (?:this|playing)|what is (?:this|this song|playing)|who sings this|name this song|current song|which song)$/.test(t)) return R('nowPlaying');
      if (/\b(?:how much time|remaining time|duration)\b/.test(t)) return R('timeRemaining');
      if (/^(?:help|what can you do|commands|what do you do)$/.test(t)) return R('help');
      if (/^(?:who are you|whats your name|what is your name)$/.test(t)) return R('aboutRuby');

      // ── Search & Play Queries ──
      const m = /^(play|put on|start|queue up|queue|search for|search|find|look for|listen to|i want to hear|i wanna hear) (.+)$/.exec(t);
      if (m) {
        const rest = m[2].replace(/^(?:me )?(?:the )?(?:song|track|album) (?:called |named )?/, '').trim();
        const mood = this.moodOf(rest);
        if (mood) return R('mood', { arg: mood.q, label: mood.label });
        if (!rest) return R('unknown');
        const lookOnly = /^(?:search for|search|find|look for)$/.test(m[1]);
        return R(lookOnly ? 'lookup' : 'search', { arg: rest.slice(0, 120) });
      }

      return R('unknown');
    },
  };

  /* ----- Picking the official version -----------------------------------
     /api/search returns YouTube's own ordering, which happily puts a "slowed +
     reverb" edit, a cover or a 1-hour loop above the real release. When a
     command is spoken there is no list to look at and no second chance, so the
     result has to be the right one first time.

     This is a client-side twin of scoreSong() in server.js, run over the
     results already in hand. Asking /api/smart-search for the same answer would
     be a second yt-dlp round trip for data we are holding. */
  const VOICE_BAD_RE = /karaoke|instrumental|ringtone|\bcovers?\b|reaction|slowed|reverb|8d audio|nightcore|sped up|mashup|tutorial|lesson|\d+\s*hours?\b|full album|jukebox|non ?stop|whatsapp status/i;
  const VOICE_OFFICIAL_RE = /official\s*(?:video|audio|music|lyric|lyrical|song)|full\s*(?:video|song)|original\s*soundtrack/i;
  const VOICE_LABEL_RE = /t-?series|sony music|zee music|\byrf\b|tips (?:official|music)|saregama|speed records|eros now|desi music factory|times music|white hill|vevo|warner (?:records|music)|universal music|columbia records|atlantic records|republic records|def jam|interscope|rca records/i;

  const VoicePick = {
    // i is the result's position in YouTube's order, used only to break ties.
    score(item, query, i) {
      if (!item || !item.id) return -Infinity;
      const title = String(item.title || '');
      const channel = String(item.channel || '');
      const hay = (title + ' ' + channel).toLowerCase();
      const words = String(query || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 1);
      let s = 0;

      if (words.length) {
        let hit = 0;
        for (let w = 0; w < words.length; w++) if (hay.indexOf(words[w]) >= 0) hit++;
        s += (hit / words.length) * 400;
        // Missing words are penalised on top of the ratio, or a wildly popular
        // track that happens to share half the title can out-score the song
        // that was actually asked for.
        if (hit < words.length) s -= (words.length - hit) * 120;
      }

      if (VOICE_LABEL_RE.test(channel)) s += 700;
      if (/-\s*topic$/i.test(channel.trim())) s += 550;   // YouTube's official-audio channels
      if (VOICE_OFFICIAL_RE.test(title)) s += 300;

      const views = Number(item.views) || 0;
      if (views > 0) s += Math.min(450, Math.log10(views + 1) * 50);

      // Duration is the cheapest way to spot a clip, a mix or an album rip.
      const dur = Number(item.duration) || 0;
      if (dur >= 80 && dur <= 450) s += 150;
      else if (dur > 600) s -= 350;
      else if (dur > 0 && dur < 50) s -= 250;

      if (VOICE_BAD_RE.test(title)) s -= 500;

      return s - (Number(i) || 0) * 4;
    },

    best(results, query) {
      if (!Array.isArray(results) || !results.length) return null;
      let bestItem = null, bestScore = -Infinity;
      for (let i = 0; i < results.length; i++) {
        const s = this.score(results[i], query, i);
        if (s > bestScore) { bestScore = s; bestItem = results[i]; }
      }
      // Every candidate can be -Infinity (all malformed), so fall back rather
      // than hand back null to a caller that already knows the list is non-empty.
      return bestItem || results[0];
    },
  };

  /* ----- Wake chime -----------------------------------------------------
     Two rising blips, so waking up is audible without looking at the screen.
     Its own AudioContext on purpose: EqualizerManager's is wired to the <audio>
     element and gives up permanently the moment a cross-origin track loads. */
  const VoiceChime = {
    ctx: null, unavailable: false,

    // Called from the click that switches voice on: an AudioContext built
    // outside a user gesture is born suspended, and a suspended context plays
    // silence with no error.
    prime() {
      if (this.unavailable) return;
      if (!this.ctx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) { this.unavailable = true; return; }
        try { this.ctx = new Ctx(); } catch (e) { this.unavailable = true; return; }
      }
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    },

    play(freqs, vol) {
      this.prime();
      const ctx = this.ctx;
      if (!ctx) return;
      try {
        let t = ctx.currentTime + 0.01;
        for (let i = 0; i < freqs.length; i++) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freqs[i], t);
          // Ramped rather than switched: a square edge on a sine is a click.
          gain.gain.setValueAtTime(0.0001, t);
          gain.gain.exponentialRampToValueAtTime(vol, t + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
          osc.connect(gain); gain.connect(ctx.destination);
          osc.start(t); osc.stop(t + 0.13);
          // stop() frees the node but not the edges. Without this a day of
          // waking up leaves a graph full of dead oscillators.
          osc.onended = () => { try { osc.disconnect(); gain.disconnect(); } catch (e) { /* already gone */ } };
          t += 0.12;
        }
      } catch (e) {
        // A chime is never worth failing a command over.
      }
    },

    wake() { this.play([784, 1175], 0.06); },   // gentle subtle chime
    off() { this.play([1175, 784], 0.04); },    // gentle subtle chime
  };

  const VOICE_IDLE_MS = 12000;      // command window: give up waiting after this much silence
  const VOICE_RESTART_MS = 250;
  const VOICE_MAX_RESTARTS = 8;     // budget, so a session that ends instantly can't spin
  const VOICE_BACKOFF_MS = 30000;   // ...and always-on then retries slowly instead of dying
  const VOICE_WATCHDOG_MS = 20000;  // background tabs throttle timers; this is the safety net
  const VOICE_HUD_MS = 2800;

  const VoiceAssistant = {
    inited: false, supported: false, disabled: false,
    mode: 'off',
    always: false,
    sessionOpen: false,
    turn: 0,
    rec: null, restarts: 0,
    idleTimer: null, restartTimer: null, hudTimer: null, watchdog: null,
    btn: null, mobileBtn: null, hud: null, stateEl: null, heardEl: null,

    get active() { return this.mode !== 'off'; },

    _ui(method, ...args) {
      if (typeof RubyVoiceUI !== 'undefined' && typeof RubyVoiceUI[method] === 'function') {
        RubyVoiceUI[method](...args);
      }
    },

    init() {
      if (this.inited) return;
      this.inited = true;
      this.btn = $('#voiceBtn');
      this.mobileBtn = $('#mobileRubyBtn');
      this.hud = $('#voiceHud');
      this.stateEl = $('#voiceHudState');
      this.heardEl = $('#voiceHudHeard');

      const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (Rec) {
        try {
          const rec = new Rec();
          rec.lang = 'en-US';
          rec.continuous = true;
          rec.interimResults = true;
          rec.maxAlternatives = 1;
          rec.onresult = (e) => this.onResult(e);
          rec.onerror = (e) => this.onError(e);
          rec.onend = () => this.onEnd();
          this.rec = rec;
        } catch (err) {
          console.warn('[VoiceAssistant] WebSpeech init error:', err);
          this.rec = null;
        }
      }

      this.supported = !!this.rec || (typeof window.MusicFlowAndroid !== 'undefined');
      if (!this.supported) {
        if (this.btn) this.btn.style.display = 'none';
        if (this.mobileBtn) this.mobileBtn.style.display = 'none';
        return;
      }

      this.always = Storage.get('voiceAlwaysOn', false) === true;

      if (this.btn) this.btn.addEventListener('click', () => this.toggle());
      if (this.mobileBtn) {
        this.mobileBtn.addEventListener('click', () => {
          this._ui('open');
          this.start();
        });
      }
      $('#searchMicBtn')?.addEventListener('click', () => {
        this._ui('open');
        this.start();
      });
      $('#voiceHudClose')?.addEventListener('click', () => this.standDown());

      this.watchdog = setInterval(() => this.check(), VOICE_WATCHDOG_MS);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) this.check(); });

      // Automatically arm always-on listening
      this.autoStart();
      this.paintButton();
    },

    toggle() {
      if (this.mode === 'off') this.enable();
      else this.disable();
    },

    enable() {
      if (!this.supported || this.disabled) return;
      this.setAlways(true);
      VoiceChime.prime();
      this.start();
      this._ui('open');
      toast('🎙 Always listening — say “Hey Ruby”');
    },

    disable() {
      this.setAlways(false);
      this.stop();
      VoiceChime.off();
      this._ui('setListening', false);
      toast('🎙 Voice off');
    },

    setAlways(on) {
      this.always = !!on;
      Storage.setLocal('voiceAlwaysOn', this.always);
      const toggle = $('#rubyAlwaysOnToggle');
      if (toggle) toggle.checked = this.always;
      this.paintButton();
    },

    autoStart() {
      if (!this.always || this.disabled) return;
      if (window.MusicFlowAndroid) {
        // In native APK: only start on explicit command or tap
        return;
      }
      const perms = navigator.permissions;
      if (perms && typeof perms.query === 'function') {
        let query;
        try { query = perms.query({ name: 'microphone' }); } catch (err) { return; }
        if (query && typeof query.then === 'function') {
          query.then((status) => {
            if (status && status.state === 'granted') {
              if (this.mode === 'off' && !this.disabled) {
                this.arm();
                this.primeOnGesture();
              }
            } else {
              this.primeOnGesture();
            }
          }).catch(() => { this.primeOnGesture(); });
          return;
        }
      }
      this.primeOnGesture();
    },

    primeOnGesture() {
      const handler = () => {
        VoiceChime.prime();
        if (this.always && this.mode === 'off' && !this.disabled) {
          this.arm();
        }
      };
      document.addEventListener('pointerdown', handler, { once: true, passive: true });
      document.addEventListener('keydown', handler, { once: true, passive: true });
    },

    arm() {
      if (this.disabled) return;
      this.mode = 'wake';
      this.paintButton();
      this.openMic();
    },

    start() {
      if (!this.supported || this.disabled || this.mode === 'command') return;
      this.restarts = 0;
      this.mode = 'command';
      this.paintButton();
      this.paint('listening', 'Listening…', 'Say “Hey Ruby, play Kesariya”');
      this._ui('setListening', true);
      if (!this.openMic()) {
        this.mode = this.always ? 'wake' : 'off';
        this.paintButton();
        this.paint('error', 'Mic is busy', 'Trying again in a moment');
        this._ui('setListening', false);
        this.autoHide();
        if (this.always) this.scheduleRestart(VOICE_BACKOFF_MS);
        return;
      }
      this.armIdle();
    },

    openMic() {
      if (this.disabled) return false;
      if (window.MusicFlowAndroid && typeof window.MusicFlowAndroid.startNativeSpeech === 'function') {
        this.sessionOpen = true;
        try {
          window.MusicFlowAndroid.startNativeSpeech(this.always);
        } catch(e) {}
        this.paintButton();
        return true;
      }
      if (!this.rec) return false;
      if (this.sessionOpen) return true;
      try {
        this.rec.start();
        this.sessionOpen = true;
        this.paintButton();
        return true;
      } catch (err) {
        return false;
      }
    },

    check() {
      if (this.mode === 'off' || this.disabled) return;
      if (this.restartTimer) return;
      this.openMic();
    },

    closeMic() {
      this.mode = 'off';
      this.sessionOpen = false;
      this.clearTimer('idleTimer');
      this.clearTimer('restartTimer');
      this.paintButton();
      this._ui('setListening', false);
      if (window.MusicFlowAndroid && typeof window.MusicFlowAndroid.stopNativeSpeech === 'function') {
        try { window.MusicFlowAndroid.stopNativeSpeech(); } catch(e) {}
      }
      if (this.rec) { try { this.rec.stop(); } catch (err) {} }
    },

    stop(msg) {
      this.closeMic();
      if (msg) { this.paint('done', msg, ''); this.autoHide(); }
      else this.hide();
    },

    standDown(msg) {
      if (this.always && !this.disabled && this.mode !== 'off') {
        this.mode = 'wake';
        this.clearTimer('idleTimer');
        this.paintButton();
        this._ui('setListening', false);
        if (msg) { this.paint('done', msg, ''); this.autoHide(); }
        else this.hide();
        return;
      }
      this.stop(msg);
    },

    speak(text) {
      if (!text) return;
      try {
        if (window.MusicFlowAndroid && typeof window.MusicFlowAndroid.speakText === 'function') {
          window.MusicFlowAndroid.speakText(text);
          return;
        }
        if ('speechSynthesis' in window) {
          window.speechSynthesis.cancel();
          const u = new SpeechSynthesisUtterance(text);
          u.rate = 1.05;
          u.pitch = 1.05;
          window.speechSynthesis.speak(u);
        }
      } catch(e) {}
    },

    handleNativeSpeech(type, data) {
      if (type === 'onReady') {
        this.sessionOpen = true;
        this.paintButton();
        this._ui('setListening', true);
      } else if (type === 'onBeginning') {
        this._ui('setListening', true);
      } else if (type === 'onPartial') {
        if (this.mode === 'wake') {
          if (VoiceCommands.wakeStrict(data)) {
            this.wakeUp();
          }
        } else {
          this.armIdle();
          this.paint('listening', 'Listening…', '“' + data + '”');
        }
      } else if (type === 'onResult') {
        this._ui('setListening', false);
        this.handle(data);
      } else if (type === 'onError') {
        this._ui('setListening', false);
        if (this.mode !== 'wake') {
          this.onError({ error: data });
        }
      }
    },

    onResult(e) {
      const res = e && e.results;
      if (!res || !res.length) return;
      let text = '', isFinal = false;
      for (let i = e.resultIndex || 0; i < res.length; i++) {
        const alt = res[i] && res[i][0];
        if (!alt) continue;
        text += (text ? ' ' : '') + (alt.transcript || '');
        if (res[i].isFinal) isFinal = true;
      }
      text = text.trim();
      if (!text) return;
      this.restarts = 0;
      if (this.mode === 'wake') {
        if (!VoiceCommands.wakeStrict(text)) return;
        this.wakeUp();
        if (!isFinal) return;
      }
      if (!isFinal) {
        this.armIdle();
        this.paint('listening', 'Listening…', '“' + text + '”');
        return;
      }
      this.handle(text);
    },

    wakeUp() {
      this.mode = 'command';
      this.restarts = 0;
      this.turn++;
      this.paintButton();
      VoiceChime.wake();
      this._ui('open');
      this.paint('listening', 'Listening…', 'Go ahead, I am listening…');
      this.armIdle();
    },

    async handle(text) {
      const cmd = VoiceCommands.parse(text);
      if (cmd.intent === 'empty') return;
      if (cmd.intent === 'wake') {
        this.armIdle();
        this.paint('listening', 'Listening…', 'Go ahead');
        this._ui('open');
        return;
      }

      const turn = ++this.turn;
      this.paint('working', 'Working…', '“' + text + '”');
      this._ui('setTranscript', '“' + text + '”');
      this._ui('setListening', false);

      if (this.always && this.mode !== 'off') {
        this.mode = 'wake';
        this.clearTimer('idleTimer');
        this.paintButton();
      } else {
        this.closeMic();
      }

      let msg;
      try {
        msg = await this.execute(cmd);
      } catch (err) {
        console.error('[VoiceAssistant] execute error:', err);
        msg = 'That did not work';
      }

      if (!msg) {
        if (turn === this.turn) this.hide();
        return;
      }

      if (turn === this.turn) {
        this.paint(cmd.intent === 'unknown' ? 'error' : 'done', msg, '“' + text + '”');
        this._ui('setResponse', msg);
        this.autoHide();
      }
      toast('💎 ' + msg);
    },

    async execute(cmd) {
      switch (cmd.intent) {
        case 'next':
          playNext();
          this.speak('Skipping to next song');
          return 'Next song';

        case 'previous':
          playPrev();
          this.speak('Playing previous song');
          return 'Previous song';

        case 'pause':
          if (typeof YouTubeDirectPlayer !== 'undefined' && YouTubeDirectPlayer.isActive && isPlaying) {
            YouTubeDirectPlayer.pause();
            this.speak('Paused');
            return 'Paused';
          }
          if (audioPlayer && audioPlayer.src && !audioPlayer.paused) {
            audioPlayer.pause();
            this.speak('Paused');
            return 'Paused';
          }
          this.speak('Already paused');
          return 'Already paused';

        case 'resume':
          if (typeof YouTubeDirectPlayer !== 'undefined' && YouTubeDirectPlayer.isActive) {
            if (!isPlaying) YouTubeDirectPlayer.resume();
            this.speak('Resuming playback');
            return 'Playing';
          }
          if (audioPlayer && audioPlayer.src && currentIndex >= 0) {
            if (audioPlayer.paused) togglePlayPause();
            this.speak('Resuming playback');
            return 'Playing';
          }
          startPersonalizedRadio();
          this.speak('Starting your music flow');
          return 'Starting your radio';

        case 'volumeUp': {
          const cur = (typeof volume === 'number' ? volume : 0.8);
          const next = Math.min(1.0, Math.round((cur + 0.15) * 100) / 100);
          if (typeof setVolume === 'function') setVolume(next);
          const pct = Math.round(next * 100);
          this.speak(`Volume ${pct}%`);
          return `Volume set to ${pct}%`;
        }

        case 'volumeDown': {
          const cur = (typeof volume === 'number' ? volume : 0.8);
          const next = Math.max(0.0, Math.round((cur - 0.15) * 100) / 100);
          if (typeof setVolume === 'function') setVolume(next);
          const pct = Math.round(next * 100);
          this.speak(`Volume ${pct}%`);
          return `Volume set to ${pct}%`;
        }

        case 'volumeSet': {
          const pct = Math.max(0, Math.min(100, cmd.val));
          const vol = pct / 100;
          if (typeof setVolume === 'function') setVolume(vol);
          this.speak(`Volume ${pct}%`);
          return `Volume set to ${pct}%`;
        }

        case 'mute': {
          if (typeof setVolume === 'function') setVolume(0);
          this.speak('Muted');
          return 'Muted';
        }

        case 'unmute': {
          if (typeof setVolume === 'function') setVolume(0.8);
          this.speak('Unmuted');
          return 'Unmuted';
        }

        case 'shuffle':
          if (!isShuffle) toggleShuffle();
          this.speak('Shuffle turned on');
          return 'Shuffle on';

        case 'shuffleOff':
          if (isShuffle) toggleShuffle();
          this.speak('Shuffle turned off');
          return 'Shuffle off';

        case 'repeat':
          if (repeatMode === 'off') toggleRepeat();
          this.speak('Repeat is on');
          return 'Repeat on';

        case 'repeatOff':
          if (repeatMode !== 'off') toggleRepeat();
          this.speak('Repeat is off');
          return 'Repeat off';

        case 'speedSet':
          if (typeof SpeedController !== 'undefined' && SpeedController.apply) SpeedController.apply(cmd.speed);
          else if (audioPlayer) audioPlayer.playbackRate = cmd.speed;
          this.speak(`Speed set to ${cmd.speed}x`);
          return `Playback speed ${cmd.speed}x`;

        case 'speedUp': {
          const cur = (typeof SpeedController !== 'undefined' ? SpeedController.current : null) || (audioPlayer ? audioPlayer.playbackRate : 1.0) || 1.0;
          const next = Math.min(2.0, Math.round((cur + 0.25) * 100) / 100);
          if (typeof SpeedController !== 'undefined' && SpeedController.apply) SpeedController.apply(next);
          else if (audioPlayer) audioPlayer.playbackRate = next;
          this.speak(`Speed ${next}x`);
          return `Playback speed ${next}x`;
        }

        case 'speedDown': {
          const cur = (typeof SpeedController !== 'undefined' ? SpeedController.current : null) || (audioPlayer ? audioPlayer.playbackRate : 1.0) || 1.0;
          const next = Math.max(0.5, Math.round((cur - 0.25) * 100) / 100);
          if (typeof SpeedController !== 'undefined' && SpeedController.apply) SpeedController.apply(next);
          else if (audioPlayer) audioPlayer.playbackRate = next;
          this.speak(`Speed ${next}x`);
          return `Playback speed ${next}x`;
        }

        case 'lyricsShow':
          $('#sfpLyricsBtn')?.click();
          this.speak('Showing synced lyrics');
          return 'Lyrics opened';

        case 'lyricsHide':
          $('#sfpLyricsOverlayClose')?.click();
          this.speak('Hiding lyrics');
          return 'Lyrics closed';

        case 'queueShow':
          $('#queueToggleBtn')?.click();
          this.speak('Opening queue');
          return 'Queue opened';

        case 'queueHide':
          $('#queueCloseBtn')?.click();
          this.speak('Closing queue');
          return 'Queue closed';

        case 'eqShow':
          $('#eqBtn')?.click();
          this.speak('Opening 10-band sound equalizer');
          return 'Equalizer opened';

        case 'bassBoost': {
          const presetBtn = document.querySelector('[data-preset="bass-boost"]') || document.querySelector('[data-preset="bass"]');
          if (presetBtn) presetBtn.click();
          this.speak('Bass boost activated');
          return 'Bass boost applied';
        }

        case 'sleepTimer':
          if (typeof SleepTimerManager !== 'undefined' && SleepTimerManager.setDuration) {
            SleepTimerManager.setDuration(cmd.mins);
            this.speak(`Sleep timer set for ${cmd.mins} minutes`);
            return `Sleep timer: ${cmd.mins} minutes`;
          }
          return 'Sleep timer not available';

        case 'sleepTimerCancel':
          if (typeof SleepTimerManager !== 'undefined' && SleepTimerManager.cancel) {
            SleepTimerManager.cancel();
            this.speak('Sleep timer cancelled');
            return 'Sleep timer cancelled';
          }
          return 'Timer cancelled';

        case 'playerShow':
          SpotifyMobileController.openFullscreen();
          return 'Player opened';

        case 'playerHide':
          SpotifyMobileController.closeFullscreen();
          return 'Player minimized';

        case 'likeTrack':
          if (currentSong) {
            if (!isLiked(currentSong.id)) toggleLike(currentSong);
            updateLikeBtn();
            SpotifyMobileController.updateLike();
            this.speak(`Saved ${currentSong.title} to your liked songs`);
            return `Saved “${currentSong.title}” to Liked Songs`;
          }
          return 'Nothing is playing';

        case 'unlikeTrack':
          if (currentSong) {
            if (isLiked(currentSong.id)) toggleLike(currentSong);
            updateLikeBtn();
            SpotifyMobileController.updateLike();
            this.speak('Removed from liked songs');
            return 'Removed from Liked Songs';
          }
          return 'Nothing is playing';

        case 'downloadAudio':
          if (currentSong) {
            if (typeof downloadSong === 'function') downloadSong(currentSong);
            else $('#downloadBtn')?.click();
            this.speak(`Downloading ${currentSong.title}`);
            return `Downloading “${currentSong.title}”`;
          }
          return 'Nothing to download';

        case 'downloadVideo':
          if (currentSong) {
            if (typeof downloadSong === 'function') downloadSong(currentSong, false, 'video');
            this.speak(`Downloading video for ${currentSong.title}`);
            return `Downloading video for “${currentSong.title}”`;
          }
          return 'Nothing to download';

        case 'liked':
          if (!likedSongs.length) {
            this.speak('You do not have any liked songs yet');
            return 'No liked songs yet';
          }
          if (cmd.shuffle && !isShuffle) toggleShuffle();
          playLikedSongs();
          this.speak('Playing your liked songs');
          return 'Playing your liked songs';

        case 'similar': {
          if (!currentSong) return 'Nothing is playing';
          const artist = SuggestionEngine.cleanArtist(currentSong.channel || '');
          const seed = artist || String(currentSong.title || '').slice(0, 60);
          if (!seed) return 'Nothing is playing';
          this.speak('Finding tracks like this one');
          return await this.searchAndPlay(seed + ' similar songs mix', 'Songs like this one');
        }

        case 'addToPlaylist':
          if (!currentSong) return 'Nothing is playing';
          openAddToPlaylist(currentSong);
          this.speak('Select a playlist');
          return 'Pick a playlist';

        case 'nowPlaying':
          if (currentSong) {
            const artistName = currentSong.channel || 'artist';
            const rep = `Now playing ${currentSong.title} by ${artistName}`;
            this.speak(rep);
            return rep;
          }
          this.speak('Nothing is playing right now');
          return 'Nothing is playing';

        case 'timeRemaining':
          if (audioPlayer && audioPlayer.duration) {
            const left = Math.max(0, audioPlayer.duration - audioPlayer.currentTime);
            const m = Math.floor(left / 60);
            const s = Math.floor(left % 60);
            const reply = `${m} minutes and ${s} seconds remaining`;
            this.speak(reply);
            return reply;
          }
          return 'Duration not available';

        case 'navHome':
          navigateTo('home');
          this.speak('Home');
          return 'Home';

        case 'navSearch':
          navigateTo('search');
          this.speak('Search');
          return 'Search';

        case 'navLibrary':
          navigateTo('library');
          this.speak('Your Library');
          return 'Your Library';

        case 'navMood':
          navigateTo('mood');
          this.speak('Smart Flow');
          return 'Mood Flow';

        case 'help': {
          const h = 'You can ask me to play any song or artist, like Kesariya or Arijit Singh. You can say pause, next, volume up, show lyrics, open queue, sleep timer, or shuffle.';
          this.speak(h);
          this._ui('open');
          return h;
        }

        case 'aboutRuby': {
          const ab = "I am Ruby, your personal AI music assistant in MusicFlow. I'm always listening and ready to play your music!";
          this.speak(ab);
          return ab;
        }

        case 'mood': {
          this.speak(`Playing ${cmd.label}`);
          return await this.searchAndPlay(cmd.arg, 'Playing ' + cmd.label);
        }

        case 'search': {
          this.speak(`Playing ${cmd.arg}`);
          return await this.searchAndPlay(cmd.arg, 'Playing “' + cmd.arg + '”');
        }

        case 'lookup': {
          this.runSearchUI(cmd.arg);
          await doSearch(cmd.arg, { save: true });
          this.speak(`Here are the results for ${cmd.arg}`);
          return 'Results for “' + cmd.arg + '”';
        }

        default:
          this.speak('Sorry, I did not catch that. Try saying play Kesariya');
          return cmd.text ? 'Sorry, I cannot do “' + cmd.text + '”' : 'Did not catch that';
      }
    },

    runSearchUI(query) {
      if (searchInput) searchInput.value = query;
      if (searchClear) searchClear.classList.add('visible');
      SuggestionEngine.close();
      navigateTo('search');
    },

    async searchAndPlay(query, label) {
      this.runSearchUI(query);
      await doSearch(query, { save: true });
      if (searchResults && searchResults.length) {
        const best = VoicePick.best(searchResults, query);
        playAllResults(best);
        return label;
      }
      return 'No results for that';
    },

    onError(e) {
      const code = (e && e.error) || 'unknown';
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        this.disabled = true;
        this.closeMic();
        this.paint('error', 'Microphone blocked', 'Allow mic access in settings');
        this._ui('setResponse', 'Microphone blocked — allow access in settings');
        this.autoHide();
        toast('🎙 Microphone blocked — allow access to use voice');
        return;
      }
      if (code === 'no-speech' || code === 'aborted') return;
      if (this.mode === 'wake') return;
      this.paint('error', code === 'network' ? 'Voice needs a connection' : 'Did not catch that', '');
    },

    onEnd() {
      this.sessionOpen = false;
      if (this.mode === 'off' || this.disabled) { this.paintButton(); return; }
      if (this.restarts >= VOICE_MAX_RESTARTS) {
        if (this.always) {
          this.restarts = 0;
          this.mode = 'wake';
          this.paintButton();
          this.scheduleRestart(VOICE_BACKOFF_MS);
          return;
        }
        this.stop('Voice paused — tap the mic to resume');
        return;
      }
      this.restarts++;
      this.scheduleRestart(VOICE_RESTART_MS);
    },

    scheduleRestart(ms) {
      this.clearTimer('restartTimer');
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        if (this.mode === 'off' || this.disabled) return;
        if (!this.openMic() && !this.always) this.stop('Mic unavailable');
      }, ms);
    },

    armIdle() {
      this.clearTimer('idleTimer');
      this.idleTimer = setTimeout(() => {
        this.idleTimer = null;
        this.standDown(this.always ? '' : 'Stopped listening');
      }, VOICE_IDLE_MS);
    },

    clearTimer(name) { if (this[name]) { clearTimeout(this[name]); this[name] = null; } },

    paintButton() {
      const isArmed = this.mode === 'wake';
      const isActive = this.mode === 'command';
      if (this.btn) {
        this.btn.classList.toggle('armed', isArmed);
        this.btn.classList.toggle('active', isActive);
      }
      if (this.mobileBtn) {
        this.mobileBtn.classList.toggle('armed', isArmed);
        this.mobileBtn.classList.toggle('active', isActive);
      }
    },

    paint(state, stateText, heard) {
      if (this.hud) {
        this.clearTimer('hudTimer');
        this.hud.style.display = '';
        this.hud.dataset.state = state;
        if (this.stateEl) this.stateEl.textContent = stateText;
        if (this.heardEl && heard !== undefined) this.heardEl.textContent = heard;
      }
      this._ui('setTranscript', heard || stateText);
      this._ui('setResponse', stateText);
      this._ui('setListening', state === 'listening');
    },

    autoHide() {
      this.hudTimer = setTimeout(() => { this.hudTimer = null; this.hide(); }, VOICE_HUD_MS);
    },

    hide() {
      if (this.hud) this.hud.style.display = 'none';
    },
  };

  // Expose VoiceAssistant to window for native APK bridge
  window.VoiceAssistant = VoiceAssistant;
  window.MusicFlowNativeSpeech = {
    handleNativeSpeechEvent: function(type, data) {
      if (window.VoiceAssistant && typeof window.VoiceAssistant.handleNativeSpeech === 'function') {
        window.VoiceAssistant.handleNativeSpeech(type, data);
      }
    }
  };

  /* ================================================================
     RUBY VOICE UI CONTROLLER (Interactive Glassmorphic Bottom Sheet)
     ================================================================ */
  const RubyVoiceUI = {
    inited: false,
    modal: null,
    transcriptEl: null,
    responseEl: null,
    orb: null,
    alwaysToggle: null,

    init() {
      if (this.inited) return;
      this.inited = true;
      this.modal = $('#rubyVoiceModal');
      this.transcriptEl = $('#rubyLiveTranscript');
      this.responseEl = $('#rubyAiResponse');
      this.orb = $('#rubyOrb');
      this.alwaysToggle = $('#rubyAlwaysOnToggle');

      $('#rubyCloseBtn')?.addEventListener('click', () => this.close());
      this.modal?.addEventListener('click', (e) => {
        if (e.target === this.modal) this.close();
      });

      $('#rubyManualMicBtn')?.addEventListener('click', () => {
        VoiceAssistant.start();
      });

      this.orb?.addEventListener('click', () => {
        VoiceAssistant.start();
      });

      if (this.alwaysToggle) {
        this.alwaysToggle.checked = VoiceAssistant.always;
        this.alwaysToggle.addEventListener('change', (e) => {
          VoiceAssistant.setAlways(e.target.checked);
          if (e.target.checked) {
            VoiceAssistant.arm();
            toast('💎 Ruby always-on listening enabled');
          } else {
            VoiceAssistant.closeMic();
            toast('Ruby voice switched off');
          }
        });
      }

      $$('.ruby-chip').forEach(btn => {
        btn.addEventListener('click', () => {
          const cmdText = btn.dataset.cmd;
          if (cmdText) {
            this.setTranscript('“' + cmdText + '”');
            VoiceAssistant.handle(cmdText);
          }
        });
      });
    },

    open() {
      if (!this.inited) this.init();
      if (!this.modal) return;
      this.modal.style.display = 'flex';
      requestAnimationFrame(() => {
        this.modal.classList.add('active');
        this.modal.setAttribute('aria-hidden', 'false');
      });
      VoiceChime.wake();
      this.setListening(VoiceAssistant.supported && !VoiceAssistant.disabled);
      this.setTranscript('Listening for command…');
      this.setResponse('Say “Play Kesariya”, “Volume 80%”, or “Show lyrics”');
    },

    close() {
      if (!this.modal) return;
      this.modal.classList.remove('active');
      this.modal.setAttribute('aria-hidden', 'true');
      setTimeout(() => {
        if (this.modal) this.modal.style.display = 'none';
      }, 350);
    },

    setTranscript(text) {
      if (this.transcriptEl) this.transcriptEl.textContent = text;
    },

    setResponse(text) {
      if (this.responseEl) this.responseEl.textContent = text;
    },

    setListening(isListening) {
      const sheet = this.modal ? this.modal.querySelector('.ruby-voice-sheet') : null;
      if (sheet) sheet.classList.toggle('listening', isListening);
      const sub = $('#rubySubtitle');
      if (sub) sub.textContent = isListening ? 'Listening… Speak now' : 'Always Listening • Say “Hey Ruby”';
    }
  };

  /* ================================================================
     SPOTIFY MOBILE CONTROLLER (Bottom Nav & Full Screen Player)
     ================================================================ */
  const SpotifyMobileController = {
    init() {
      // Bottom Nav item clicks
      $$('.sbn-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const page = btn.dataset.page;
          $$('.sbn-btn').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          if (page) navigateTo(page);
        });
      });

      // Tap on now-playing bar on mobile opens Fullscreen Player
      const npBar = $('#nowPlayingBar');
      if (npBar) {
        npBar.addEventListener('click', (e) => {
          if (e.target.closest('#playPauseBtn') || e.target.closest('#nextBtn') || e.target.closest('#prevBtn') || e.target.closest('#npMoreBtn')) {
            return;
          }
          if ((window.innerWidth <= 768 || window.MusicFlowAndroid || document.body.classList.contains('is-mobile-app')) && currentSong) {
            this.openFullscreen();
          }
        });
      }

      // Collapse button
      $('#sfpCollapseBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeFullscreen();
      });

      // Menu / 3-dots button on Spotify player
      $('#sfpMenuBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (currentSong && typeof openTrackMenu === 'function') {
          openTrackMenu(e, currentSong);
        } else if (typeof openMobileSheet === 'function') {
          openMobileSheet();
        }
      });

      // Controls
      $('#sfpPlayPauseBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        togglePlayPause();
      });
      $('#sfpPrevBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        playPrev();
      });
      $('#sfpNextBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        playNext();
      });
      $('#sfpShuffleBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleShuffle();
      });
      $('#sfpRepeatBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleRepeat();
      });
      $('#sfpLikeBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (currentSong) {
          toggleLike(currentSong);
          updateLikeBtn();
          this.updateLike();
        }
      });

      // Scrubber seeking
      const scrubber = $('#sfpScrubber');
      if (scrubber) {
        const doSeek = (e) => {
          if (e.cancelable) e.preventDefault();
          const rect = scrubber.getBoundingClientRect();
          if (!rect.width) return;
          const touch = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
          const clientX = touch ? touch.clientX : e.clientX;
          if (!Number.isFinite(clientX)) return;
          const pos = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
          const dur = getEffectiveDuration();
          if (dur > 0) {
            const target = pos * dur;
            if (YouTubeDirectPlayer.isActive) {
              YouTubeDirectPlayer.seek(target);
            } else if (audioPlayer) {
              try { audioPlayer.currentTime = target; } catch {}
            }
            const fill = $('#sfpScrubberFill');
            const thumb = $('#sfpScrubberThumb');
            const curTime = $('#sfpCurrentTime');
            if (fill) fill.style.width = `${pos * 100}%`;
            if (thumb) thumb.style.left = `${pos * 100}%`;
            if (curTime) curTime.textContent = fmtTime(target);
          }
        };

        scrubber.addEventListener('click', doSeek);
        scrubber.addEventListener('touchstart', (e) => { isSeeking = true; doSeek(e); }, { passive: false });
        scrubber.addEventListener('touchmove', (e) => { doSeek(e); }, { passive: false });
        scrubber.addEventListener('touchend', () => { isSeeking = false; });
        scrubber.addEventListener('touchcancel', () => { isSeeking = false; });
      }

      // Action pills & Now Playing sheet tabs (Up Next / Lyrics / Tools)
      const setSfpTab = (active) => {
        const lrcOverlay = $('#sfpLyricsOverlay');
        const qOverlay = $('#sfpQueueOverlay');
        const toolsRow = $('#sfpBottomActions');
        const tQueue = $('#sfpTabQueue');
        const tLyrics = $('#sfpTabLyrics');
        const tTools = $('#sfpTabTools');
        if (active === 'lyrics') {
          const open = !lrcOverlay?.classList.contains('active');
          lrcOverlay?.classList.toggle('active', open);
          qOverlay?.classList.remove('active');
          toolsRow?.classList.remove('sfp-tools-open');
          if (open && currentSong && typeof SyncedLyricsManager !== 'undefined') SyncedLyricsManager.fetchLyrics(currentSong);
          tLyrics?.classList.toggle('active', open);
          tLyrics?.setAttribute('aria-selected', open ? 'true' : 'false');
          tQueue?.classList.remove('active'); tQueue?.setAttribute('aria-selected', 'false');
          tTools?.classList.remove('active'); tTools?.setAttribute('aria-selected', 'false');
        } else if (active === 'queue') {
          const open = !qOverlay?.classList.contains('active');
          qOverlay?.classList.toggle('active', open);
          lrcOverlay?.classList.remove('active');
          toolsRow?.classList.remove('sfp-tools-open');
          if (open) this.renderInlineQueue();
          tQueue?.classList.toggle('active', open);
          tQueue?.setAttribute('aria-selected', open ? 'true' : 'false');
          tLyrics?.classList.remove('active'); tLyrics?.setAttribute('aria-selected', 'false');
          tTools?.classList.remove('active'); tTools?.setAttribute('aria-selected', 'false');
        } else if (active === 'tools') {
          const open = !toolsRow?.classList.contains('sfp-tools-open');
          toolsRow?.classList.toggle('sfp-tools-open', open);
          lrcOverlay?.classList.remove('active');
          qOverlay?.classList.remove('active');
          tTools?.classList.toggle('active', open);
          tTools?.setAttribute('aria-selected', open ? 'true' : 'false');
          tQueue?.classList.remove('active'); tQueue?.setAttribute('aria-selected', 'false');
          tLyrics?.classList.remove('active'); tLyrics?.setAttribute('aria-selected', 'false');
        } else {
          lrcOverlay?.classList.remove('active');
          qOverlay?.classList.remove('active');
          toolsRow?.classList.remove('sfp-tools-open');
          [tQueue, tLyrics, tTools].forEach(b => { b?.classList.remove('active'); b?.setAttribute('aria-selected', 'false'); });
        }
      };

      $('#sfpTabLyrics')?.addEventListener('click', (e) => { e.stopPropagation(); setSfpTab('lyrics'); });
      $('#sfpTabQueue')?.addEventListener('click', (e) => { e.stopPropagation(); setSfpTab('queue'); });
      $('#sfpTabTools')?.addEventListener('click', (e) => { e.stopPropagation(); setSfpTab('tools'); });
      $('#sfpQueueOverlayClose')?.addEventListener('click', (e) => { e.stopPropagation(); setSfpTab('none'); });
      $('#sfpLyricsOverlayClose')?.addEventListener('click', (e) => { e.stopPropagation(); setSfpTab('none'); });

      // Horizontal swipe on album artwork to skip tracks
      const artWrap = $('#sfpArtworkContainer');
      if (artWrap) {
        let ax0 = 0, ay0 = 0, aMoved = false;
        artWrap.addEventListener('touchstart', (e) => {
          if (e.target.closest('.sfp-synced-lyrics-overlay') || e.target.closest('.sfp-queue-overlay')) return;
          ax0 = e.touches[0].clientX;
          ay0 = e.touches[0].clientY;
          aMoved = true;
        }, { passive: true });
        artWrap.addEventListener('touchend', (e) => {
          if (!aMoved) return;
          aMoved = false;
          const dx = e.changedTouches[0].clientX - ax0;
          const dy = e.changedTouches[0].clientY - ay0;
          if (Math.abs(dx) > 58 && Math.abs(dy) < 55) {
            try { navigator.vibrate?.(10); } catch {}
            if (dx < 0) playNext(); else playPrev();
          }
        }, { passive: true });
      }

      // Action pills
      $('#sfpLyricsBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        setSfpTab('lyrics');
      });

      $('#sfpEqBtn')?.addEventListener('click', () => {
        this.closeFullscreen();
        $('#eqBtn')?.click();
      });

      $('#sfpQueueBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        setSfpTab('queue');
      });

      $('#sfpSleepBtn')?.addEventListener('click', () => {
        this.closeFullscreen();
        $('#sleepTimerBtn')?.click();
      });

      $('#sfpRubyBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeFullscreen();
        RubyVoiceUI.open();
        VoiceAssistant.start();
      });

      $('#sfpDlBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (currentSong) {
          if (typeof downloadSong === 'function') downloadSong(currentSong);
          else $('#downloadBtn')?.click();
        }
      });

      // Swipe down on fullscreen player to collapse + subtle haptic feedback on controls
      const sfpModal = $('#spotifyFullscreenPlayer');
      if (sfpModal) {
        let touchStartY = 0;
        let touchCurY = 0;
        let isTouching = false;
        sfpModal.addEventListener('touchstart', (e) => {
          if (e.target.closest('#sfpScrubber') || e.target.closest('#sfpLyricsScroll') || e.target.closest('#sfpQueueScroll')) return;
          touchStartY = e.touches[0].clientY;
          touchCurY = touchStartY;
          isTouching = true;
        }, { passive: true });

        sfpModal.addEventListener('touchmove', (e) => {
          if (!isTouching) return;
          touchCurY = e.touches[0].clientY;
          const diff = touchCurY - touchStartY;
          if (diff > 0) {
            sfpModal.style.transform = `translateY(${diff}px)`;
          }
        }, { passive: true });

        sfpModal.addEventListener('touchend', () => {
          if (!isTouching) return;
          isTouching = false;
          const diff = touchCurY - touchStartY;
          if (diff > 110) {
            this.closeFullscreen();
          }
          sfpModal.style.transform = '';
        });
      }
    },

    renderInlineQueue() {
      const box = $('#sfpQueueScroll');
      if (!box) return;
      if (!queue || !queue.length) {
        box.innerHTML = '<div class="sfp-lyric-line placeholder">Queue is empty — search any song to start.</div>';
        return;
      }
      box.innerHTML = queue.slice(0, 40).map((s, idx) => {
        const active = idx === currentIndex;
        return `<button type="button" class="sfp-q-item${active ? ' active' : ''}" data-qidx="${idx}">
          <img src="${esc(cardThumb(s))}" alt="" width="40" height="40" loading="lazy" decoding="async" />
          <span class="sfp-q-meta">
            <span class="sfp-q-title">${esc(s.title || 'Unknown')}</span>
            <span class="sfp-q-artist">${esc(s.channel || '')}</span>
          </span>
          <span class="sfp-q-dur">${s.duration ? fmtTime(s.duration) : ''}</span>
        </button>`;
      }).join('');
      box.querySelectorAll('.sfp-q-item').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const idx = Number(btn.dataset.qidx);
          if (Number.isInteger(idx) && queue[idx]) {
            playSong(queue[idx]);
            setTimeout(() => this.renderInlineQueue(), 80);
          }
        });
      });
    },

    openFullscreen() {
      const modal = $('#spotifyFullscreenPlayer');
      if (!modal || !currentSong) return;
      this.syncSong(currentSong);
      modal.classList.add('active');
      modal.setAttribute('aria-hidden', 'false');
      if (typeof AiSongInfo !== 'undefined') AiSongInfo.fetch(currentSong);
    },

    closeFullscreen() {
      const modal = $('#spotifyFullscreenPlayer');
      if (!modal) return;
      modal.classList.remove('active');
      modal.setAttribute('aria-hidden', 'true');
      $('#sfpQueueOverlay')?.classList.remove('active');
      $('#sfpLyricsOverlay')?.classList.remove('active');
      $('#sfpBottomActions')?.classList.remove('sfp-tools-open');
      ['#sfpTabQueue', '#sfpTabLyrics', '#sfpTabTools'].forEach(sel => {
        const b = $(sel);
        if (b) { b.classList.remove('active'); b.setAttribute('aria-selected', 'false'); }
      });
    },

    syncSong(song) {
      if (!song) return;
      const title = $('#sfpTitle');
      const artist = $('#sfpArtist');
      const art = $('#sfpArtwork');
      const headerTitle = $('#sfpHeaderTitle');
      if (title) title.textContent = song.title || 'Unknown Title';
      if (artist) artist.textContent = song.channel || 'Unknown Artist';
      if (headerTitle) headerTitle.textContent = song.title || 'MusicFlow Player';
      if (art) art.src = thumb(song);
      this.updateLike();
      this.syncPlayState(isPlaying);
    },

    syncTime(cur, dur) {
      const curEl = $('#sfpCurrentTime');
      const durEl = $('#sfpDuration');
      const fillEl = $('#sfpScrubberFill');
      const thumbEl = $('#sfpScrubberThumb');
      const miniFill = $('#npMiniProgressFill');
      if (curEl) curEl.textContent = fmtTime(cur);
      if (durEl) durEl.textContent = fmtTime(dur);
      if (dur > 0) {
        const pct = Math.min(100, Math.max(0, (cur / dur) * 100));
        if (fillEl) fillEl.style.width = `${pct}%`;
        if (thumbEl) thumbEl.style.left = `${pct}%`;
        if (miniFill) miniFill.style.width = `${pct}%`;
      } else if (miniFill) {
        miniFill.style.width = '0%';
      }
    },

    syncPlayState(playing) {
      const playBtn = $('#sfpPlayPauseBtn');
      const sfp = $('#spotifyFullscreenPlayer');
      if (sfp) sfp.classList.toggle('is-playing', !!playing);
      if (!playBtn) return;
      const playIcon = playBtn.querySelector('.play-icon');
      const pauseIcon = playBtn.querySelector('.pause-icon');
      if (playIcon) playIcon.style.display = playing ? 'none' : '';
      if (pauseIcon) pauseIcon.style.display = playing ? '' : 'none';
    },

    updateLike() {
      const btn = $('#sfpLikeBtn');
      if (!btn || !currentSong) return;
      const liked = typeof isLiked === 'function' ? isLiked(currentSong.id) : false;
      const outline = btn.querySelector('.heart-outline');
      const filled = btn.querySelector('.heart-filled');
      if (outline) outline.style.display = liked ? 'none' : '';
      if (filled) filled.style.display = liked ? '' : 'none';
      btn.style.color = liked ? 'var(--accent)' : 'var(--text-secondary)';
      btn.classList.toggle('is-liked', liked);
    }
  };

  /* ================================================================
     INDEXEDDB HIGH-SPEED CACHE ENGINE (0ms Screen Load)
     ================================================================ */
  const IndexedDBCache = {
    db: null,
    DB_NAME: 'musicflow_cache_v2',
    STORE_NAME: 'api_cache',

    init() {
      if (!('indexedDB' in window)) return;
      try {
        const req = indexedDB.open(this.DB_NAME, 1);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(this.STORE_NAME)) {
            db.createObjectStore(this.STORE_NAME, { keyPath: 'key' });
          }
        };
        req.onsuccess = (e) => {
          this.db = e.target.result;
        };
      } catch (e) {
        console.warn('[IndexedDBCache] init notice:', e.message);
      }
    },

    get(key) {
      if (!this.db) return Promise.resolve(null);
      return new Promise((resolve) => {
        try {
          const tx = this.db.transaction(this.STORE_NAME, 'readonly');
          const store = tx.objectStore(this.STORE_NAME);
          const req = store.get(key);
          req.onsuccess = () => {
            const entry = req.result;
            if (!entry) return resolve(null);
            if (entry.expiry && Date.now() > entry.expiry) {
              this.del(key);
              return resolve(null);
            }
            resolve(entry.val);
          };
          req.onerror = () => resolve(null);
        } catch (e) {
          resolve(null);
        }
      });
    },

    set(key, val, ttlMs = 86400000) {
      if (!this.db) return Promise.resolve();
      return new Promise((resolve) => {
        try {
          const tx = this.db.transaction(this.STORE_NAME, 'readwrite');
          const store = tx.objectStore(this.STORE_NAME);
          const expiry = ttlMs > 0 ? Date.now() + ttlMs : null;
          store.put({ key, val, expiry, savedAt: Date.now() });
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch (e) {
          resolve();
        }
      });
    },

    del(key) {
      if (!this.db) return;
      try {
        const tx = this.db.transaction(this.STORE_NAME, 'readwrite');
        tx.objectStore(this.STORE_NAME).delete(key);
      } catch (e) {}
    }
  };


  /* ================================================================
     DUAL-BUFFER AUDIO CONTROLLER (0ms Gapless & 0s-10s Crossfade)
     ================================================================ */
  const DualBufferEngine = {
    primaryPlayer: null,
    secondaryPlayer: null,
    activePlayer: null,
    standbyPlayer: null,
    isCrossfading: false,
    crossfadeSeconds: 0,
    prebufferedTrackId: null,

    init() {
      this.primaryPlayer = $('#audioPlayer');
      this.secondaryPlayer = $('#audioPlayerB');
      this.activePlayer = this.primaryPlayer;
      this.standbyPlayer = this.secondaryPlayer;
      this.crossfadeSeconds = clampCrossfadeSeconds(Storage.get('crossfade', 0));
      // CrossfadeManager is the single authoritative crossfade & listener engine
      // on #audioPlayer so EqualizerManager's MediaElementAudioSourceNode,
      // StreamWatchdog, and ResumeManager stay wired without duplicate events.
      const savedSpeed = parseFloat(Storage.get('playbackSpeed', 1.0)) || 1.0;
      if (this.primaryPlayer) this.primaryPlayer.playbackRate = savedSpeed;
    },

    getActive() {
      return this.activePlayer || this.primaryPlayer || audioPlayer;
    },

    getStandby() {
      return this.standbyPlayer || this.secondaryPlayer;
    },

    prebufferNext(nextSong) {
      if (!nextSong || !nextSong.id || nextSong.isLocal) return;
      this.prebufferedTrackId = nextSong.id;
    }
  };

  /* ================================================================
     QUEUE PRE-LOADER & PREDICTIVE URL WARMER
     ================================================================ */
  const QueuePreloader = {
    preloadedUrls: new Map(),
    audioSlots: [],
    hasPreloaded60: false,
    currentIndex: -1,

    init() {},

    onTrackChange(idx) {
      this.currentIndex = idx;
      this.hasPreloaded60 = false;
      this.preloadNext(idx);
    },

    onTimeUpdate(c, d) {
      if (d > 10 && !this.hasPreloaded60 && (c / d) >= 0.60) {
        this.hasPreloaded60 = true;
        this.preloadNext(this.currentIndex);
      }
    },

    async preloadNext(fromIndex) {
      if (!queue || queue.length === 0 || fromIndex < 0) return;
      const candidates = [];
      if (fromIndex + 1 < queue.length) candidates.push({ song: queue[fromIndex + 1], slot: 0 });
      if (fromIndex + 2 < queue.length) candidates.push({ song: queue[fromIndex + 2], slot: 1 });

      syncBridgeQueue();

      for (const item of candidates) {
        const { song } = item;
        if (!song || !song.id || song.isLocal) continue;

        let streamUrl = this.getResolvedUrl(song.id);
        if (!streamUrl) {
          if (song.isCloud) {
            streamUrl = await CloudMusicEngine.getStreamUrl(song.id).catch(() => null);
          } else {
            streamUrl = buildStreamUrl(song);
          }
          if (streamUrl) {
            while (this.preloadedUrls.size >= 50) {
              this.preloadedUrls.delete(this.preloadedUrls.keys().next().value);
            }
            this.preloadedUrls.set(song.id, { url: streamUrl, ts: Date.now() });
          }
        }
        if (streamUrl && item.slot === 0) {
          DualBufferEngine.prebufferNext(song);
          // Warm embedded Android LocalServer 256 KB RAM HeadCache in background for instant (<10ms) switch
          if (window.MusicFlowAndroid && !song.isCloud && !song.isDownloaded && !song.isLocal && isStreamableTrackId(song.id)) {
            fetch(buildPrefetchUrl(song)).catch(() => {});
          }
        }
      }
    },

    getResolvedUrl(songId) {
      const entry = this.preloadedUrls.get(songId);
      if (!entry) return null;
      if (typeof entry === 'string') return entry;
      if (Date.now() - entry.ts > 30 * 60 * 1000) {
        this.preloadedUrls.delete(songId);
        return null;
      }
      return entry.url;
    }
  };

  /* ================================================================
     REAL-TIME SYNCED LRC LYRICS MANAGER
     ================================================================ */
  const SyncedLyricsManager = {
    lines: [],
    activeIndex: -1,
    currentSongId: null,
    isOverlayOpen: false,

    init() {
      const openBtn = $('#sfpLyricsBtn');
      const closeBtn = $('#sfpLyricsOverlayClose');
      const overlay = $('#sfpLyricsOverlay');

      openBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.isOverlayOpen = !this.isOverlayOpen;
        overlay?.classList.toggle('active', this.isOverlayOpen);
        if (this.isOverlayOpen && currentSong) {
          this.fetchLyrics(currentSong);
        }
      });

      closeBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.isOverlayOpen = false;
        overlay?.classList.remove('active');
      });

      const container = $('#sfpLyricsScroll');
      container?.addEventListener('click', (e) => {
        const lineEl = e.target.closest('.sfp-lyric-line');
        if (!lineEl || lineEl.classList.contains('placeholder')) return;
        const time = parseFloat(lineEl.dataset.time);
        if (!isNaN(time)) {
          if (YouTubeDirectPlayer.isActive) {
            YouTubeDirectPlayer.seek(time);
          } else if (audioPlayer) {
            audioPlayer.currentTime = time;
          }
          toast(`⏱ Seeked to ${fmtTime(time)}`);
        }
      });
    },

    onTrackChange(song) {
      if (!song || song.id === this.currentSongId) return;
      this.currentSongId = song.id;
      this.lines = [];
      this.activeIndex = -1;
      this.renderPlaceholder('Loading time-synced lyrics...');
      if (this.isOverlayOpen) {
        this.fetchLyrics(song);
      }
    },

    async fetchLyrics(song) {
      if (!song || !song.id) return;
      const cleanTitle = (song.title || '').replace(/\(.*?\)|\/.*|-.*|official|lyrics|video/gi, '').trim();
      const cleanArtist = (song.channel || song.artist || '').replace(/ - Topic|VEVO|Official/gi, '').trim();

      const cacheKey = `lrc_${song.id}`;
      if (typeof IndexedDBCache !== 'undefined') {
        const cached = await IndexedDBCache.get(cacheKey);
        if (cached && Array.isArray(cached) && cached.length > 0) {
          this.lines = cached;
          this.renderLines();
          return;
        }
      }

      // Query LRCLIB API directly
      try {
        const url = `https://lrclib.net/api/get?artist_name=${encodeURIComponent(cleanArtist)}&track_name=${encodeURIComponent(cleanTitle)}`;
        const res = await fetch(url);
        if (res.ok) {
          const data = await res.json();
          if (data && data.syncedLyrics) {
            this.lines = this.parseLRC(data.syncedLyrics);
            if (this.lines.length > 0) {
              if (typeof IndexedDBCache !== 'undefined') IndexedDBCache.set(cacheKey, this.lines);
              this.renderLines();
              return;
            }
          } else if (data && data.plainLyrics) {
            this.renderPlain(data.plainLyrics);
            return;
          }
        }
      } catch (e) {}

      // Fallback search on LRCLIB
      try {
        const sUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(cleanArtist + ' ' + cleanTitle)}`;
        const sRes = await fetch(sUrl);
        if (sRes.ok) {
          const arr = await sRes.json();
          if (Array.isArray(arr) && arr.length > 0) {
            const hit = arr.find(item => item.syncedLyrics) || arr[0];
            if (hit.syncedLyrics) {
              this.lines = this.parseLRC(hit.syncedLyrics);
              if (this.lines.length > 0) {
                if (typeof IndexedDBCache !== 'undefined') IndexedDBCache.set(cacheKey, this.lines);
                this.renderLines();
                return;
              }
            } else if (hit.plainLyrics) {
              this.renderPlain(hit.plainLyrics);
              return;
            }
          }
        }
      } catch (e) {}

      // Fallback to local server lyrics endpoint
      try {
        const localRes = await fetch(`/api/lyrics/${encodeURIComponent(song.id)}?title=${encodeURIComponent(cleanTitle)}&artist=${encodeURIComponent(cleanArtist)}`);
        if (localRes.ok) {
          const lData = await localRes.json();
          if (lData && lData.synced) {
            this.lines = this.parseLRC(lData.synced);
            this.renderLines();
            return;
          } else if (lData && lData.lyrics) {
            this.renderPlain(lData.lyrics);
            return;
          }
        }
      } catch (e) {}

      this.renderPlaceholder('No time-synced lyrics found for this track.');
    },

    parseLRC(lrcText) {
      const parsed = [];
      const lines = lrcText.split('\n');
      const timeRegex = /\[(\d{2}):(\d{2})\.?(\d{2,3})?\]/g;

      for (const line of lines) {
        const matches = [...line.matchAll(timeRegex)];
        if (!matches.length) continue;
        const text = line.replace(timeRegex, '').trim();
        if (!text) continue;

        for (const m of matches) {
          const min = parseInt(m[1], 10);
          const sec = parseInt(m[2], 10);
          const ms = m[3] ? parseInt(m[3].padEnd(3, '0').slice(0, 3), 10) : 0;
          const time = min * 60 + sec + ms / 1000;
          parsed.push({ time, text });
        }
      }
      parsed.sort((a, b) => a.time - b.time);
      return parsed;
    },

    renderLines() {
      const container = $('#sfpLyricsScroll');
      if (!container) return;
      if (!this.lines.length) {
        this.renderPlaceholder('No lyrics available');
        return;
      }
      container.innerHTML = this.lines.map((l, i) => `
        <div class="sfp-lyric-line" data-index="${i}" data-time="${l.time}">
          ${esc(l.text)}
        </div>
      `).join('');
    },

    renderPlain(plainText) {
      const container = $('#sfpLyricsScroll');
      if (!container) return;
      const lines = plainText.split('\n').filter(l => l.trim().length > 0);
      container.innerHTML = lines.map(l => `
        <div class="sfp-lyric-line plain">${esc(l)}</div>
      `).join('');
    },

    renderPlaceholder(msg) {
      const container = $('#sfpLyricsScroll');
      if (container) {
        container.innerHTML = `<div class="sfp-lyric-line placeholder">${esc(msg)}</div>`;
      }
    },

    onTimeUpdate(curTime) {
      if (!this.lines.length || !this.isOverlayOpen) return;
      let idx = -1;
      for (let i = 0; i < this.lines.length; i++) {
        if (curTime >= this.lines[i].time) {
          idx = i;
        } else {
          break;
        }
      }

      if (idx !== -1 && idx !== this.activeIndex) {
        this.activeIndex = idx;
        const container = $('#sfpLyricsScroll');
        if (!container) return;
        const allLineEls = container.querySelectorAll('.sfp-lyric-line');
        allLineEls.forEach((el, i) => el.classList.toggle('active', i === idx));

        const activeEl = allLineEls[idx];
        if (activeEl) {
          activeEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    }
  };

  /* ================================================================
     SWIPE GESTURE CONTROLLER (ERGONOMICS)
     ================================================================ */
  const SwipeGestureManager = {
    init() {
      // Horizontal swipe on Mini-Player
      const np = $('#nowPlayingBar');
      if (np) {
        let startX = 0, startY = 0;
        np.addEventListener('touchstart', (e) => {
          startX = e.touches[0].clientX;
          startY = e.touches[0].clientY;
        }, { passive: true });

        np.addEventListener('touchend', (e) => {
          const diffX = e.changedTouches[0].clientX - startX;
          const diffY = e.changedTouches[0].clientY - startY;
          if (Math.abs(diffX) > 60 && Math.abs(diffY) < 45) {
            if (diffX < 0) {
              playNext();
              toast('⏭ Skipped to Next Track');
            } else {
              playPrev();
              toast('⏮ Back to Previous Track');
            }
          }
        }, { passive: true });
      }

      // Track item swipe gestures:
      // Swipe Right -> "Play Next / Add to Queue"
      // Swipe Left -> "Favorite / Like"
      const attachSwipes = (container) => {
        if (!container) return;
        let startX = 0, startY = 0, activeCard = null, isSwiping = false;

        container.addEventListener('touchstart', (e) => {
          const card = e.target.closest('.result-card, .queue-item, .song-row');
          if (!card) return;
          activeCard = card;
          startX = e.touches[0].clientX;
          startY = e.touches[0].clientY;
          isSwiping = false;
        }, { passive: true });

        container.addEventListener('touchmove', (e) => {
          if (!activeCard) return;
          const diffX = e.touches[0].clientX - startX;
          const diffY = e.touches[0].clientY - startY;
          if (Math.abs(diffX) > 25 && Math.abs(diffY) < 35) {
            isSwiping = true;
            if (diffX > 0) {
              activeCard.classList.add('swiping-right');
              activeCard.classList.remove('swiping-left');
            } else {
              activeCard.classList.add('swiping-left');
              activeCard.classList.remove('swiping-right');
            }
          }
        }, { passive: true });

        container.addEventListener('touchend', (e) => {
          if (!activeCard || !isSwiping) {
            if (activeCard) activeCard.classList.remove('swiping-right', 'swiping-left');
            activeCard = null;
            return;
          }

          const diffX = e.changedTouches[0].clientX - startX;
          const id = activeCard.dataset.id;
          const song = findSongInAnyState(id);
          activeCard.classList.remove('swiping-right', 'swiping-left');

          if (diffX > 65 && song) {
            playNextInQueue(song);
            toast(`➕ Added to Play Next: "${(song.title || 'Track').slice(0, 22)}"`);
          } else if (diffX < -65 && song) {
            toggleLike(song);
            updateLikeBtn();
            const liked = isLiked(song.id);
            toast(`${liked ? '❤️ Added to Favorites' : '💔 Removed from Favorites'}: "${(song.title || 'Track').slice(0, 20)}"`);
            const likeBtn = activeCard.querySelector('[data-action="like"]');
            if (likeBtn) likeBtn.classList.toggle('liked', liked);
          }

          activeCard = null;
          isSwiping = false;
        }, { passive: true });
      };

      attachSwipes($('#resultsGrid'));
      attachSwipes($('#recommendedGrid'));
      attachSwipes($('#tasteGrid'));
      attachSwipes($('#queueList'));
      attachSwipes($('#likedResultsGrid'));
    }
  };

  /* ================================================================
     POSTER COLOUR ENGINE (Old-Money Flat Dominant Sleeve Colour)
     32x32 offscreen canvas k-means • hue-preserving old-money snap
     WCAG AA >= 4.5:1 auto ink • 12-colour deterministic CORS fallback
     ================================================================ */
  const AmbientThemeExtractor = {
    canvas: null,
    ctx: null,
    cache: new Map(),
    CACHE_KEY: 'mf_poster_cache_v1',
    MAX_CACHE: 200,
    lastPoster: '#1F3D2B',
    lastSource: 'default',
    palette: [
      '#1F3D2B', '#6E1F2A', '#23395B', '#7A5B1F',
      '#6E4223', '#2A5C5A', '#2F4F3E', '#5B2333',
      '#4F4A23', '#1D3342', '#7A3528', '#3B4C54'
    ],

    init() {
      this.canvas = document.createElement('canvas');
      this.canvas.width = 32;
      this.canvas.height = 32;
      this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
      try {
        const raw = JSON.parse(localStorage.getItem(this.CACHE_KEY) || '[]');
        if (Array.isArray(raw)) raw.slice(-this.MAX_CACHE).forEach(([k, v]) => { if (k && /^#[0-9a-f]{6}$/i.test(v)) this.cache.set(k, v); });
      } catch {}
      const wrap = $('#npThumbWrap');
      if (npThumbnail && wrap) {
        npThumbnail.addEventListener('error', () => wrap.classList.add('art-missing'));
        npThumbnail.addEventListener('load', () => {
          if (npThumbnail.getAttribute('src')) wrap.classList.remove('art-missing');
        });
      }
      this.applyVars(this.lastPoster, 'default');
    },

    _saveCache() {
      try {
        localStorage.setItem(this.CACHE_KEY, JSON.stringify([...this.cache.entries()].slice(-this.MAX_CACHE)));
      } catch {}
    },

    _setCache(id, hex) {
      if (!id) return;
      if (this.cache.has(id)) this.cache.delete(id);
      this.cache.set(id, hex);
      if (this.cache.size > this.MAX_CACHE) this.cache.delete(this.cache.keys().next().value);
      this._saveCache();
    },

    _hashFallback(id) {
      const s = String(id || 'musicflow');
      let h = 2166136261;
      for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
      return this.palette[Math.abs(h) % this.palette.length];
    },

    _rgbToHsl(r, g, b) {
      r /= 255; g /= 255; b /= 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      let h = 0, s = 0, l = (max + min) / 2;
      if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h /= 6;
      }
      return [h, s, l];
    },

    _hslToRgb(h, s, l) {
      const f = (p, q, t) => {
        if (t < 0) t += 1; if (t > 1) t -= 1;
        if (t < 1/6) return p + (q - p) * 6 * t;
        if (t < 1/2) return q;
        if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
        return p;
      };
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      const p = 2 * l - q;
      return [Math.round(f(p, q, h + 1/3) * 255), Math.round(f(p, q, h) * 255), Math.round(f(p, q, h - 1/3) * 255)];
    },

    _hex(r, g, b) {
      return '#' + [r, g, b].map(v => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('').toUpperCase();
    },

    _parseHex(hex) {
      const h = hex.replace('#', '');
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    },

    _relLum(r, g, b) {
      const c = [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    },

    contrastRatio(hexA, hexB) {
      const l1 = this._relLum(...this._parseHex(hexA));
      const l2 = this._relLum(...this._parseHex(hexB));
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    },

    _mix(hexA, hexB, w) {
      const a = this._parseHex(hexA), b = this._parseHex(hexB);
      return this._hex(Math.round(a[0] * (1 - w) + b[0] * w), Math.round(a[1] * (1 - w) + b[1] * w), Math.round(a[2] * (1 - w) + b[2] * w));
    },

    _snapOldMoney(r, g, b) {
      const [h, s, l] = this._rgbToHsl(r, g, b);
      // UltraBlur palette: rich, tasteful, never washed-out or neon-harsh
      const ns = Math.max(0.32, Math.min(0.68, s < 0.14 ? 0.28 : s * 1.05));
      const nl = Math.max(0.24, Math.min(0.46, l * 0.85));
      return this._hex(...this._hslToRgb(h, ns, nl));
    },

    _extractDominant(img) {
      this.ctx.clearRect(0, 0, 32, 32);
      this.ctx.drawImage(img, 0, 0, 32, 32);
      const data = this.ctx.getImageData(0, 0, 32, 32).data;
      const pts = [];
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 180) continue;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (lum > 24 && lum < 232) pts.push([r, g, b]);
      }
      if (!pts.length) return null;
      // 4-cluster k-means (5 iterations) over <= 1,024 pixels
      const k = Math.min(4, pts.length);
      const cents = Array.from({ length: k }, (_, idx) => pts[Math.floor((idx * pts.length) / k)].slice());
      const counts = new Array(k).fill(0);
      for (let it = 0; it < 5; it++) {
        const sums = Array.from({ length: k }, () => [0, 0, 0]);
        counts.fill(0);
        for (const p of pts) {
          let best = 0, bd = 1e9;
          for (let c = 0; c < k; c++) {
            const d = (p[0] - cents[c][0]) ** 2 + (p[1] - cents[c][1]) ** 2 + (p[2] - cents[c][2]) ** 2;
            if (d < bd) { bd = d; best = c; }
          }
          sums[best][0] += p[0]; sums[best][1] += p[1]; sums[best][2] += p[2]; counts[best]++;
        }
        for (let c = 0; c < k; c++) {
          if (counts[c]) cents[c] = [sums[c][0] / counts[c], sums[c][1] / counts[c], sums[c][2] / counts[c]];
        }
      }
      let win = 0;
      for (let c = 1; c < k; c++) if (counts[c] > counts[win]) win = c;
      return cents[win];
    },

    applyVars(hex, source) {
      this.lastPoster = hex;
      this.lastSource = source || 'canvas';
      const cCream = this.contrastRatio(hex, '#F7F7F8');
      const cInk = this.contrastRatio(hex, '#09090B');
      const ink = cCream >= cInk ? '#F7F7F8' : '#09090B';
      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      const soft = this._mix(hex, isLight ? '#F6F5F1' : '#121216', isLight ? 0.84 : 0.76);
      const [h, s, l] = this._rgbToHsl(...this._parseHex(hex));
      const secondary = this._hex(...this._hslToRgb((h + 0.08) % 1, Math.min(0.65, s + 0.08), Math.max(0.16, l * 0.62)));
      const accent = this._hex(...this._hslToRgb((h + 0.94) % 1, Math.min(0.72, s + 0.12), Math.min(0.58, Math.max(0.38, l * 1.18))));
      const root = document.documentElement.style;
      root.setProperty('--poster', hex);
      root.setProperty('--poster-ink', ink);
      root.setProperty('--poster-soft', soft);
      root.setProperty('--dominant-color', hex);
      root.setProperty('--bg-glow', hex);
      root.setProperty('--art-primary', hex);
      root.setProperty('--art-secondary', secondary);
      root.setProperty('--art-accent', accent);
      const meta = document.getElementById('themeColorMeta') || document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', isLight ? '#F6F5F1' : '#09090B');
    },

    onTrackChange(song) {
      if (!song) return;
      const id = String(song.id || '');
      if (id && this.cache.has(id)) {
        this.applyVars(this.cache.get(id), 'cache');
        return;
      }
      const imgUrl = cardThumb(song);
      if (!imgUrl || !this.ctx) {
        const fb = this._hashFallback(id);
        this._setCache(id, fb);
        this.applyVars(fb, 'fallback');
        return;
      }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const dom = this._extractDominant(img);
          const hex = dom ? this._snapOldMoney(dom[0], dom[1], dom[2]) : this._hashFallback(id);
          this._setCache(id, hex);
          if (!currentSong || String(currentSong.id || '') === id) this.applyVars(hex, dom ? 'canvas' : 'fallback');
        } catch {
          const fb = this._hashFallback(id);
          this._setCache(id, fb);
          if (!currentSong || String(currentSong.id || '') === id) this.applyVars(fb, 'fallback');
        }
      };
      img.onerror = () => {
        const fb = this._hashFallback(id);
        this._setCache(id, fb);
        if (!currentSong || String(currentSong.id || '') === id) this.applyVars(fb, 'fallback');
      };
      img.src = imgUrl;
    }
  };

  /* ================================================================
     SMART FLOW AI MOOD MIXER
     ================================================================ */
  const SmartMoodMixer = {
    moodQueries: {
      'deep-focus': ['deep focus instrumental study beats', 'alpha brain waves concentration music', 'coding lo-fi chill hip hop'],
      'gym-hype': ['gym workout phonk beast mode', 'high energy motivation rap', 'beast mode edm gym workout'],
      'late-night': ['late night romantic acoustic songs', 'calm midnight lo-fi jazz', 'deep chill slow Hindi acoustic'],
      'acoustic-chill': ['coffee shop acoustic guitar indie', 'peaceful piano chill instrumental', 'soft acoustic pop ballads'],
      'party-energy': ['festival party dance edm hits', 'high tempo punjabi party dance songs', 'club bangers remix 2024']
    },

    init() {
      const bar = $('#smartMoodPillsBar');
      if (!bar) return;
      bar.querySelectorAll('.mood-pill').forEach(pill => {
        pill.addEventListener('click', () => {
          bar.querySelectorAll('.mood-pill').forEach(p => p.classList.remove('active'));
          pill.classList.add('active');
          const mood = pill.dataset.mood;
          this.applyMood(mood);
        });
      });
    },

    async applyMood(mood) {
      if (mood === 'all') {
        startPersonalizedRadio();
        return;
      }
      const queries = this.moodQueries[mood];
      if (!queries || !queries.length) return;
      const q = queries[Math.floor(Math.random() * queries.length)];
      toast(`✨ Smart Mood Flow: Curating ${mood.replace('-', ' ').toUpperCase()} mix...`);

      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
        if (res.ok) {
          const tracks = await res.json();
          if (tracks && tracks.length > 0) {
            queue = tracks;
            updateQueueUI();
            playSong(queue[0]);
            toast(`🎵 Now Playing: ${mood.replace('-', ' ').toUpperCase()} Flow`);
          }
        }
      } catch (e) {
        toast('Could not curate mood flow');
      }
    }
  };

  /* ================================================================
     SENSIBLE DAY-TO-DAY DAILY LISTENING ACTIVITY DIARY
     ================================================================ */
  const DailyDiaryManager = {
    dailyData: {},

    init() {
      this.load();
      $('#exportDailyDataBtn')?.addEventListener('click', () => this.exportBackup());
    },

    todayStr() {
      return new Date().toISOString().slice(0, 10);
    },

    load() {
      const saved = Storage.get('daily_listening_diary', {});
      this.dailyData = (saved && typeof saved === 'object') ? saved : {};
    },

    save() {
      Storage.set('daily_listening_diary', this.dailyData);
      if (typeof IndexedDBCache !== 'undefined') {
        IndexedDBCache.set('daily_listening_diary', this.dailyData, 0);
      }
    },

    onSongPlayed(song) {
      if (!song || !song.id) return;
      const today = this.todayStr();
      if (!this.dailyData[today]) {
        this.dailyData[today] = { date: today, minutes: 0, tracks: [] };
      }
      const day = this.dailyData[today];
      if (!day.tracks.some(t => t.id === song.id)) {
        day.tracks.unshift({
          id: song.id,
          title: song.title || 'Track',
          channel: song.channel || 'Artist',
          playedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        });
        if (day.tracks.length > 50) day.tracks.pop();
      }
      this.save();
    },

    onTimeUpdate(c) {
      const today = this.todayStr();
      if (!this.dailyData[today]) {
        this.dailyData[today] = { date: today, minutes: 0, tracks: [] };
      }
      if (Math.round(c) > 0 && Math.round(c) % 60 === 0) {
        this.dailyData[today].minutes = (this.dailyData[today].minutes || 0) + 1;
        this.save();
      }
    },

    render() {
      const listEl = $('#dailyListeningList');
      if (!listEl) return;
      const days = Object.keys(this.dailyData).sort().reverse();
      if (!days.length) {
        listEl.innerHTML = '<p class="empty-msg">No day-to-day listening logged yet. Start playing music to track daily activity!</p>';
        return;
      }

      const streakEl = $('#dailyStreakBadge');
      if (streakEl) streakEl.textContent = `🔥 ${days.length} Day${days.length === 1 ? '' : 's'} Logged`;

      listEl.innerHTML = days.slice(0, 14).map(dateKey => {
        const item = this.dailyData[dateKey];
        const dObj = new Date(dateKey + 'T00:00:00');
        const formattedDate = dObj.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
        const tracks = item.tracks || [];

        return `
          <div class="daily-day-card">
            <div class="daily-header">
              <div class="daily-date-title">
                <span>📅 ${esc(formattedDate)}</span>
                <span class="daily-badge">${tracks.length} song${tracks.length === 1 ? '' : 's'}</span>
              </div>
              <div style="display:flex;align-items:center;gap:10px;">
                <span class="daily-stats">⏱ ~${item.minutes || Math.max(1, tracks.length * 3)} min</span>
                <button class="daily-replay-btn" data-date="${esc(dateKey)}">▶ Replay Day</button>
              </div>
            </div>
            <div class="daily-tracks-row">
              ${tracks.slice(0, 15).map(t => `
                <div class="daily-track-item" data-id="${escId(t.id)}">
                  <img class="daily-track-thumb" src="https://i.ytimg.com/vi/${escId(t.id)}/hqdefault.jpg" alt="" loading="lazy" />
                  <div class="daily-track-title">${esc(t.title)}</div>
                  <div class="daily-track-artist">${esc(t.channel)}</div>
                </div>
              `).join('')}
            </div>
          </div>
        `;
      }).join('');

      listEl.querySelectorAll('.daily-replay-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const date = btn.dataset.date;
          const day = this.dailyData[date];
          if (day && day.tracks && day.tracks.length > 0) {
            queue = day.tracks.map(t => ({ id: t.id, title: t.title, channel: t.channel }));
            updateQueueUI();
            playSong(queue[0]);
            toast(`▶ Replaying songs from ${date}`);
          }
        });
      });

      listEl.querySelectorAll('.daily-track-item').forEach(item => {
        item.addEventListener('click', () => {
          const id = item.dataset.id;
          const song = { id, title: item.querySelector('.daily-track-title')?.textContent || 'Track', channel: item.querySelector('.daily-track-artist')?.textContent || '' };
          playSong(song);
        });
      });
    },

    exportBackup() {
      const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(this.dailyData, null, 2));
      const a = document.createElement('a');
      a.setAttribute('href', dataStr);
      a.setAttribute('download', `musicflow_daily_backup_${this.todayStr()}.json`);
      document.body.appendChild(a);
      a.click();
      a.remove();
      toast('💾 Daily listening backup exported successfully!');
    }
  };

  /* ================================================================
     1-CLICK APP UPDATE MANAGER
     ================================================================ */
  const AppUpdateManager = {
    currentVersion: '4.0.0-OLEDPro',

    init() {
      $('#appUpdateBtn')?.addEventListener('click', () => this.checkAndUpdate(true));
      $('#settingsCheckUpdateBtn')?.addEventListener('click', () => this.checkAndUpdate(true));
      setTimeout(() => this.checkAndUpdate(false), 5000);
    },

    async checkAndUpdate(interactive = false) {
      if (interactive) toast('🔍 Checking for MusicFlow updates...');
      try {
        const res = await fetch(`/api/check-update?v=${encodeURIComponent(this.currentVersion)}`);
        if (!res.ok) throw new Error('Update server unreachable');
        const data = await res.json();

        if (window.MusicFlowAndroid && typeof window.MusicFlowAndroid.installAppUpdate === 'function') {
          if (data && data.hasUpdate && data.apkUrl && data.apkAvailable !== false) {
            if (interactive) {
              const confirmMsg = `New MusicFlow Update Available!\n\nVersion: ${data.version}\n\n1-Click Install now?`;
              if (await showConfirmDialog({ title: 'Update Available', message: confirmMsg, confirmText: 'Install Update' })) {
                window.MusicFlowAndroid.installAppUpdate(data.apkUrl);
              }
            }
          } else if (interactive) {
            toast('✅ MusicFlow is already up to date!');
          }
        } else {
          if (interactive) {
            toast('🚀 Refreshing MusicFlow Web App...');
            if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
              navigator.serviceWorker.controller.postMessage({ action: 'skipWaiting' });
            }
            setTimeout(() => {
              window.location.reload();
            }, 600);
          }
        }
      } catch (e) {
        if (interactive) {
          toast('⚠️ Could not check for updates. Make sure server is running.');
        }
      }
    }
  };

  /* ----- Start ----- */
  /* ================================================================
     GEMINI AI MANAGER
     All AI-powered features: Trending Discovery, Smart Radio,
     Song Info, Playlist Generator. API key stored in localStorage.
     ================================================================ */
  const GeminiAI = {
    _key: '',
    _workingEndpoint: null,

    // ── Key Management ──────────────────────────────────────────
    getKey() { return this._key || Storage.get('geminiApiKey', ''); },
    // NOTE: the key is device-local on purpose (Storage.setLocal): Storage.set()
    // also POSTs to /api/user-data and wrote the key to data/userData.json.
    setKey(k) {
      this._key = k.trim();
      Storage.setLocal('geminiApiKey', this._key);
      this._workingEndpoint = null;
      Storage.set('geminiWorkingEndpoint', null);
    },
    clearKey() {
      this._key = '';
      Storage.setLocal('geminiApiKey', '');
      this._workingEndpoint = null;
      Storage.set('geminiWorkingEndpoint', null);
    },
    hasKey() { const k = this.getKey(); return k && k.length > 20; },

    // Get candidate endpoints or cached working endpoint
    getEndpoints() {
      if (this._workingEndpoint) return [this._workingEndpoint];
      const saved = Storage.get('geminiWorkingEndpoint', null);
      if (saved) {
        this._workingEndpoint = saved;
        return [saved];
      }
      return [
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent',
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash-exp:generateContent',
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash-latest:generateContent',
        'https://generativelanguage.googleapis.com/v1/models/gemini-1.5-flash:generateContent',
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent',
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-pro:generateContent',
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-pro-latest:generateContent',
        'https://generativelanguage.googleapis.com/v1/models/gemini-pro:generateContent',
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-pro:generateContent'
      ];
    },

    async _fetchWithTimeout(url, opts = {}, timeoutMs = 15000) {
      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), timeoutMs);
      try {
        return await fetch(url, Object.assign({}, opts, { signal: controller.signal }));
      } catch (err) {
        if (err && err.name === 'AbortError') throw new Error('Gemini API request timed out');
        throw err;
      } finally {
        clearTimeout(tid);
      }
    },

    // Auto-discover the exact supported model from Google's ModelService
    async discoverAvailableModel(key) {
      const versions = ['v1beta', 'v1'];
      for (const ver of versions) {
        try {
          const res = await this._fetchWithTimeout(`https://generativelanguage.googleapis.com/${ver}/models`, {
            headers: { 'x-goog-api-key': key }
          }, 10000);
          if (res.ok) {
            const data = await res.json();
            const models = data?.models || [];
            const candidate = models.find(m => {
              const methods = m.supportedGenerationMethods || [];
              const name = (m.name || '').toLowerCase();
              return methods.includes('generateContent') &&
                     (name.includes('flash') || name.includes('gemini') || name.includes('pro'));
            }) || models.find(m => (m.supportedGenerationMethods || []).includes('generateContent'));

            if (candidate && candidate.name) {
              const modelPath = candidate.name.startsWith('models/') ? candidate.name : `models/${candidate.name}`;
              return `https://generativelanguage.googleapis.com/${ver}/${modelPath}:generateContent`;
            }
          }
        } catch (e) {
          console.warn('[GeminiAI] discoverModel error', ver, e);
        }
      }
      return null;
    },

    // ── Direct Gemini API caller (100% standalone, auto-recovering) ──
    async callGemini(prompt, temperature = 0.3, maxTokens = 1500) {
      const key = this.getKey();
      if (!key) throw new Error('Missing Gemini API key. Add it in Settings.');

      const endpoints = this.getEndpoints();
      let lastError = null;

      const bodyPayload = JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature,
          maxOutputTokens: maxTokens
        }
      });

      for (const endpoint of endpoints) {
        try {
          const res = await this._fetchWithTimeout(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': key
            },
            body: bodyPayload
          }, 18000);

          if (res.ok) {
            const data = await res.json();
            const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
            // Cache successful endpoint
            this._workingEndpoint = endpoint;
            Storage.set('geminiWorkingEndpoint', endpoint);
            return text;
          }

          const errData = await res.json().catch(() => ({}));
          const msg = errData?.error?.message || `HTTP ${res.status}`;

          // If not found or unsupported model, continue to try other models
          if (res.status === 404 || msg.toLowerCase().includes('not found') || msg.toLowerCase().includes('not supported')) {
            lastError = new Error(msg);
            continue;
          }
          // If invalid key or quota, fail immediately
          throw new Error(msg);
        } catch (err) {
          lastError = err;
          const lower = (err.message || '').toLowerCase();
          if (lower.includes('not found') || lower.includes('not supported') || lower.includes('404')) {
            continue;
          }
          throw err;
        }
      }

      // If preset endpoints were not found, auto-discover via ModelService.ListModels
      const discovered = await this.discoverAvailableModel(key);
      if (discovered) {
        try {
          const res = await this._fetchWithTimeout(discovered, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': key
            },
            body: bodyPayload
          }, 18000);
          if (res.ok) {
            const data = await res.json();
            const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
            this._workingEndpoint = discovered;
            Storage.set('geminiWorkingEndpoint', discovered);
            return text;
          }
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData?.error?.message || `HTTP ${res.status}`);
        } catch (err) {
          throw err;
        }
      }

      throw lastError || new Error('No supported Gemini model found for this key. Please verify key at aistudio.google.com');
    },

    // Safely extract JSON array from Gemini text (handles code fences, explanations)
    parseJsonArray(text) {
      if (!text) return [];
      try {
        const match = text.match(/\[[\s\S]*\]/);
        if (match) return JSON.parse(match[0]);
      } catch (e) {
        console.warn('[GeminiAI] JSON parse error:', e);
      }
      return [];
    },

    // ── Trending Discovery ───────────────────────────────────────
    async getTrending(region = 'india', type = 'trending') {
      const regionNames = {
        india: 'India (Bollywood, Punjabi, South and Indie)',
        global: 'Global (Billboard Hot 100, Spotify Global Top Hits)',
        punjabi: 'Punjabi (Latest Punjabi chartbusters and viral hits)',
        english: 'English (US/UK pop, hip-hop and global trending hits)'
      };
      const regionLabel = regionNames[region] || region;

      const prompts = {
        trending: `List 15 real popular trending hit songs right now in ${regionLabel}. Focus on current chart toppers and viral tracks. Return ONLY a valid JSON array of objects with "title" and "artist". Example: [{"title":"Song Name","artist":"Artist Name"}]. Pure JSON only, no markdown, no explanation.`,
        movies: `List 15 famous soundtrack hit songs from recent movies in ${regionLabel}. Return ONLY a valid JSON array of objects with "title" and "artist": [{"title":"Song Name","artist":"Singer Name"}]. Pure JSON only.`,
        reels: `List 15 songs currently most viral on Instagram Reels, YouTube Shorts and TikTok in ${regionLabel}. Return ONLY a valid JSON array of objects with "title" and "artist": [{"title":"Song Name","artist":"Artist Name"}]. Pure JSON only.`
      };
      const prompt = prompts[type] || prompts.trending;
      const text = await this.callGemini(prompt, 0.3, 1400);
      return { songs: this.parseJsonArray(text) };
    },

    // ── Smart Radio (AI picks similar songs) ────────────────────
    async getSmartRadio(song) {
      if (!song) return { songs: [] };
      const title = song.title || '';
      const artist = song.channel || song.artist || '';
      const prompt = `I am listening to "${title}" by "${artist}". Recommend 12 songs that match this vibe, musical genre, and energy. Mix the artist's other hits with other great artists. Return ONLY a valid JSON array: [{"title":"Song Name","artist":"Artist Name"}]. Pure JSON only.`;
      const text = await this.callGemini(prompt, 0.4, 900);
      return { songs: this.parseJsonArray(text) };
    },

    // ── Song Info ────────────────────────────────────────────────
    async getSongInfo(song) {
      if (!song) return { info: '' };
      const title = song.title || '';
      const artist = song.channel || song.artist || '';
      const prompt = `Give a concise 2-sentence engaging description of the song "${title}" by "${artist}". Mention its vibe/genre and why listeners love it. Under 50 words.`;
      const text = await this.callGemini(prompt, 0.6, 200);
      return { info: text.trim() };
    },

    // ── Playlist Generator ───────────────────────────────────────
    async generatePlaylist(userPrompt) {
      const prompt = `Create a custom music playlist for this request: "${userPrompt}". Provide 15 real popular songs that match this mood. Return ONLY a valid JSON array: [{"title":"Song Name","artist":"Artist Name"}]. Pure JSON only.`;
      const text = await this.callGemini(prompt, 0.5, 1100);
      return { songs: this.parseJsonArray(text) };
    },

    // ── Init UI bindings ─────────────────────────────────────────
    init() {
      this._key = Storage.get('geminiApiKey', '');
      this._bindSettings();
      this._updateSettingsUI();
    },

    _bindSettings() {
      const keyInput = $('#settingGeminiKey');
      const saveBtn  = $('#geminiKeySaveBtn');
      const clearBtn = $('#geminiKeyClearBtn');

      // Pre-fill masked key
      if (keyInput && this.hasKey()) {
        keyInput.value = this.getKey().slice(0, 6) + '••••••••••••••••••';
      }

      saveBtn?.addEventListener('click', () => {
        const val = keyInput ? keyInput.value.trim() : '';
        if (!val || val.includes('•')) { toast('Paste your full Gemini API key first'); return; }
        if (val.length < 20) { toast('Key looks too short — check it again'); return; }
        this.setKey(val);
        this._updateSettingsUI();
        toast('✨ AI Key saved — Gemini features unlocked!');
        // Show masked
        if (keyInput) keyInput.value = val.slice(0, 6) + '••••••••••••••••••';
        // Auto-refresh AI Discover if open
        if (typeof AiDiscoverManager !== 'undefined' && AiDiscoverManager.initialized) {
          AiDiscoverManager.load();
        }
      });

      clearBtn?.addEventListener('click', () => {
        this.clearKey();
        if (keyInput) keyInput.value = '';
        this._updateSettingsUI();
        toast('AI key removed');
      });

      $('#aiGoToSettingsBtn')?.addEventListener('click', () => {
        $('#settingsBtn')?.click();
      });
    },

    _updateSettingsUI() {
      const statusRow = $('#aiStatusRow');
      const noKeyWarn = $('#aiNoKeyWarning');
      if (statusRow) statusRow.style.display = this.hasKey() ? '' : 'none';
      if (noKeyWarn) noKeyWarn.style.display = this.hasKey() ? 'none' : '';
    }
  };

  /* ================================================================
     AI DISCOVER PAGE MANAGER
     ================================================================ */
  const AiDiscoverManager = {
    initialized: false,
    currentType: 'trending',
    currentRegion: 'india',
    _lastSongs: [],
    _searchCache: new Map(), // query → song object from search results

    init() {
      if (this.initialized) return;
      this.initialized = true;

      // Type pills
      $('#aiDiscoverTypePills')?.addEventListener('click', (e) => {
        const pill = e.target.closest('[data-aitype]');
        if (!pill) return;
        $$('#aiDiscoverTypePills .mood-pill').forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        this.currentType = pill.dataset.aitype;
        const playlistBox = $('#aiPlaylistGenBox');
        const regionPills = $('#aiRegionPills');
        if (playlistBox) playlistBox.style.display = this.currentType === 'playlist' ? '' : 'none';
        if (regionPills) regionPills.style.display = this.currentType === 'playlist' ? 'none' : '';
        if (this.currentType !== 'playlist') this.load();
        else { const g = $('#aiDiscoverGrid'); if (g) g.innerHTML = '<p style="grid-column:1/-1;text-align:center;padding:40px;color:var(--text-muted);">Enter a prompt above and hit Generate</p>'; }
      });

      // Region pills
      $('#aiRegionPills')?.addEventListener('click', (e) => {
        const pill = e.target.closest('[data-region]');
        if (!pill) return;
        $$('#aiRegionPills .mood-pill').forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        this.currentRegion = pill.dataset.region;
        this.load();
      });

      // Refresh
      $('#aiRefreshBtn')?.addEventListener('click', () => this.load());

      // Play All
      $('#aiPlayAllBtn')?.addEventListener('click', () => {
        if (!this._lastSongs.length) { toast('No songs loaded'); return; }
        queue.length = 0;
        this._lastSongs.forEach(s => queue.push(s));
        currentIndex = 0;
        playSong(this._lastSongs[0]);
        updateQueueUI();
        toast(`AI Discover — playing ${this._lastSongs.length} songs`);
      });

      // AI Playlist generate button
      $('#aiPlaylistGenBtn')?.addEventListener('click', () => this.generatePlaylist());

      // Enter key on prompt input
      $('#aiPlaylistPromptInput')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this.generatePlaylist();
      });

      this.load();
    },

    _showThinking(msg = 'Gemini AI is thinking...') {
      const grid = $('#aiDiscoverGrid');
      if (!grid) return;
      grid.innerHTML = `<div class="ai-thinking-card">
        <div class="ai-thinking-dots"><span></span><span></span><span></span></div>
        <p style="font-size:14px;color:var(--text-secondary);">${esc(msg)}</p>
      </div>`;
    },

    async load() {
      if (!GeminiAI.hasKey()) {
        GeminiAI._updateSettingsUI();
        const grid = $('#aiDiscoverGrid');
        if (grid) grid.innerHTML = '';
        return;
      }
      GeminiAI._updateSettingsUI();

      const labels = { trending:'Trending Now', movies:'Movie Hits', reels:'Viral Reels' };
      const title = $('#aiDiscoverResultTitle');
      if (title) title.textContent = `${labels[this.currentType] || 'AI Results'} — ${this.currentRegion.charAt(0).toUpperCase()+this.currentRegion.slice(1)}`;

      this._showThinking(`Asking Gemini about ${labels[this.currentType] || ''} in ${this.currentRegion}...`);

      try {
        const data = await GeminiAI.getTrending(this.currentRegion, this.currentType);
        const songs = data.songs || [];
        if (!songs.length) {
          const grid = $('#aiDiscoverGrid');
          if (grid) grid.innerHTML = '<p style="grid-column:1/-1;text-align:center;padding:40px;color:var(--text-muted);">Gemini returned no results. Try another region.</p>';
          return;
        }
        await this._searchAndRender(songs);
      } catch(e) {
        const grid = $('#aiDiscoverGrid');
        if (grid) grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:40px;"><p style="color:var(--text-muted);margin-bottom:12px;">AI Error: ${esc(e && e.message ? e.message : 'Unknown error')}</p><p style="font-size:12px;color:var(--text-muted);">Check your Gemini API key in Settings</p></div>`;
      }
    },

    async generatePlaylist() {
      const inp = $('#aiPlaylistPromptInput');
      const prompt = inp ? inp.value.trim() : '';
      if (!prompt) { toast('Type a playlist idea first'); inp?.focus(); return; }
      if (!GeminiAI.hasKey()) { toast('Add Gemini API key in Settings first'); return; }

      const btn = $('#aiPlaylistGenBtn');
      if (btn) { btn.textContent = 'Generating...'; btn.classList.add('loading'); }
      this._showThinking(`Creating playlist for: "${prompt}"`);

      try {
        const data = await GeminiAI.generatePlaylist(prompt);
        const songs = data.songs || [];
        if (!songs.length) { toast('No songs generated — try a different prompt'); return; }
        await this._searchAndRender(songs);
        const title = $('#aiDiscoverResultTitle');
        if (title) title.textContent = `AI Playlist: ${prompt.slice(0,30)}`;
      } catch(e) {
        toast('Playlist generation failed: ' + e.message);
      } finally {
        if (btn) { btn.textContent = 'Generate'; btn.classList.remove('loading'); }
      }
    },

    async _searchAndRender(aiSongs) {
      const grid = $('#aiDiscoverGrid');
      if (!grid) return;

      // Show skeleton placeholders while searching
      grid.innerHTML = aiSongs.map((_, i) => `
        <div class="result-card skeleton-card" style="min-height:80px;background:rgba(255,255,255,0.03);border-radius:12px;"></div>
      `).join('');

      const resolved = [];
      // Search each AI-suggested song in batches of 4
      const BATCH = 4;
      for (let i = 0; i < aiSongs.length; i += BATCH) {
        const batch = aiSongs.slice(i, i + BATCH);
        const results = await Promise.allSettled(
          batch.map(s => this._searchOne(`${s.title} ${s.artist}`))
        );
        results.forEach(r => { if (r.status === 'fulfilled' && r.value) resolved.push(r.value); });
      }

      this._lastSongs = resolved;
      if (!resolved.length) {
        grid.innerHTML = '<p style="grid-column:1/-1;text-align:center;padding:40px;color:var(--text-muted);">Could not find songs on YouTube. Try a different region.</p>';
        return;
      }

      renderRecommendationCards(grid, resolved);
      // Add AI badge to each card
      grid.querySelectorAll('.result-card').forEach(card => {
        card.style.position = 'relative';
        const badge = document.createElement('div');
        badge.className = 'ai-source-badge';
        badge.textContent = 'AI';
        card.insertBefore(badge, card.firstChild);
      });
    },

    async _searchOne(query) {
      if (this._searchCache.has(query)) return this._searchCache.get(query);
      try {
        const r = await fetch(`/api/search?q=${encodeURIComponent(query)}&limit=1`);
        if (!r.ok) return null;
        const data = await r.json();
        const songs = Array.isArray(data) ? data : (data.results || data.songs || []);
        const song = songs[0] || null;
        if (song) {
          if (this._searchCache.size >= 200) {
            this._searchCache.delete(this._searchCache.keys().next().value);
          }
          this._searchCache.set(query, song);
        }
        return song;
      } catch { return null; }
    }
  };

  /* ================================================================
     AI SMART RADIO — upgrade existing SongRadioManager with Gemini
     ================================================================ */
  const AiSmartRadio = {
    async start(song) {
      if (!song) return;
      if (!GeminiAI.hasKey()) {
        // Fall back to basic song-radio API
        SongRadioManager.startFromSong(song);
        return;
      }
      toast('AI Radio — Gemini is curating your station...');
      try {
        const data = await GeminiAI.getSmartRadio(song);
        const aiSongs = data.songs || [];
        if (!aiSongs.length) throw new Error('no songs');

        // Search each AI-recommended song
        const resolved = [];
        const BATCH = 3;
        for (let i = 0; i < aiSongs.length; i += BATCH) {
          const batch = aiSongs.slice(i, i + BATCH);
          const results = await Promise.allSettled(
            batch.map(s => AiDiscoverManager._searchOne(`${s.title} ${s.artist}`))
          );
          results.forEach(r => { if (r.status === 'fulfilled' && r.value) resolved.push(r.value); });
        }

        if (!resolved.length) throw new Error('no results');
        queue.length = 0;
        [song, ...resolved].forEach(s => { if (s) queue.push(s); });
        currentIndex = 0;
        playSong(song); // keep current song first
        updateQueueUI();
        toast(`AI Radio active — ${resolved.length} songs curated for you`);
      } catch(e) {
        SongRadioManager.startFromSong(song); // fallback
      }
    }
  };

  /* ================================================================
     AI SONG INFO — shows below fullscreen player
     ================================================================ */
  const AiSongInfo = {
    _currentId: null,
    _card: null,

    init() {
      // Inject info card into fullscreen player
      const sfp = $('#spotifyFullscreenPlayer');
      if (!sfp) return;
      const card = document.createElement('div');
      card.className = 'ai-song-info-card';
      card.id = 'aiSongInfoCard';
      card.innerHTML = `<div class="ai-song-info-header">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:12px;height:12px;"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>
        Gemini AI · Song Context
      </div>
      <div id="aiSongInfoText" style="font-size:13px;line-height:1.6;color:var(--text-secondary);"></div>`;
      sfp.appendChild(card);
      this._card = card;
    },

    async fetch(song) {
      if (!GeminiAI.hasKey() || !song || !this._card) return;
      if (this._currentId === song.id) return; // already loaded
      this._currentId = song.id;

      const textEl = $('#aiSongInfoText');
      if (textEl) textEl.textContent = 'Asking Gemini...';
      this._card.classList.add('visible');

      try {
        const data = await GeminiAI.getSongInfo(song);
        if (data.info && this._currentId === song.id) {
          if (textEl) textEl.textContent = data.info;
        }
      } catch {
        if (textEl) textEl.textContent = '';
        this._card.classList.remove('visible');
        this._currentId = null;
      }
    },

    clear() { this._currentId = null; if (this._card) this._card.classList.remove('visible'); }
  };

  /* ================================================================
     PLAYBACK SPEED CONTROL
     ================================================================ */
  const SpeedController = {
    current: 1,
    options: [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2],
    init() {
      const speedBtn  = $('#speedBtn');
      const sfpSpeedBtn = $('#sfpSpeedBtn');
      const popup     = $('#speedPopup');
      if (!popup) return;

      // Toggle popup
      const togglePopup = (e) => {
        e.stopPropagation();
        popup.style.display = popup.style.display === 'flex' ? 'none' : 'flex';
      };
      speedBtn?.addEventListener('click', togglePopup);
      sfpSpeedBtn?.addEventListener('click', togglePopup);

      // Click on speed option
      popup.addEventListener('click', (e) => {
        const opt = e.target.closest('.speed-opt');
        if (!opt) return;
        const speed = parseFloat(opt.dataset.speed);
        if (isNaN(speed)) return;
        this.apply(speed);
        popup.style.display = 'none';
      });

      // Close on outside click
      document.addEventListener('click', (e) => {
        if (popup && popup.style.display === 'flex' && !popup.contains(e.target)) {
          popup.style.display = 'none';
        }
      });
    },
    apply(speed) {
      this.current = speed;
      const label = speed === 1 ? '1×' : speed + '×';
      // Apply to main audio element
      if (audioPlayer) audioPlayer.playbackRate = speed;
      // Apply to crossfade B-player if exists
      const playerB = $('#audioPlayerB');
      if (playerB) playerB.playbackRate = speed;
      // Update all labels
      const speedLabel = $('#speedLabel');
      if (speedLabel) speedLabel.textContent = label;
      const sfpSpeedLabel = $('#sfpSpeedLabel');
      if (sfpSpeedLabel) sfpSpeedLabel.textContent = label;
      // Mark active option
      $$('.speed-opt').forEach(o => o.classList.toggle('active', parseFloat(o.dataset.speed) === speed));
      toast(`⚡ Speed: ${label}`);
    },
    getRate() { return this.current; }
  };

  /* ================================================================
     SONG RADIO
     ================================================================ */
  const SongRadioManager = {
    active: false,
    toastEl: null,
    init() {
      this.toastEl = $('#songRadioToast');
      $('#sfpRadioBtn')?.addEventListener('click', () => {
        if (currentSong && typeof AiSmartRadio !== 'undefined') {
          AiSmartRadio.start(currentSong);
        } else {
          this.start();
        }
      });
      $('#srtClose')?.addEventListener('click', () => this.dismissToast());
      // Also bind song card radio context (delegated)
      document.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action="radio"]');
        if (!btn) return;
        const card = btn.closest('[data-id]');
        if (!card) return;
        // Find song from card — look in results or queue
        const id = card.dataset.id;
        const song = [...queue, ...(recommendedSongs || [])].find(s => s && s.id === id);
        if (song) this.startFromSong(song);
      });
    },
    async start() {
      if (!currentSong) { toast('▶️ Play a song first to start Radio'); return; }
      this.startFromSong(currentSong);
    },
    async startFromSong(song) {
      toast('📻 Building Radio...');
      let songs = [];
      try {
        const res = await fetch(`/api/song-radio/${encodeURIComponent(song.id)}`);
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data) && data.length > 0) songs = data;
        }
      } catch(e) {}

      // Fallback: search for artist hits
      if (!songs || !songs.length) {
        try {
          const q = `${song.channel || song.artist || ''} top songs`;
          const sRes = await fetch(`/api/search?q=${encodeURIComponent(q)}&limit=15`);
          if (sRes.ok) {
            const sData = await sRes.json();
            const found = Array.isArray(sData) ? sData : (sData.results || sData.songs || []);
            if (found.length) songs = [song, ...found.filter(s => s.id !== song.id)];
          }
        } catch(e) {}
      }

      if (songs && songs.length) {
        queue.length = 0;
        songs.forEach(s => queue.push(s));
        currentIndex = 0;
        playSong(songs[0]);
        updateQueueUI();
        this.showToast(song.title);
      } else {
        toast('📻 Could not build radio for this track');
      }
    },
    showToast(title) {
      if (!this.toastEl) return;
      const el = $('#srtTitle');
      if (el) el.textContent = `Radio: ${String(title).slice(0, 30)}`;
      this.toastEl.style.display = 'flex';
      clearTimeout(this._timer);
      this._timer = setTimeout(() => this.dismissToast(), 8000);
    },
    dismissToast() {
      if (this.toastEl) this.toastEl.style.display = 'none';
    }
  };

  /* ================================================================
     CHARTS PAGE MANAGER
     ================================================================ */
  const ChartsManager = {
    initialized: false,
    loading: false,
    init() {
      if (this.initialized) return;
      this.initialized = true;

      // Chart pill clicks
      $('#chartTypePills')?.addEventListener('click', (e) => {
        const pill = e.target.closest('[data-chart]');
        if (!pill) return;
        $$('#chartTypePills .mood-pill').forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        const chart = pill.dataset.chart;
        const labels = {
          global50: '🌍 Global Top 50', india40: '🇮🇳 India Top 40',
          viral: '🔥 Viral Hits', new_releases: '✨ New Releases',
          decades90s: '📼 90s Hits', decades2000s: '🎸 2000s Hits'
        };
        const title = $('#chartsTitle');
        if (title) title.textContent = labels[chart] || chart;
        this.load(chart);
      });

      // Refresh button
      $('#refreshChartsBtn')?.addEventListener('click', () => {
        const active = $('#chartTypePills .mood-pill.active');
        const chart = active ? active.dataset.chart : 'global50';
        this.load(chart);
      });

      // Play All button
      $('#playAllChartsBtn')?.addEventListener('click', () => {
        const grid = $('#chartsGrid');
        if (!grid) return;
        const cards = grid.querySelectorAll('.result-card');
        if (!cards.length) { toast('No tracks to play'); return; }
        // Build a queue from grid cards by matching IDs to loaded data
        const songs = this._lastSongs;
        if (songs && songs.length) {
          queue.length = 0;
          songs.forEach(s => queue.push(s));
          currentIndex = 0;
          playSong(songs[0]);
          updateQueueUI();
          toast(`▶️ Playing all ${songs.length} chart tracks`);
        }
      });

      // Load default chart
      this.load('global50');
    },
    _lastSongs: [],
    async load(chart) {
      if (this.loading) return;
      this.loading = true;
      const grid = $('#chartsGrid');
      if (!grid) { this.loading = false; return; }
      grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:60px 20px;color:var(--text-secondary);">
        <div class="spinner" style="margin:0 auto 16px;width:40px;height:40px;border-width:3px;"></div>
        <p style="font-size:14px;">Loading charts...</p></div>`;
      let songs = [];
      try {
        const res = await fetch(`/api/charts?chart=${encodeURIComponent(chart)}`);
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data) && data.length > 0) songs = data;
        }
      } catch (e) {}

      // Fallback: search YouTube directly if /api/charts is not present
      if (!songs || !songs.length) {
        const queries = {
          global50: 'top 50 songs hits global 2026',
          india40: 'top songs india hindi hits 2026',
          viral: 'viral hits songs reels tiktok',
          new_releases: 'new music release songs 2026',
          decades90s: '90s hit songs bollywood hollywood',
          decades2000s: '2000s superhit songs'
        };
        try {
          const q = queries[chart] || 'top songs';
          const sRes = await fetch(`/api/search?q=${encodeURIComponent(q)}&limit=25`);
          if (sRes.ok) {
            const sData = await sRes.json();
            songs = Array.isArray(sData) ? sData : (sData.results || sData.songs || []);
          }
        } catch (e) {}
      }

      this._lastSongs = songs || [];
      if (!songs || !songs.length) {
        grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:40px;">
          <p style="color:var(--text-muted);margin-bottom:12px;">Could not load chart. Tap Retry.</p>
          <button type="button" class="charts-retry-btn" style="background:var(--accent);color:#000;border:none;padding:8px 20px;border-radius:20px;cursor:pointer;font-weight:600;min-height:44px;">Retry</button>
        </div>`;
        grid.querySelector('.charts-retry-btn')?.addEventListener('click', () => this.load(chart));
      } else {
        this._renderWithRanks(grid, songs, chart);
      }
      this.loading = false;
    },
    _renderWithRanks(container, songs, chart) {
      renderRecommendationCards(container, songs);
      // Overlay rank badges on each card
      const cards = container.querySelectorAll('.result-card');
      songs.forEach((song, i) => {
        if (!cards[i]) return;
        const badge = document.createElement('div');
        badge.className = 'chart-rank';
        badge.textContent = '#' + (i + 1);
        cards[i].style.position = 'relative';
        cards[i].insertBefore(badge, cards[i].firstChild);
      });
    }
  };
  // Expose globally for retry button
  window.ChartsManager = ChartsManager;

  /* ================================================================
     TRENDING PAGE MANAGER
     ================================================================ */
  const TrendingManager = {
    initialized: false,
    loading: false,
    init() {
      if (this.initialized) return;
      this.initialized = true;

      // Region pill clicks
      $('#trendingRegionPills')?.addEventListener('click', (e) => {
        const pill = e.target.closest('[data-region]');
        if (!pill) return;
        $$('#trendingRegionPills .mood-pill').forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        const region = pill.dataset.region;
        const labels = {
          global: '🌍 Global Trending', india: '🇮🇳 India Trending',
          punjabi: '🎵 Punjabi Trending', kpop: '🇰🇷 K-Pop Trending', english: '🇺🇸 English Trending'
        };
        const title = $('#trendingTitle');
        if (title) title.textContent = labels[region] || 'Trending';
        this.load(region);
      });

      // Refresh
      $('#refreshTrendingBtn')?.addEventListener('click', () => {
        const active = $('#trendingRegionPills .mood-pill.active');
        const region = active ? active.dataset.region : 'global';
        this.load(region);
      });

      // Play All
      $('#playAllTrendingBtn')?.addEventListener('click', () => {
        const songs = this._lastSongs;
        if (!songs || !songs.length) { toast('No tracks to play'); return; }
        queue.length = 0;
        songs.forEach(s => queue.push(s));
        currentIndex = 0;
        playSong(songs[0]);
        updateQueueUI();
        toast(`🔥 Playing ${songs.length} trending tracks`);
      });

      // Load default region
      this.load('global');
    },
    _lastSongs: [],
    async load(region) {
      if (this.loading) return;
      this.loading = true;
      const grid = $('#trendingGrid');
      if (!grid) { this.loading = false; return; }
      grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:60px 20px;color:var(--text-secondary);">
        <div class="spinner" style="margin:0 auto 16px;width:40px;height:40px;border-width:3px;"></div>
        <p style="font-size:14px;">Fetching trending music...</p></div>`;
      let songs = [];
      try {
        const res = await fetch(`/api/trending?region=${encodeURIComponent(region)}`);
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data) && data.length > 0) songs = data;
        }
      } catch (e) {}

      // Fallback: search YouTube directly if /api/trending is not present
      if (!songs || !songs.length) {
        const queries = {
          global: 'trending songs billboard hot hits global 2026',
          india: 'trending songs india bollywood hits 2026',
          punjabi: 'trending punjabi latest songs 2026',
          kpop: 'trending kpop songs 2026',
          english: 'trending english billboard songs 2026'
        };
        try {
          const q = queries[region] || 'trending songs';
          const sRes = await fetch(`/api/search?q=${encodeURIComponent(q)}&limit=25`);
          if (sRes.ok) {
            const sData = await sRes.json();
            songs = Array.isArray(sData) ? sData : (sData.results || sData.songs || []);
          }
        } catch (e) {}
      }

      this._lastSongs = songs || [];
      if (!songs || !songs.length) {
        grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:40px;">
          <p style="color:var(--text-muted);margin-bottom:12px;">Could not load trending. Tap Retry.</p>
          <button type="button" class="trending-retry-btn" style="background:var(--accent);color:#000;border:none;padding:8px 20px;border-radius:20px;cursor:pointer;font-weight:600;min-height:44px;">Retry</button>
        </div>`;
        grid.querySelector('.trending-retry-btn')?.addEventListener('click', () => this.load(region));
      } else {
        this._renderWithTrend(grid, songs);
      }
      this.loading = false;
    },
    _renderWithTrend(container, songs) {
      renderRecommendationCards(container, songs);
      // Add trending position badges
      const cards = container.querySelectorAll('.result-card');
      songs.forEach((song, i) => {
        if (!cards[i]) return;
        const badge = document.createElement('div');
        badge.className = 'trending-badge';
        badge.textContent = i === 0 ? '🔥 #1' : (i < 3 ? '🔥 #' + (i+1) : '#' + (i+1));
        cards[i].style.position = 'relative';
        cards[i].insertBefore(badge, cards[i].firstChild);
      });
    }
  };
  // Expose globally for retry button
  window.TrendingManager = TrendingManager;

  /* ----- Offline/Online Banner & Sync Resilience ----- */
  const NetworkBanner = {
    el: null,
    init() {
      const update = () => {
        if (!navigator.onLine) {
          if (!this.el) {
            this.el = document.createElement('div');
            this.el.className = 'mf-offline-banner';
            this.el.setAttribute('role', 'status');
            this.el.setAttribute('aria-live', 'polite');
            this.el.innerHTML = `<span>📡 You are offline — Downloaded &amp; Local songs still play</span> <button type="button" class="mf-offline-lib-btn">Offline Library</button>`;
            this.el.querySelector('.mf-offline-lib-btn')?.addEventListener('click', () => {
              navigateTo('library');
            });
            document.body.appendChild(this.el);
          }
          this.el.style.display = 'flex';
          if (typeof PlaybackController !== 'undefined') PlaybackController.onNetworkChange(false);
        } else {
          if (this.el) this.el.style.display = 'none';
          if (typeof Storage !== 'undefined' && Storage.flush) Storage.flush();
          if (typeof PlaybackController !== 'undefined') PlaybackController.onNetworkChange(true);
        }
      };
      window.addEventListener('online', update);
      window.addEventListener('offline', update);
      update();
    }
  };

  /* ----- Native Download Progress Bridge (Android) ----- */
  window.onNativeDownloadUpdate = function (payload) {
    if (!payload || typeof payload !== 'object') return;
    const dlBar = document.getElementById('downloadBar');
    const dlBarTitle = document.getElementById('dlBarTitle');
    const dlBarMeta = document.getElementById('dlBarMeta');
    const dlBarPct = document.getElementById('dlBarPct');
    const dlBarFill = document.getElementById('dlBarFill');
    const state = String(payload.state || '').toUpperCase();
    const pct = Math.max(0, Math.min(100, Number(payload.progress) || 0));
    if (dlBar) {
      dlBar.style.display = '';
      dlBar.classList.add('dl-bar-active');
      dlBar.classList.remove('dl-bar-hiding');
    }
    if (dlBarTitle) {
      dlBarTitle.textContent = state === 'COMPLETED' ? `✅ ${payload.title || 'Downloaded'}`
        : state === 'FAILED' ? `❌ ${payload.title || 'Download failed'}`
        : state === 'CANCELLED' ? `⛔ Cancelled`
        : state === 'PAUSED' ? `⏸ ${payload.title || 'Paused'}`
        : `⬇️ ${payload.title || 'Downloading'}`;
    }
    if (dlBarMeta) dlBarMeta.textContent = String(payload.message || state);
    if (dlBarPct) dlBarPct.textContent = state === 'COMPLETED' ? '100%' : (state === 'FAILED' || state === 'CANCELLED' ? '' : `${pct}%`);
    if (dlBarFill) {
      dlBarFill.classList.toggle('dl-bar-indeterminate', state === 'QUEUED' || (state === 'DOWNLOADING' && pct === 0));
      dlBarFill.style.width = state === 'COMPLETED' ? '100%' : `${pct}%`;
    }
    if (state === 'COMPLETED' || state === 'FAILED' || state === 'CANCELLED') {
      if (typeof DownloadedSongsManager !== 'undefined' && DownloadedSongsManager.recordHistory) {
        DownloadedSongsManager.recordHistory({
          id: payload.id || '',
          title: payload.title || 'Track',
          format: payload.format || 'audio',
          quality: payload.quality || '',
          status: state.toLowerCase(),
          size: Number(payload.bytes) || 0,
          error: payload.error || null,
          at: Date.now(),
        });
      }
      if (state === 'COMPLETED' && dlBar) dlBar.classList.add('dl-bar-done');
      if (state === 'COMPLETED' && typeof DownloadedSongsManager !== 'undefined' && DownloadedSongsManager.syncNativeOfflineTracks) {
        DownloadedSongsManager.syncNativeOfflineTracks();
      }
      setTimeout(() => {
        if (dlBar && dlBar.style.display !== 'none') {
          dlBar.classList.add('dl-bar-hiding');
          setTimeout(() => { if (dlBar.classList.contains('dl-bar-hiding')) dlBar.style.display = 'none'; }, 400);
        }
      }, state === 'FAILED' ? 5000 : 3000);
    }
  };

  /* ----- Start ----- */
  init();
  NetworkBanner.init();
})();
