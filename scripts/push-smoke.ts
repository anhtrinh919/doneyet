// Proves a real Web Push send works from Bun (see task: bun#6455).
// Run: bun scripts/push-smoke.ts
import webpush from "web-push";
import { chromium, firefox } from "playwright";

const RANDOM = Math.random().toString(36).slice(2, 10);
const MESSAGE = `toggle-smoke-${RANDOM}`;

const { publicKey, privateKey } = webpush.generateVAPIDKeys();

// --- resolvers filled in by the HTTP endpoints below ---
let resolveSubscription: (sub: any) => void;
const subscriptionPromise = new Promise<any>((r) => (resolveSubscription = r));
let resolveReceived: (text: string) => void;
const receivedPromise = new Promise<string>((r) => (resolveReceived = r));

const SW_JS = `
self.addEventListener('push', (event) => {
  const text = event.data ? event.data.text() : '';
  event.waitUntil(fetch('/received', { method: 'POST', body: text }));
});
`;

const INDEX_HTML = (publicKeyForPage: string) => `
<!doctype html>
<html><body>
<script>
function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}
(async () => {
  let stage = 'permission';
  try {
    const perm = await Notification.requestPermission();
    stage = 'register';
    const reg = await navigator.serviceWorker.register('/sw.js');
    stage = 'ready';
    await navigator.serviceWorker.ready;
    stage = 'subscribe';
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array('${publicKeyForPage}'),
    });
    stage = 'post';
    await fetch('/subscribe', { method: 'POST', body: JSON.stringify(sub) });
    document.title = 'subscribed';
  } catch (e) {
    document.title = 'error:' + e.message;
    await fetch('/error', { method: 'POST', body: 'stage=' + stage + ' ' + String(e && e.stack || e) });
  }
})();
</script>
</body></html>
`;

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/") {
      return new Response(INDEX_HTML(publicKey), { headers: { "Content-Type": "text/html" } });
    }
    if (url.pathname === "/sw.js") {
      return new Response(SW_JS, { headers: { "Content-Type": "application/javascript" } });
    }
    if (url.pathname === "/subscribe" && req.method === "POST") {
      const sub = await req.json();
      resolveSubscription(sub);
      return new Response("ok");
    }
    if (url.pathname === "/received" && req.method === "POST") {
      const text = await req.text();
      resolveReceived(text);
      return new Response("ok");
    }
    if (url.pathname === "/error" && req.method === "POST") {
      console.error("[page error]", await req.text());
      return new Response("ok");
    }
    return new Response("not found", { status: 404 });
  },
});

const port = server.port;
const pageUrl = `http://localhost:${port}/`;
console.log(`serving ${pageUrl}`);

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`timeout waiting for ${label}`)), ms)),
  ]);
}

// Regular (non-incognito) profile is required: Chrome's Push API is
// deliberately unsupported in incognito contexts, which is what
// browserType.launch() + newContext() produces. A persistent context with
// headless:false (WSLg gives us a real DISPLAY) is what actually subscribes.
const profileDirs: string[] = [];

async function subscribeWith(browserType: typeof chromium | typeof firefox, name: string) {
  const userDataDir = `${process.env.TMPDIR ?? "/tmp"}/toggle-push-smoke-${name}-${RANDOM}`;
  profileDirs.push(userDataDir);
  const context = await browserType.launchPersistentContext(userDataDir, {
    headless: false,
    permissions: ["notifications"],
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    page.on("console", (msg) => console.log(`[${name} console] ${msg.text()}`));
    page.on("pageerror", (err) => console.log(`[${name} pageerror] ${err}`));
    await page.goto(pageUrl);
    const sub = await withTimeout(subscriptionPromise, 20_000, `subscription (${name})`);
    return { context, sub };
  } catch (e) {
    await context.close();
    throw e;
  }
}

let browserUsed = "";
let browser: any;
let subscription: any;

try {
  const result = await subscribeWith(firefox, "firefox");
  browser = result.context;
  subscription = result.sub;
  browserUsed = "firefox";
} catch (e) {
  console.log(`firefox subscribe failed: ${(e as Error).message}`);
  try {
    const result = await subscribeWith(chromium, "chromium");
    browser = result.context;
    subscription = result.sub;
    browserUsed = "chromium";
  } catch (e2) {
    console.log(`chromium subscribe failed: ${(e2 as Error).message}`);
    console.log("FAIL: could not subscribe in either browser. Bun send path not exercised.");
    server.stop(true);
    process.exit(1);
  }
}

const pushServiceHost = new URL(subscription.endpoint).host;
console.log(`browser: ${browserUsed}`);
console.log(`push service: ${pushServiceHost}`);

let statusCode: number | undefined;
try {
  const result = await webpush.sendNotification(subscription, MESSAGE, {
    vapidDetails: {
      subject: "https://doneyet.me",
      publicKey,
      privateKey,
    },
    TTL: 60,
    topic: "smoke",
    urgency: "high",
  });
  statusCode = result.statusCode;
  console.log(`send status: ${statusCode}`);
} catch (e: any) {
  console.log(`send threw under Bun: ${e?.statusCode ?? ""} ${e?.body ?? e?.message ?? e}`);
  console.log("FAIL: web-push send failed under Bun. This matches bun#6455 — swap to @pushforge/builder.");
  await browser.close();
  server.stop(true);
  for (const dir of profileDirs) await Bun.$`rm -rf ${dir}`.quiet();
  process.exit(1);
}

let received: string | undefined;
try {
  received = await withTimeout(receivedPromise, 30_000, "service worker push event");
} catch (e) {
  console.log(`did not receive push in time: ${(e as Error).message}`);
}

await browser.close();
server.stop(true);
for (const dir of profileDirs) await Bun.$`rm -rf ${dir}`.quiet();

const ok = statusCode !== undefined && statusCode >= 200 && statusCode < 300 && received === MESSAGE;
if (ok) {
  console.log(`PASS: received "${received}" via ${browserUsed} / ${pushServiceHost}, status ${statusCode}`);
  process.exit(0);
} else {
  console.log(`FAIL: status=${statusCode} received=${JSON.stringify(received)} expected=${JSON.stringify(MESSAGE)}`);
  process.exit(1);
}
