// Shows the daily reminder, and a friendly page when there's no connection. It keeps no copy of the
// quiz itself, so nobody is ever stuck on an old version.
const OFFLINE = 'offline-1';
self.addEventListener('install', e => { e.waitUntil(caches.open(OFFLINE).then(c => c.add('/offline')).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== OFFLINE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  if (e.request.mode === 'navigate' && !new URL(e.request.url).pathname.startsWith('/auth/')) e.respondWith(fetch(e.request).catch(() => caches.match('/offline')));
});
self.addEventListener('push', e => {
  let m = {}; try { m = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(m.title || "Today's flags are waiting", { body: m.body || '', icon: '/icons/icon-192.png', badge: '/icons/badge-96.png', tag: 'daily', data: { url: m.url || '/#daily' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async ws => {
    const w = ws.find(x => new URL(x.url).origin === self.location.origin && !x.url.includes('#play'));   // never pull someone out of a quiz
    if (w) { await w.focus(); return w.navigate ? w.navigate(url).catch(() => {}) : undefined; }
    return self.clients.openWindow(url);
  }));
});
