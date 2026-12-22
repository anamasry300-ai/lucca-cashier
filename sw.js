/* لوكا كاشير — Service Worker
   - الشل نفسه بيتخزن محلياً، فالتطبيق بيفتح بدون إنترنت.
   - التنقل (navigation): شبكة الأول (عشان التحديثات توصل) وبعدين الكاش.
   - الملفات الثابتة: كاش الأول.
   - مفيش أي كتابة بيانات هنا — البيانات في IndexedDB ومش بتتأثر بتحديث الملفات.
*/
const VERSION = 'lucca-cashier-v2.13.0';
const SHELL = [
  './',
  'index.html',
  'app.css?v=2.13.0',
  'fonts/ibm-plex-sans-arabic-arabic-400-normal.woff2',
  'fonts/ibm-plex-sans-arabic-latin-400-normal.woff2',
  'fonts/ibm-plex-sans-arabic-arabic-600-normal.woff2',
  'fonts/ibm-plex-sans-arabic-latin-600-normal.woff2',
  'fonts/ibm-plex-sans-arabic-arabic-700-normal.woff2',
  'fonts/ibm-plex-sans-arabic-latin-700-normal.woff2',
  'app.js?v=2.13.0',
  'format.js?v=2.13.0',
  'receipt.js?v=2.13.0',
  'vendor/qrcode.js?v=2.13.0',
  'db.js?v=2.13.0',
  'auth.js?v=2.13.0',
  'services.js?v=2.13.0',
  'menu.js?v=2.13.0',
  'printer.js?v=2.13.0',
  'stock.js?v=2.13.0',
  'batman.js?v=2.13.0',
  'sync.js?v=2.13.0',
  'manifest.webmanifest',
  'icon-192.png',
  'icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put('index.html', copy)).catch(() => {});
        return res;
      }).catch(() => caches.match('index.html').then((r) => r || caches.match('./')))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => cached || fetch(req).then((res) => {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
      return res;
    }).catch(() => cached))
  );
});
