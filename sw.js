// Service Worker: hält die App-Dateien offline verfügbar.
// Strategie "stale-while-revalidate": sofort aus dem Cache, im Hintergrund aktualisieren.
// Neue App-Version wird also beim übernächsten Öffnen aktiv. VERSION erhöhen, wenn sich
// die Liste unten ändert. Anfragen an api.github.com werden nicht angefasst.

const VERSION = 'v2';
const CACHE = `haushaltsbuch-${VERSION}`;
const SHELL = [
  './', './index.html', './styles.css', './manifest.webmanifest',
  './js/app.js', './js/ledger.js', './js/codec.js', './js/github.js', './js/store.js', './js/sync.js',
  './js/validate.js', './js/groups.js', './js/rates.js',
  './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = req.mode === 'navigate' ? './index.html' : req;
    const cached = await cache.match(key, { ignoreSearch: true });
    const update = fetch(req).then((res) => {
      if (res.ok) cache.put(key, res.clone());
      return res;
    }).catch(() => null);
    if (cached) {
      event.waitUntil(update);
      return cached;
    }
    return (await update) || new Response('Offline', { status: 503 });
  })());
});
