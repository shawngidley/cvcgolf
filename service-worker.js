const CACHE_NAME = 'cvc-golf-v20';
const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/standings.html',
  '/lineup.html',
  '/history.html',
  '/usage.html',
  '/schedule.html',
  '/salaries.html',
  '/rules.html',
  '/admin.html',
  '/account.html',
  '/money.html',
  '/playoffs.html',
  '/live.html',
  '/breakdown.html',
  '/weekly-results.html',
  '/css/styles.css',
  '/js/supabase-client.js',
  '/js/auth.js',
  '/js/login.js',
  '/js/standings.js',
  '/js/lineup.js',
  '/js/history.js',
  '/js/usage.js',
  '/js/schedule.js',
  '/js/salaries.js',
  '/js/admin.js',
  '/js/account.js',
  '/js/money.js',
  '/js/playoffs.js',
  '/js/live.js',
  '/js/breakdown.js',
  '/js/weekly-results.js',
  '/js/weekly-bonus-config.js',
  '/CVC_Golf_Logo.png',
  '/amen-corner.avif',
  '/manifest.json'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS_TO_CACHE))
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    // An older cache means this phone ran an OLDER version of the app. A brand-new
    // visitor has none, and is never reloaded.
    const hadOldVersion = keys.some(k => k !== CACHE_NAME);
    await Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)));
    await self.clients.claim();

    // Phones with the old app are still showing the old cached page. Reload each open
    // window once so they land on the new login page straight away.
    // CANNOT LOOP: 'activate' runs once per new service-worker version, never on a
    // page load. After the reload this same worker is already active, so nothing
    // here runs again until the next CACHE_NAME bump.
    if (hadOldVersion) {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // DO NOT await client.navigate(). The reload it starts is controlled by THIS
      // worker, and the browser will not finish that navigation until this worker
      // has finished activating. Awaiting it here would wait for the reload, while
      // the reload waits for activation to finish: a deadlock that freezes the app
      // on update. Start the reload and carry on; errors (closed or non-navigable
      // window) are ignored.
      for (const client of windows) {
        client.navigate(client.url).catch(() => {});
      }
    }
  })());
});

self.addEventListener('fetch', event => {
  // Only GETs are cached. Anything else (login, lineup saves) goes straight to the network untouched.
  if (event.request.method !== 'GET') return;

  const url = event.request.url;

  // API / login / data calls: always the network, never a stored copy.
  if (url.includes('supabase.co') || url.includes('netlify') || url.includes('espn.com')) {
    event.respondWith(fetch(event.request));
    return;
  }

  // Site files (pages, scripts, styles): network FIRST so a phone that still has an
  // old copy of the app gets the new login page and scripts as soon as it is online,
  // and only falls back to the saved copy when offline. (The old cache-first rule
  // could keep serving a stale app after a security update.)
  event.respondWith(
    fetch(event.request)
      .then(response => {
        if (response && response.ok && new URL(url).origin === self.location.origin) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});
