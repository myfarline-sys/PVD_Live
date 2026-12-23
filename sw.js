const CACHE_NAME = 'pvd-live-stock-v1-3';
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

// Pasang Service Worker & cache fail teras tanpa gagal jika ikon belum dimuat naik
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.allSettled(
        CORE_ASSETS.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => null)
        )
      );
    }).then(() => self.skipWaiting())
  );
});

// Padam cache versi lama sebaik sahaja versi baharu aktif
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
    }).then(() => self.clients.claim())
  );
});

// Strategi Fetch:
// 1. Jangan cache permintaan POST atau API Google Apps Script (data stok mesti sentiasa live)
// 2. Network-First untuk HTML (supaya kemas kini GitHub Pages terus diterima bila online, fallback cache bila offline)
// 3. Stale-While-Revalidate untuk aset statik (ikon & manifest)
self.addEventListener('fetch', (event) => {
  const req = event.request;

  // Abaikan bukan GET (cth: POST pengeluaran / hold)
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Jangan sentuh panggilan API luaran / Google Apps Script
  if (
    url.origin !== self.location.origin ||
    url.hostname.includes('script.google.com') ||
    url.hostname.includes('googleusercontent.com')
  ) {
    return;
  }

  // Network-First untuk navigasi halaman & fail HTML
  const acceptHeader = req.headers.get('accept') || '';
  const isHtmlRequest = req.mode === 'navigate' || acceptHeader.includes('text/html') || url.pathname.endsWith('.html');

  if (isHtmlRequest) {
    event.respondWith(
      fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.ok) {
            const copy = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return networkRes;
        })
        .catch(() => {
          return caches.match(req).then((cached) => {
            return cached || caches.match('./index.html') || caches.match('./');
          });
        })
    );
    return;
  }

  // Cache-First + kemas kini latar belakang untuk aset statik (ikon, manifest)
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((networkRes) => {
          if (networkRes && networkRes.ok) {
            const copy = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return networkRes;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
