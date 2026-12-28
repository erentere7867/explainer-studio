// Opens the app without waiting for the network, and shows study reminders (Web Push).
//
// It keeps the app's page (the shell: no personal data in it) with every file that page names, and answers '/' from there;
// behind it the server's page is fetched for the next time. A page and its files are kept together, because after a deploy
// an old file's address answers with the new file. Nothing else is kept: answers of the API, lessons and pictures pass by.
const KEPT = 'shell', MAX_AGE = 3 * 864e5; // three days: a page not checked for longer is too old for today's server
const filesOf = (html) => new Set(html.match(/\/[\w./@-]+\?v=[0-9a-f]{10}/g));

/** Keeps the page the server just sent, once all its files are here. */
async function keep(page) {
  if (!page.ok) return;
  if (!page.headers.has('x-shell')) return void await caches.delete(KEPT); // the sign-in page: nobody is signed in
  const cache = await caches.open(KEPT), had = await cache.match('/'), files = filesOf(await page.clone().text());
  const here = new Set((await cache.keys()).map((r) => r.url.slice(self.location.origin.length)));
  const news = await Promise.all([...files].filter((f) => !here.has(f)).map(async (f) => [f, await fetch(f)]));
  // Not that very version (a deploy came in between): the next visit tries again.
  if (news.some(([, r]) => !r.ok || !/immutable/.test(r.headers.get('cache-control')))) return;
  try {
    for (const [f, r] of news) await cache.put(f, r);
    await cache.put('/', page);
  } catch { return void await caches.delete(KEPT); } // no room: open from the network, as without a worker
  const before = had ? filesOf(await had.text()) : files; // a page open right now may still ask for these
  for (const f of here) if (f !== '/' && !files.has(f) && !before.has(f)) await cache.delete(f);
}

async function openApp(event) {
  const had = await caches.match('/', { cacheName: KEPT }).catch(() => null), fresh = had && Date.now() - Date.parse(had.headers.get('date')) < MAX_AGE;
  const page = fetch(event.request);
  if (fresh) { event.waitUntil(page.then((r) => keep(r.clone())).catch(() => {})); return had; }
  try {
    const r = await page;
    event.waitUntil(keep(r.clone()).catch(() => {}));
    return r;
  } catch (e) { if (had) return had; throw e; }
}

self.addEventListener('install', (event) => { self.skipWaiting(); event.waitUntil(fetch('/').then(keep).catch(() => {})); });
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  const { request } = event, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Only the bare address: '/?out', where signing out leads, always asks the server.
  if (request.mode === 'navigate') { if (url.pathname === '/' && !url.search) event.respondWith(openApp(event)); }
  else if (/^\/(js|css|engine|node_modules)\/.*\?v=/.test(url.pathname + url.search)) event.respondWith(caches.match(request.url, { cacheName: KEPT }).catch(() => null).then((r) => r || fetch(request)));
});

self.addEventListener('push', (event) => {
  const r = event.data ? event.data.json() : {};
  event.waitUntil(self.registration.showNotification(r.title || 'Grademaxx', {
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
