const CACHE_NAME = 'tss-pwa-v22';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css?v=22',
  './manifest.webmanifest?v=22',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon-180.png',
  './js/i18n.js?v=22',
  './js/tbilisi_data.js?v=22',
  './js/lakes_data.js?v=22',
  './js/bathymetry.js?v=22',
  './js/weather.js?v=22',
  './js/ecology.js?v=22',
  './js/renderer.js?v=22',
  './js/location_ar.js?v=22',
  './js/app.js?v=22'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Network-first so code updates arrive immediately; fallback to cache offline
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
