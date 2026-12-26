/* API always from the network; the shell is network-first with the cache as offline fallback */
const CACHE = 'casa-v16';
const SHELL = ['/', '/index.html', '/app.js', '/lib.js', '/styles.css', '/servicios.html', '/vendor/chart.umd.min.js', '/vendor/fonts/inter-latin-wght.woff2',
  '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  /* Cloudflare rewrites no-cache into a 4 h browser cache: skip the HTTP cache so a deploy shows up on the next open */
  e.respondWith(
    fetch(e.request.mode === 'navigate' ? e.request : new Request(e.request, { cache: 'no-cache' }))
      .then(r => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return r; })
      .catch(() => caches.match(e.request).then(r => r ?? caches.match('/index.html'))),
  );
});

self.addEventListener('push', e => {
  const m = e.data?.json() ?? { title: 'Casa', body: '' };
  e.waitUntil(self.registration.showNotification(m.title, { body: m.body, tag: m.tag, renotify: true, icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png', data: { url: m.url ?? '/' } }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = e.notification.data?.url ?? '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => new URL(c.url).origin === location.origin);
    return open ? open.navigate(url).then(c => c?.focus()) : self.clients.openWindow(url);
  }));
});
