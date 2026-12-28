const CACHE_PREFIX = 'homeops-demo-';
const CACHE_NAME = CACHE_PREFIX + '__BUILD_VERSION__';
const IMMUTABLE_RE = /\/[^/]+-[A-Za-z0-9]{8,16}\.(?:js|css|html)$/;
const STATIC_ASSET_RE = /\/(?:icon\.svg|apple-touch-icon\.png|icon-\d+\.png|manifest\.webmanifest)$/;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  // Navigation / HTML shell: NetworkFirst so deployments take effect immediately while staying offline-capable.
  if (request.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('/index.html')) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)));
          }
          return response;
        })
        .catch(() => caches.match(request)),
    );
    return;
  }

  // Content-hashed immutable chunks and static icons: CacheFirst to bypass GitHub Pages 600s max-age.
  if (IMMUTABLE_RE.test(url.pathname) || STATIC_ASSET_RE.test(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request).then((hit) => {
          if (hit) return hit;
          return fetch(request).then((response) => {
            if (response.ok) cache.put(request, response.clone());
            return response;
          });
        }),
      ),
    );
  }
});
