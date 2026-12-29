const CACHE = 'corridorx-v6';
const SHELL = ['./', 'index.html', 'app.js', 'manifest.json', 'icon-192.png', 'icon-512.png', 'brand-icon.png', 'brand-wordmark.png',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'vendor/lucide.min.js', 'vendor/tailwindcss.js'];
const MAP_TILE_HOST = 'server.arcgisonline.com';

self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(async c => {
  await c.addAll(SHELL);
}).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys()
    .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim())
));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;

  const url = new URL(e.request.url);
  if (url.hostname === MAP_TILE_HOST) {
    e.respondWith(fetch(e.request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then(cache => cache.put(e.request, copy));
      }
      return response;
    }).catch(() => caches.match(e.request)));
    return;
  }

  const isShell = SHELL.some(path => {
    if (path === './') return url.pathname.endsWith('/') || url.pathname.endsWith('/index.html');
    return url.pathname.endsWith(path);
  });

  if (isShell) {
    e.respondWith(caches.match(e.request).then(cached => {
      const networkUpdate = fetch(e.request).then(response => {
        if (response.ok) caches.open(CACHE).then(cache => cache.put(e.request, response.clone()));
        return response;
      }).catch(() => cached || caches.match(e.request));
      if (cached) {
        networkUpdate.catch(() => {});
        return cached;
      }
      return networkUpdate;
    }));
    return;
  }

  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
