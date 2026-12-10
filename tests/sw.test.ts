import { expect, test } from "bun:test";

const CACHE_NAME = "toggle-shell-test";
const ORIGIN = "https://toggle.test";
const WORKER_SOURCE = (await Bun.file("web/sw.js").text()).replace(
  /toggle-shell-(?:v1|__VERSION__)/u,
  CACHE_NAME,
);

type CacheStore = Map<string, Response>;

function requestUrl(input: RequestInfo | URL): string {
  if (input instanceof Request) return input.url;
  return new URL(input, ORIGIN).href;
}

function createCaches(initial: Record<string, Record<string, string>> = {}) {
  const stores = new Map<string, CacheStore>();
  for (const [name, entries] of Object.entries(initial)) {
    const store: CacheStore = new Map();
    for (const [url, body] of Object.entries(entries)) {
      store.set(new URL(url, ORIGIN).href, new Response(body));
    }
    stores.set(name, store);
  }

  return {
    stores,
    async open(name: string) {
      let store = stores.get(name);
      if (!store) {
        store = new Map();
        stores.set(name, store);
      }
      return {
        async put(input: RequestInfo | URL, response: Response) {
          store!.set(requestUrl(input), response.clone());
        },
        async match(input: RequestInfo | URL) {
          return store!.get(requestUrl(input))?.clone();
        },
      };
    },
    async keys() {
      return [...stores.keys()];
    },
    async delete(name: string) {
      return stores.delete(name);
    },
    async match(input: RequestInfo | URL) {
      const url = requestUrl(input);
      for (const store of stores.values()) {
        const response = store.get(url);
        if (response) return response.clone();
      }
      return undefined;
    },
  };
}

function createWorker(options: {
  caches?: Record<string, Record<string, string>>;
  clients?: Array<{ url: string; focus: () => Promise<unknown> }>;
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  onSubscribe?: (subscribeOptions: PushSubscriptionOptionsInit) => void;
  subscription?: { toJSON: () => { endpoint: string; keys: Record<string, string> } };
} = {}) {
  const handlers = new Map<string, (event: any) => void>();
  const cacheStorage = createCaches(options.caches);
  const notifications: Array<{ title: string; options: NotificationOptions }> = [];
  const openedWindows: string[] = [];
  let claims = 0;
  const self = {
    location: { origin: ORIGIN },
    addEventListener(type: string, handler: (event: any) => void) {
      handlers.set(type, handler);
    },
    skipWaiting() {},
    clients: {
      claim() {
        claims += 1;
        return Promise.resolve();
      },
      matchAll() {
        return Promise.resolve(options.clients ?? []);
      },
      openWindow(path: string) {
        openedWindows.push(path);
        return Promise.resolve();
      },
    },
    registration: {
      showNotification(title: string, notificationOptions: NotificationOptions) {
        notifications.push({ title, options: notificationOptions });
        return Promise.resolve();
      },
      pushManager: {
        subscribe(subscribeOptions: PushSubscriptionOptionsInit) {
          options.onSubscribe?.(subscribeOptions);
          return Promise.resolve(options.subscription);
        },
      },
    },
  };
  const networkFetch = options.fetch ?? (() => Promise.reject(new Error("offline")));
  new Function("self", "caches", "fetch", WORKER_SOURCE)(self, cacheStorage, networkFetch);

  return { cacheStorage, claims: () => claims, handlers, notifications, openedWindows };
}

async function dispatchFetch(worker: ReturnType<typeof createWorker>, request: Request) {
  const handler = worker.handlers.get("fetch");
  expect(handler).toBeDefined();
  if (!handler) return undefined;
  let response: Promise<Response> | undefined;
  handler({ request, respondWith(value: Promise<Response>) { response = Promise.resolve(value); } });
  return response;
}

function appRequest(path: string, init?: RequestInit): Request {
  return new Request(new URL(path, ORIGIN), init);
}

test("GET /api/today is left for the network", async () => {
  const worker = createWorker();
  expect(await dispatchFetch(worker, appRequest("/api/today", { headers: { Accept: "text/html" } }))).toBeUndefined();
});

test("the service worker and non-GET requests are left for the network", async () => {
  const worker = createWorker();
  expect(await dispatchFetch(worker, appRequest("/sw.js"))).toBeUndefined();
  expect(await dispatchFetch(worker, appRequest("/__test/fixture.js"))).toBeUndefined();
  expect(await dispatchFetch(worker, appRequest("/", { method: "POST" }))).toBeUndefined();
});

test("install pre-caches the app shell", async () => {
  const worker = createWorker({ fetch: () => Promise.resolve(new Response("install root")) });
  const handler = worker.handlers.get("install");
  expect(handler).toBeDefined();
  let completion: Promise<unknown> | undefined;
  handler?.({ waitUntil(value: Promise<unknown>) { completion = Promise.resolve(value); } });
  await completion;
  const cached = await (await worker.cacheStorage.open(CACHE_NAME)).match("/app");
  expect(await cached?.text()).toBe("install root");
});

