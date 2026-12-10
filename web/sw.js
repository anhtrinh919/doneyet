const SHELL_CACHE = 'toggle-shell-__VERSION__';

self.addEventListener('install', (event) => {
  self.skipWaiting();
  // The first page load happens before this worker controls it, so nothing it
  // fetched went through the cache. Store `/app` and every file it needs now, so
  // the very first offline open still has its styles, code, and font.
  event.waitUntil(precacheShell().catch(() => {
    // The first install can happen offline; a later page load fills the shell cache.
  }));
});

async function precacheShell() {
  const cache = await caches.open(SHELL_CACHE);
  const page = await fetch('/app');
  if (!page.ok) return;
  const html = await page.clone().text();
  await cache.put('/app', page);
  const assets = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/gu)].map((m) => m[1]);
  const css = [];
  await Promise.all(assets.map(async (path) => {
    const response = await fetch(path);
    if (!response.ok) return;
    if (path.endsWith('.css')) css.push({ path, text: await response.clone().text() });
    await cache.put(path, response);
  }));
  const fonts = css.flatMap(({ path, text }) =>
    [...text.matchAll(/url\(["']?([^"')]+)["']?\)/gu)]
      .filter((m) => !m[1].startsWith('data:'))
      .map((m) => new URL(m[1], new URL(path, self.location.origin)).pathname),
  );
  await Promise.all(fonts.map(async (path) => {
    const response = await fetch(path);
    if (response.ok) await cache.put(path, response);
  }));
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    Promise.all([
      caches.keys().then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith('toggle-shell-') && name !== SHELL_CACHE)
            .map((name) => caches.delete(name)),
        ),
      ),
      self.clients.claim(),
    ]),
  );
});

self.addEventListener('push', (event) => {
  let payload = { title: 'DoneYet', body: '', tag: '' };
  try {
    if (event.data) payload = event.data.json();
  } catch {
    // no-op: an undecodable push shows nothing rather than throwing
  }
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      tag: payload.tag,
      icon: '/icons/doneyet-192.png',
      badge: '/icons/doneyet-192.png',
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      return self.clients.openWindow('/app');
    }),
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    fetch('/api/push-key', { credentials: 'same-origin' })
      .then((res) => res.json())
      .then(({ vapidPublicKey }) =>
        self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
        }),
      )
      .then((subscription) => {
        const json = subscription.toJSON();
        return fetch('/api/devices/current/push-subscription', {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys }),
        });
      })
      .catch(() => {
        // On failure the device is left with alerts off; the next app open re-syncs it (contract's own stated behavior).
      }),
  );
});

function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(b64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  // `/` is the landing page for visitors: never stored, but an offline app user still gets the app.
  if (url.origin === self.location.origin && url.pathname === '/' && request.method === 'GET' && isPageRequest(request)) {
    event.respondWith(networkFirst(request, { store: false }));
    return;
  }
  if (!isShellRequest(request, url)) return;

  event.respondWith(networkFirst(request));
});

// The app's pages; src/server.ts routes the same three (/app, /join/:key, /start/:code).
function isAppPage(pathname) {
  return pathname === '/app' || pathname.startsWith('/join/') || pathname.startsWith('/start/');
}

async function appFallback(error) {
  const fallback = await (await caches.open(SHELL_CACHE)).match('/app');
  if (fallback) return fallback;
  throw error;
}

function isShellRequest(request, url) {
  if (request.method !== 'GET' || url.origin !== self.location.origin) return false;
  if (
    url.pathname.startsWith('/api/') || url.pathname === '/sw.js'
    || url.pathname.startsWith('/__test/') || url.pathname.startsWith('/landing/')
  ) return false;

  if (isPageRequest(request)) return isAppPage(url.pathname);
  if (url.pathname.startsWith('/icons/') || url.pathname.endsWith('.webmanifest')) return true;
  return /\.(?:css|eot|js|otf|ttf|woff2?)$/u.test(url.pathname);
}

async function networkFirst(request, { store = true } = {}) {
  try {
    const response = await fetch(request);
    const responseUrl = response.url || request.url;
    if (store && response.ok && new URL(responseUrl).origin === self.location.origin) {
      const cache = await caches.open(SHELL_CACHE);
      await cache.put(request, response.clone());
    }
    if (isPageRequest(request) && response.status >= 500 && response.status < 600) {
      const cache = await caches.open(SHELL_CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;

      const fallback = await cache.match('/app');
      if (fallback) return fallback;
    }
    return response;
  } catch (error) {
    const cache = await caches.open(SHELL_CACHE);
    const cached = await cache.match(request);
    if (cached) return cached;

    if (isPageRequest(request)) return appFallback(error);
    throw error;
  }
}

function isPageRequest(request) {
  return request.mode === 'navigate' || request.headers.get('accept')?.includes('text/html');
}
