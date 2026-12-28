const CACHE_NAME = 'musicflow-v4.0.0-oledpro';

const ASSETS = [
  '/',
  '/index.html',
  '/css/style.css',
  '/js/app.js',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/logo-mark.png'
];

const APP_SHELL_PATHS = new Set(['/', '/index.html', '/css/style.css', '/js/app.js', '/manifest.json']);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.all(
        ASSETS.map((asset) => cache.add(asset).catch((err) => {
          console.warn('[sw] could not precache', asset, err && err.message);
        }))
      );
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.action === 'skipWaiting') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Audio streams, downloads, offline-stream, prefetch, or websocket/ranges must bypass cache
  if (url.pathname.startsWith('/api/stream') ||
      url.pathname.startsWith('/api/offline-stream') ||
      url.pathname.startsWith('/api/prefetch') ||
      url.pathname.startsWith('/api/download') ||
      url.pathname.startsWith('/api/playlist-download') ||
      req.headers.has('range')) {
    return;
  }

  // Network-first with cache fallback for API search and metadata requests
  if (url.origin === self.location.origin && (url.pathname.startsWith('/api/search') || url.pathname.startsWith('/api/suggestions') || url.pathname.startsWith('/api/recommendations'))) {
    const cleanUrl = new URL(req.url);
    cleanUrl.searchParams.delete('t');
    const cacheReq = cleanUrl.toString();

    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(cacheReq);
        try {
          const networkRes = await fetch(req);
          if (networkRes && networkRes.status === 200) {
            cache.put(cacheReq, networkRes.clone()).catch(() => {});
            return networkRes;
          }
          return cached || networkRes;
        } catch {
          if (cached) return cached;
          return new Response(JSON.stringify({ error: 'Offline' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Live API endpoints bypass cache completely
  if (url.pathname.startsWith('/api/') || url.pathname === '/health' || url.pathname === '/MusicFlow.apk') {
    return;
  }

  // Core app shell: Network-first so users never get stuck on stale app.js/style.css
  if (APP_SHELL_PATHS.has(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        try {
          const networkRes = await fetch(req);
          if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
            cache.put(req, networkRes.clone()).catch(() => {});
          }
          return networkRes;
        } catch {
          const cached = await cache.match(req);
          if (cached) return cached;
          if (req.mode === 'navigate') {
            const fallback = await cache.match('/index.html');
            if (fallback) return fallback;
          }
          return Response.error();
        }
      })
    );
    return;
  }

  // Static binary/icon assets: Cache First, falling back to network
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
          const cacheCopy = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, cacheCopy)).catch(() => {});
        }
        return networkResponse;
      }).catch(async () => {
        if (req.mode === 'navigate') {
          const fallback = await caches.match('/index.html');
          if (fallback) return fallback;
        }
        return Response.error();
      });
    })
  );
});