test("install also stores the page's scripts, styles, and fonts for a first offline open", async () => {
  const files: Record<string, string> = {
    "/app": '<link rel="manifest" href="/manifest.webmanifest"><link rel="stylesheet" href="/chunk-a1.css"><script src="/chunk-b2.js"></script>',
    "/manifest.webmanifest": "{}",
    "/chunk-a1.css": "@font-face{src:url(./be-vietnam-pro-400.woff2) format('woff2')}",
    "/chunk-b2.js": "app code",
    "/be-vietnam-pro-400.woff2": "font bytes",
  };
  const worker = createWorker({
    fetch: (input) => {
      const path = new URL(requestUrl(input), ORIGIN).pathname;
      return Promise.resolve(path in files ? new Response(files[path]) : new Response("", { status: 404 }));
    },
  });
  let completion: Promise<unknown> | undefined;
  worker.handlers.get("install")?.({ waitUntil(value: Promise<unknown>) { completion = Promise.resolve(value); } });
  await completion;
  const cache = await worker.cacheStorage.open(CACHE_NAME);
  for (const [path, body] of Object.entries(files)) {
    expect(await (await cache.match(path))?.text()).toBe(body);
  }
});

test("a navigation uses the network and saves its response", async () => {
  const worker = createWorker({ fetch: () => Promise.resolve(new Response("online root")) });
  const response = await dispatchFetch(worker, appRequest("/app", { headers: { Accept: "text/html" } }));
  expect(await response?.text()).toBe("online root");
  const cached = await (await worker.cacheStorage.open(CACHE_NAME)).match(appRequest("/app"));
  expect(await cached?.text()).toBe("online root");
});

test("a cached navigation is served while offline", async () => {
  const worker = createWorker({ caches: { [CACHE_NAME]: { "/app": "cached root" } } });
  const response = await dispatchFetch(worker, appRequest("/app", { headers: { Accept: "text/html" } }));
  expect(await response?.text()).toBe("cached root");
});

test("an uncached navigation falls back to the cached root while offline", async () => {
  const worker = createWorker({ caches: { [CACHE_NAME]: { "/app": "cached root" } } });
  const response = await dispatchFetch(worker, appRequest("/join/abc", { headers: { Accept: "text/html" } }));
  expect(await response?.text()).toBe("cached root");
});

test("a 5xx navigation uses its stored page or root shell, while a 5xx asset passes through", async () => {
  const page = appRequest("/join/abc", { headers: { Accept: "text/html" } });
  const worker = createWorker({
    caches: { [CACHE_NAME]: { "/join/abc": "cached join page" } },
    fetch: () => Promise.resolve(new Response("tunnel unavailable", { status: 530 })),
  });
  const pageResponse = await dispatchFetch(worker, page);
  expect(await pageResponse?.text()).toBe("cached join page");

  const rootFallbackWorker = createWorker({
    caches: { [CACHE_NAME]: { "/app": "cached root" } },
    fetch: () => Promise.resolve(new Response("tunnel unavailable", { status: 503 })),
  });
  const rootFallback = await dispatchFetch(
    rootFallbackWorker,
    appRequest("/join/other", { headers: { Accept: "text/html" } }),
  );
  expect(await rootFallback?.text()).toBe("cached root");

  const uncachedPageWorker = createWorker({
    fetch: () => Promise.resolve(new Response("tunnel unavailable", { status: 502 })),
  });
  const uncachedPageResponse = await dispatchFetch(
    uncachedPageWorker,
    appRequest("/join/new", { headers: { Accept: "text/html" } }),
  );
  expect(uncachedPageResponse?.status).toBe(502);
  expect(await uncachedPageResponse?.text()).toBe("tunnel unavailable");

  const assetResponse = await dispatchFetch(worker, appRequest("/chunk-abc.js"));
  expect(assetResponse?.status).toBe(530);
  expect(await assetResponse?.text()).toBe("tunnel unavailable");
});

test("the landing page is never stored as the app, but an offline open of / falls back to the app", async () => {
  const online = createWorker({ fetch: () => Promise.resolve(new Response("landing")) });
  expect(await (await dispatchFetch(online, appRequest("/", { headers: { Accept: "text/html" } })))?.text()).toBe("landing");
  expect(await (await online.cacheStorage.open(CACHE_NAME)).match("/")).toBeUndefined();

  const offline = createWorker({ caches: { [CACHE_NAME]: { "/app": "cached app" } } });
  const response = await dispatchFetch(offline, appRequest("/", { headers: { Accept: "text/html" } }));
  expect(await response?.text()).toBe("cached app");
});

test("an old home-screen icon opening / gets the saved app when the server errors", async () => {
  const worker = createWorker({
    caches: { [CACHE_NAME]: { "/app": "cached app" } },
    fetch: () => Promise.resolve(new Response("tunnel unavailable", { status: 530 })),
  });
  const response = await dispatchFetch(worker, appRequest("/", { headers: { Accept: "text/html" } }));
  expect(await response?.text()).toBe("cached app");
});

