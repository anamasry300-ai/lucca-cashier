/* لوكا كاشير — Service Worker
   - الشل نفسه بيتخزن محلياً، فالتطبيق بيفتح بدون إنترنت.
   - التنقل (navigation): شبكة الأول (عشان التحديثات توصل) وبعدين الكاش.
   - الملفات الثابتة: كاش الأول.
   - مفيش أي كتابة بيانات هنا — البيانات في IndexedDB ومش بتتأثر بتحديث الملفات.
*/
const VERSION = 'lucca-cashier-v2.23.6';
const SHELL = [
  './',
  'index.html',
  'app.css?v=2.23.6',
  'fonts/ibm-plex-sans-arabic-arabic-400-normal.woff2',
  'fonts/ibm-plex-sans-arabic-latin-400-normal.woff2',
  'fonts/ibm-plex-sans-arabic-arabic-600-normal.woff2',
  'fonts/ibm-plex-sans-arabic-latin-600-normal.woff2',
  'fonts/ibm-plex-sans-arabic-arabic-700-normal.woff2',
  'fonts/ibm-plex-sans-arabic-latin-700-normal.woff2',
  'app.js?v=2.23.6',
  'format.js?v=2.23.6',
  'receipt.js?v=2.23.6',
  'vendor/qrcode.js?v=2.23.6',
  'db.js?v=2.23.6',
  'auth.js?v=2.23.6',
  'services.js?v=2.23.6',
  'menu.js?v=2.23.6',
  'printer.js?v=2.23.6',
  'stock.js?v=2.23.6',
  'watch.js?v=2.23.6',
  'batman.js?v=2.23.6',
  'sync.js?v=2.23.6',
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

// تنبيهات باتمان وهو مغلق: بتوصل من الحارس اللي على السيرفر
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { title: 'باتمان', body: event.data ? event.data.text() : '' }; }
  const title = data.title || 'باتمان';
  const body = data.body || '';
  event.waitUntil(self.registration.showNotification(title, {
    body: body,
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    tag: data.rule || 'batman',
    data: { id: data.id || null, action: data.action || null, url: './' }
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if ('focus' in c) {
        c.postMessage({ type: 'batman-notification', id: (event.notification.data || {}).id || null });
        return c.focus();
      }
    }
    return clients.openWindow('./');
  })());
});
