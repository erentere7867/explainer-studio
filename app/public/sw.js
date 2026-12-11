// Study reminders as notifications (Web Push). This worker does nothing else: it caches nothing and never touches a
// request, so the app loads exactly as it does without it.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  const r = event.data ? event.data.json() : {};
  event.waitUntil(self.registration.showNotification(r.title || 'Explainer Studio', {
    body: r.body || '', tag: r.tag, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url: r.url || '/' },
  }));
});

// A tap opens the app where the reminder points, in the window already open if there is one.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
    const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
    return win ? win.focus().then(() => win.navigate(url)).catch(() => self.clients.openWindow(url)) : self.clients.openWindow(url);
  }));
});
