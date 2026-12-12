/**
 * Dictation Buddy · Offline-First Service Worker (v1.1.0)
 * Precaches the full app shell and local vendor libraries, caches static external
 * fonts & Tesseract assets, and leaves Firebase Auth/Firestore APIs untouched.
 */

const CACHE_VERSION = 'dictation-buddy-v1.1.0';
const RUNTIME_CACHE = 'dictation-buddy-runtime-v1';

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css',
  './js/app.js',
  './js/i18n.js',
  './js/firebase-config.js',
  './js/cloud-sync.js',
  './js/store.js',
  './js/tts.js',
  './js/diff.js',
  './js/qr-share.js',
  './js/ocr.js',
  './vendor/qrcode.js',
  './vendor/qrcode_UTF8.js',
  './vendor/jsQR.js',
  './vendor/tesseract.min.js',
  './vendor/tesseract-worker.min.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) => cache.addAll(PRECACHE_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_VERSION && key !== RUNTIME_CACHE)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

function isCacheableExternal(url) {
  return (
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com' ||
    url.hostname === 'cdn.jsdelivr.net' ||
    url.hostname === 'tessdata.projectnaptha.com'
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never intercept Firebase Auth / Firestore live traffic
  if (
    url.hostname.endsWith('googleapis.com') &&
    url.hostname !== 'fonts.googleapis.com'
  ) {
    return;
  }

  // Navigation requests: network-first with offline index.html fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put('./index.html', copy));
          }
          return resp;
        })
        .catch(() => caches.match('./index.html') || caches.match('./'))
    );
    return;
  }

  // Same-origin app shell & local vendor scripts: cache-first with background refresh
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const networkPromise = fetch(request)
          .then((resp) => {
            if (resp && resp.ok) {
              const copy = resp.clone();
              caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
            }
            return resp;
          })
          .catch(() => cached);

        return cached || networkPromise;
      })
    );
    return;
  }

  // External fonts & Tesseract core/traineddata: cache-first once downloaded
  if (isCacheableExternal(url)) {
    event.respondWith(
      caches.open(RUNTIME_CACHE).then((cache) =>
        cache.match(request).then((cached) => {
          if (cached) return cached;
          return fetch(request)
            .then((resp) => {
              if (resp && (resp.ok || resp.type === 'opaque')) {
                cache.put(request, resp.clone());
              }
              return resp;
            })
            .catch(() => cached);
        })
      )
    );
  }
});
