const CACHE_NAME = 'pvd-live-stock-v2-6-2';
const REQUIRED_ASSETS = [
  './',
  './index.html'
];
const OPTIONAL_ASSETS = [
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];
const HTML_NETWORK_TIMEOUT_MS = 5000;

async function cacheRequiredAssets(cache) {
  for (const assetUrl of REQUIRED_ASSETS) {
    const res = await fetch(new Request(assetUrl, { cache: 'reload' }));
    if (!res || !res.ok) {
      throw new Error('Gagal cache aset wajib: ' + assetUrl + ' (HTTP ' + (res ? res.status : 'ERR') + ')');
    }
    await cache.put(assetUrl, res.clone());
  }
}

async function cacheOptionalAssets(cache) {
  await Promise.allSettled(
    OPTIONAL_ASSETS.map(async (assetUrl) => {
      try {
        const res = await fetch(new Request(assetUrl, { cache: 'reload' }));
        if (res && res.ok) {
          await cache.put(assetUrl, res.clone());
        }
      } catch (e) {
        // Ikon atau manifest pilihan tidak menyekat pemasangan SW
      }
    })
  );
}

// Pasang Service Worker: aset HTML teras WAJIB berjaya supaya cache lama tidak dipadam jika offline/gagal
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(async (cache) => {
        await cacheRequiredAssets(cache);
        await cacheOptionalAssets(cache);
      })
  );
});

// Sokong mesej SKIP_WAITING daripada halaman klien apabila pengguna menekan "Muat Semula"
self.addEventListener('message', (event) => {
  if (event && event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Padam cache versi lama sebaik sahaja versi baharu aktif
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

async function fetchWithTimeout(req, timeoutMs) {
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(req, { signal: controller.signal });
  } finally {
    clearTimeout(timerId);
  }
}

async function syncHtmlCache(cache, req, url, res) {
  await cache.put(req, res.clone());
  if (url.pathname.endsWith('/') || url.pathname.endsWith('/index.html')) {
    await Promise.allSettled([
      cache.put('./', res.clone()),
      cache.put('./index.html', res.clone())
    ]);
  }
}

async function matchHtmlFallback(req) {
  const cache = await caches.open(CACHE_NAME);
  const exact = await cache.match(req, { ignoreSearch: true });
  if (exact) return exact;
  const idx = await cache.match('./index.html');
  if (idx) return idx;
  const root = await cache.match('./');
  if (root) return root;
  return new Response(
    '<!DOCTYPE html><html lang="ms"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline — PVD Live Stock</title></head><body style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;padding:24px;text-align:center;background:#f1f5f9;color:#0f172a;"><h2>Tiada Sambungan Internet</h2><p>Halaman aplikasi belum tersedia dalam cache peranti. Sila semak rangkaian dan cuba semula.</p><button onclick="location.reload()" style="padding:10px 18px;border:none;border-radius:10px;background:#059669;color:#fff;font-weight:700;">Muat Semula</button></body></html>',
    {
      status: 503,
      statusText: 'Offline',
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    }
  );
}

// Strategi Fetch:
// 1. Jangan cache permintaan POST atau API Google Apps Script (data stok mesti sentiasa live)
// 2. Network-First bertimeout (5s) untuk HTML dengan penyegerakan cache './' & './index.html'
// 3. Stale-While-Revalidate untuk aset statik dengan event.waitUntil segerak (selamat di iOS Safari & Firefox)
self.addEventListener('fetch', (event) => {
  const req = event.request;

  // Abaikan bukan GET (cth: POST pengeluaran / hold)
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Jangan sentuh panggilan API luaran, Google Apps Script, atau fail sw.js sendiri
  if (
    url.origin !== self.location.origin ||
    url.hostname.includes('script.google.com') ||
    url.hostname.includes('googleusercontent.com') ||
    url.pathname.endsWith('/sw.js')
  ) {
    return;
  }

  const acceptHeader = req.headers.get('accept') || '';
  const isHtmlRequest =
    req.mode === 'navigate' ||
    acceptHeader.includes('text/html') ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('/');

  if (isHtmlRequest) {
    event.respondWith((async () => {
      try {
        const networkRes = await fetchWithTimeout(req, HTML_NETWORK_TIMEOUT_MS);
        if (networkRes && networkRes.ok) {
          try {
            const cache = await caches.open(CACHE_NAME);
            await syncHtmlCache(cache, req, url, networkRes.clone());
          } catch (cacheErr) {
            // Ralat kemas kini cache tidak membatalkan respons HTML rangkaian yang sah
          }
          return networkRes;
        }
        return await matchHtmlFallback(req);
      } catch (e) {
        return await matchHtmlFallback(req);
      }
    })());
    return;
  }

  // Stale-While-Revalidate untuk aset statik (ikon, manifest)
  // Daftar event.waitUntil secara SEGERAK sebelum sebarang await
  const cachePromise = caches.open(CACHE_NAME);
  const networkPromise = fetch(req)
    .then(async (networkRes) => {
      if (networkRes && networkRes.ok) {
        try {
          const cache = await cachePromise;
          await cache.put(req, networkRes.clone());
        } catch (cacheErr) {
          // Abaikan ralat tulis cache aset statik
        }
      }
      return networkRes;
    })
    .catch(() => null);

  event.waitUntil(networkPromise);

  event.respondWith((async () => {
    const cache = await cachePromise;
    const cached = await cache.match(req);
    if (cached) return cached;

    const fresh = await networkPromise;
    if (fresh) return fresh;
    return new Response('', { status: 504, statusText: 'Offline' });
  })());
});