test("landing files and unknown pages are left for the network", async () => {
  const worker = createWorker();
  expect(await dispatchFetch(worker, appRequest("/landing/landing.css"))).toBeUndefined();
  expect(await dispatchFetch(worker, appRequest("/landing/today.png"))).toBeUndefined();
  expect(await dispatchFetch(worker, appRequest("/no-such-page", { headers: { Accept: "text/html" } }))).toBeUndefined();
});

test("a hashed asset is served from cache when offline", async () => {
  let online = true;
  const worker = createWorker({
    fetch: () => online ? Promise.resolve(new Response("chunk body")) : Promise.reject(new Error("offline")),
  });
  const request = appRequest("/chunk-abc.js");
  expect(await (await dispatchFetch(worker, request))?.text()).toBe("chunk body");
  online = false;
  expect(await (await dispatchFetch(worker, request))?.text()).toBe("chunk body");
});

test("activate removes only old Toggle shell caches and still claims clients", async () => {
  const worker = createWorker({
    caches: {
      "toggle-shell-v0": { "/": "old" },
      "other-app": { "/": "other" },
      [CACHE_NAME]: { "/": "current" },
    },
  });
  const handler = worker.handlers.get("activate");
  expect(handler).toBeDefined();
  let completion: Promise<unknown> | undefined;
  handler?.({ waitUntil(value: Promise<unknown>) { completion = Promise.resolve(value); } });
  await completion;
  expect(await worker.cacheStorage.keys()).toEqual(["other-app", CACHE_NAME]);
  expect(worker.claims()).toBe(1);
});

test("push notifications keep the payload title, body, and tag", async () => {
  const worker = createWorker();
  const handler = worker.handlers.get("push");
  expect(handler).toBeDefined();
  let completion: Promise<unknown> | undefined;
  handler?.({
    data: { json: () => ({ title: "Milo ate", body: "Evening feeding is done", tag: "2026-09-27-evening" }) },
    waitUntil(value: Promise<unknown>) { completion = Promise.resolve(value); },
  });
  await completion;
  expect(worker.notifications).toEqual([{
    title: "Milo ate",
    options: {
      body: "Evening feeding is done",
      tag: "2026-09-27-evening",
      icon: "/icons/doneyet-192.png",
      badge: "/icons/doneyet-192.png",
    },
  }]);
});

test("notification clicks close the alert and focus a same-origin window, or open the app", async () => {
  let closed = 0;
  let focused = 0;
  const sameOriginClient = { url: `${ORIGIN}/join/abc`, focus: async () => { focused += 1; } };
  const worker = createWorker({ clients: [sameOriginClient] });
  let completion: Promise<unknown> | undefined;
  worker.handlers.get("notificationclick")?.({
    notification: { close() { closed += 1; } },
    waitUntil(value: Promise<unknown>) { completion = Promise.resolve(value); },
  });
  await completion;
  expect(closed).toBe(1);
  expect(focused).toBe(1);
  expect(worker.openedWindows).toEqual([]);

  const noClientWorker = createWorker();
  let noClientCompletion: Promise<unknown> | undefined;
  noClientWorker.handlers.get("notificationclick")?.({
    notification: { close() { closed += 1; } },
    waitUntil(value: Promise<unknown>) { noClientCompletion = Promise.resolve(value); },
  });
  await noClientCompletion;
  expect(closed).toBe(2);
  expect(noClientWorker.openedWindows).toEqual(["/app"]);
});

test("a changed push subscription is renewed with the public key and synced", async () => {
  const requests: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
  let subscribeOptions: PushSubscriptionOptionsInit | undefined;
  const worker = createWorker({
    fetch: async (input, init) => {
      requests.push({ input, init });
      if (input === "/api/push-key") return Response.json({ vapidPublicKey: "AQIDBA" });
      return new Response();
    },
    subscription: {
      toJSON: () => ({
        endpoint: "https://push.test/subscription",
        keys: { p256dh: "public-key", auth: "auth-key" },
      }),
    },
    onSubscribe(options) { subscribeOptions = options; },
  });
  const handler = worker.handlers.get("pushsubscriptionchange");
  let completion: Promise<unknown> | undefined;
  handler?.({ waitUntil(value: Promise<unknown>) { completion = Promise.resolve(value); } });
  await completion;
  expect(subscribeOptions?.userVisibleOnly).toBe(true);
  expect(Array.from(subscribeOptions?.applicationServerKey as Uint8Array)).toEqual([1, 2, 3, 4]);
  expect(requests).toEqual([
    { input: "/api/push-key", init: { credentials: "same-origin" } },
    {
      input: "/api/devices/current/push-subscription",
      init: {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: '{"endpoint":"https://push.test/subscription","keys":{"p256dh":"public-key","auth":"auth-key"}}',
      },
    },
  ]);
});

test("a push with no payload still shows the DoneYet title", async () => {
  const worker = createWorker();
  let completion: Promise<unknown> | undefined;
  worker.handlers.get("push")?.({
    data: null,
    waitUntil(value: Promise<unknown>) { completion = Promise.resolve(value); },
  });
  await completion;
  expect(worker.notifications[0]?.title).toBe("DoneYet");
});
