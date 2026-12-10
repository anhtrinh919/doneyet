import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "../src/server";
import { buildPage, builtAssetResponse, fontResponse, iconResponse, landingResponse } from "../src/pages";
import { runSetup } from "../src/setup";

const directories: string[] = [];
const servers: ReturnType<typeof startServer>[] = [];

function fixture(openSignup = false, analyticsToken?: string) {
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-pages-"));
  directories.push(dataDir);
  const familyKey = new URL(runSetup(dataDir).link).pathname.split("/").at(-1)!;
  const server = startServer({ dataDir, port: 0, test: true, openSignup, analyticsToken });
  servers.push(server);
  const request = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);
  return { dataDir, familyKey, request };
}

function webFixture(files: Record<string, string>): string {
  const webRoot = mkdtempSync(join(tmpdir(), "toggle-web-"));
  directories.push(webRoot);
  for (const [path, contents] of Object.entries(files)) {
    const fullPath = join(webRoot, path);
    mkdirSync(join(fullPath, ".."), { recursive: true });
    writeFileSync(fullPath, contents);
  }
  return webRoot;
}

async function expectPage(response: Response, manifest: string) {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/html");
  const html = await response.text();
  const links = html.match(/<link\b[^>]*>/gi) ?? [];
  const manifests = links.filter((link) => /\brel=["']manifest["']/i.test(link));
  expect(manifests).toHaveLength(1);
  expect(manifests[0]).toContain(`href="${manifest}"`);
}

async function expectLanding(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toContain("text/html");
  expect(await response.text()).toContain("Never forget a chore.");
}

async function joinedCookie(request: ReturnType<typeof fixture>["request"], familyKey: string): Promise<string> {
  const response = await request(`/api/families/${familyKey}/members`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "An", color: "#F4C6D3", emoji: "🌸", language: "vi" }),
  });
  expect(response.status).toBe(201);
  return response.headers.get("set-cookie")!.split(";")[0]!;
}

afterEach(async () => {
  while (servers.length) await servers.pop()!.stop(true);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("pages and static files", () => {
  test("writes the path's family key directly into the join page manifest link", async () => {
    const { familyKey, request } = fixture();
    await expectPage(await request(`/join/${familyKey}`), `/families/${familyKey}/manifest.webmanifest`);
    await expectPage(await request("/join/wrong-key"), "/families/wrong-key/manifest.webmanifest");
    const encodedKey = "family%20%22%3C%26%2Fkey";
    await expectPage(await request(`/join/${encodedKey}`), `/families/${encodedKey}/manifest.webmanifest`);
  });

  test("the app page uses the keyed manifest only for a known joined device", async () => {
    const { familyKey, request } = fixture();
    await expectPage(await request("/app"), "/manifest.webmanifest");
    await expectPage(await request("/app", { headers: { Cookie: "toggle_device=unknown" } }), "/manifest.webmanifest");
    const cookie = await joinedCookie(request, familyKey);
    await expectPage(await request("/app", { headers: { Cookie: cookie } }), `/families/${familyKey}/manifest.webmanifest`);
  });

  test("root shows the landing page to visitors, and sends a joined device to the app", async () => {
    const { familyKey, request } = fixture();
    await expectLanding(await request("/"), 200);
    await expectLanding(await request("/", { headers: { Cookie: "toggle_device=unknown" } }), 200);
    const cookie = await joinedCookie(request, familyKey);
    const response = await request("/", { headers: { Cookie: cookie }, redirect: "manual" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/app");
  });

  test("a joined device that asks for the landing page gets it", async () => {
    const { familyKey, request } = fixture();
    const cookie = await joinedCookie(request, familyKey);
    await expectLanding(await request("/?landing", { headers: { Cookie: cookie }, redirect: "manual" }), 200);
  });

  test("new-family links open the app; unknown pages show the landing page as not found", async () => {
    const { familyKey, request } = fixture();
    await expectPage(await request("/start/some-code"), "/manifest.webmanifest");
    await expectLanding(await request("/unknown-page"), 404);
    const cookie = await joinedCookie(request, familyKey);
    await expectLanding(await request("/other/page", { headers: { Cookie: cookie } }), 404);
  });

  test("open sign-up: the landing page offers Start your family, with no ask form", async () => {
    const html = await (await fixture(true).request("/")).text();
    expect(html).toContain('<a class="button" href="/start">Start your family</a>');
    expect(html).toContain("Free. Open source. No app store.");
    expect(html).not.toContain("Ask for an invite");
    expect(html).not.toContain("/api/invite-requests");
    expect(html).not.toContain("<!--");
  });

  test("closed sign-up: the landing page keeps the ask form and offers no Start button", async () => {
    const html = await (await fixture(false).request("/")).text();
    expect(html).toContain('action="/api/invite-requests"');
    expect(html).toContain("Ask for an invite");
    expect(html).not.toContain('href="/start"');
    expect(html).not.toContain("<!--");
  });

  test("a landing file with Windows line endings still keeps only one block", () => {
    const real = readFileSync(join(import.meta.dir, "..", "web", "landing", "index.html"), "utf8").replace(/\r?\n/gu, "\r\n");
    const webRoot = webFixture({ "landing/index.html": real });
    const open = landingResponse(200, true, webRoot);
    const closed = landingResponse(200, false, webRoot);
    return Promise.all([open.text(), closed.text()]).then(([openHtml, closedHtml]) => {
      expect(openHtml).not.toContain("/api/invite-requests");
      expect(openHtml).not.toContain("<!--");
      expect(closedHtml).not.toContain('href="/start"');
      expect(closedHtml).not.toContain("<!--");
    });
  });

  test("with an analytics token, only the landing page loads Cloudflare Web Analytics", async () => {
    const f = fixture(true, "0123abcd");
    const landing = await (await f.request("/")).text();
    expect(landing).toContain('<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon=\'{"token":"0123abcd"}\'></script>\n  </body>');
    for (const path of ["/app", "/privacy", `/join/${f.familyKey}`, "/start"]) {
      expect(await (await f.request(path)).text()).not.toContain("cloudflareinsights");
    }
  });

  test("with no analytics token, the landing page loads no analytics", async () => {
    expect(await (await fixture(true).request("/")).text()).not.toContain("cloudflareinsights");
  });

  test("the not-found landing page follows the same setting", async () => {
    expect(await (await fixture(true).request("/nowhere")).text()).toContain('href="/start"');
    expect(await (await fixture(false).request("/nowhere")).text()).not.toContain('href="/start"');
  });

  test("both landing pages end with Privacy, GitHub and the contact address, and promise nothing else", async () => {
    for (const open of [true, false]) {
      const html = await (await fixture(open).request("/")).text();
      expect(html).toContain('<a href="/privacy">Privacy</a>');
      expect(html).toContain('<a href="https://github.com/anhtrinh919/doneyet">GitHub</a>');
      expect(html).toContain('<a href="mailto:hello@doneyet.me">hello@doneyet.me</a>');
      expect(html).toContain("Free, open source, no app store.");
      expect(html).not.toContain("invite-only. No app store");
    }
  });

  test("/privacy is a plain page that names the host, the contact and the deletion route", async () => {
    const { request } = fixture();
    const response = await request("/privacy");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("Singapore");
    expect(html).toContain("hello@doneyet.me");
    expect(html).toContain("<h1>Privacy</h1>");
    expect((await request("/privacy", { method: "POST" })).status).toBe(405);
  });

  test("landing files are served from disk", async () => {
    const { request } = fixture();
    const response = await request("/landing/landing.css");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")?.split(";")[0]).toBe("text/css");
    expect(response.headers.get("cache-control")).toBe("no-cache");
    expect((await request("/landing/missing.css")).status).toBe(404);
    expect((await request("/landing/..%2f..%2fpackage.json")).status).toBe(404);
  });

  test("built assets use root URLs and are served with their built content type", async () => {
    const webRoot = webFixture({
      "index.html": '<!doctype html><link rel="stylesheet" href="./x.css"><script type="module" src="./x.ts"></script>',
      "x.ts": 'document.documentElement.dataset.fixture = "loaded";',
      "x.css": "html { color: rgb(1, 2, 3); }",
    });
    const built = await buildPage(join(webRoot, "index.html"));
    expect(built.html).not.toMatch(/(?:src|href)=["'][^"']*\.tsx?(?:[?#][^"']*)?["']/i);
    const paths = [...built.html.matchAll(/(?:src|href)=["'](\/[^"#?]+\.(?:js|css))["']/gi)]
      .map((match) => match[1]!);
    const jsPath = paths.find((path) => path.endsWith(".js"));
    const cssPath = paths.find((path) => path.endsWith(".css"));
    expect(jsPath).toBeDefined();
    expect(cssPath).toBeDefined();

    for (const [path, contentType] of [[jsPath!, "text/javascript"], [cssPath!, "text/css"]]) {
      const asset = builtAssetResponse(path, built);
      expect(asset?.status).toBe(200);
      expect(asset?.headers.get("content-type")?.split(";")[0]).toBe(contentType);
      expect(asset?.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    }
  });

  test("a root-absolute TypeScript entry reaches Bun.build instead of being left external", async () => {
    const webRoot = webFixture({
      "index.html": '<!doctype html><script type="module" src="/x.ts"></script>',
      "x.ts": 'document.documentElement.dataset.fixture = "loaded";',
    });
    let built;
    try {
      built = await buildPage(join(webRoot, "index.html"));
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).toContain("Could not build");
      return;
    }
    expect(built.html).not.toMatch(/(?:src|href)=["'][^"']*\.tsx?(?:[?#][^"']*)?["']/i);
    expect([...built.assets.keys()].some((path) => path.endsWith(".js"))).toBe(true);
  });

  test("rejects built HTML that still points at a TypeScript source file", async () => {
    const webRoot = webFixture({
      "index.html": '<!doctype html><script type="module" src="/families/x.ts"></script>',
    });
    await expect(buildPage(join(webRoot, "index.html"))).rejects.toThrow(
      "still references a TypeScript source file",
    );
  });

  test("plain and keyed manifests have the complete install metadata", async () => {
    const { familyKey, request } = fixture();
    for (const [path, startUrl] of [
      ["/manifest.webmanifest", "/app"],
      [`/families/${familyKey}/manifest.webmanifest`, `/join/${familyKey}`],
      ["/families/wrong-key/manifest.webmanifest", "/join/wrong-key"],
      ["/families/family%20%22%3C%26%2Fkey/manifest.webmanifest", "/join/family%20%22%3C%26%2Fkey"],
    ]) {
      const response = await request(path!);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")?.split(";")[0]).toBe("application/manifest+json");
      expect(response.headers.get("cache-control")).toBe("no-cache");
      expect(await response.json()).toEqual({
        // Installs from before /app had the implicit id "/"; keeping it keeps them the same app.
        ...(path === "/manifest.webmanifest" ? { id: "/" } : {}),
        name: "DoneYet",
        short_name: "DoneYet",
        start_url: startUrl,
        scope: "/",
        display: "standalone",
        background_color: "#F7F3EC",
        theme_color: "#D9692F",
        icons: [
          { src: "/icons/doneyet-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icons/doneyet-512.png", sizes: "512x512", type: "image/png" },
          { src: "/icons/doneyet-512-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      });
    }
  });

  test("serves every icon the manifest and pages name", async () => {
    const { request } = fixture();
    const manifest = await (await request("/manifest.webmanifest")).json() as { icons: { src: string }[] };
    const pages = ["web/index.html", "web/landing/index.html"].map((file) => readFileSync(file, "utf8")).join("");
    const named = new Set([...manifest.icons.map((icon) => icon.src), ...pages.match(/\/icons\/[\w.-]+/gu) ?? []]);
    expect(named.size).toBeGreaterThan(3);
    for (const src of named) {
      const response = await request(src);
      expect(response.status, src).toBe(200);
      expect(response.headers.get("content-type"), src).toStartWith("image/");
    }
  });

  test("serves the root service worker as JavaScript with revalidation required", async () => {
    const { request } = fixture();
    const firstResponse = await request("/sw.js");
    const secondResponse = await request("/sw.js");
    expect(firstResponse.status).toBe(200);
    expect(firstResponse.headers.get("content-type")?.split(";")[0]).toBe("text/javascript");
    expect(firstResponse.headers.get("cache-control")).toBe("no-cache");
    const firstBody = await firstResponse.text();
    const secondBody = await secondResponse.text();
    expect(firstBody).not.toContain("__VERSION__");
    const firstCacheName = firstBody.match(/const SHELL_CACHE = '([^']+)'/u)?.[1];
    const secondCacheName = secondBody.match(/const SHELL_CACHE = '([^']+)'/u)?.[1];
    expect(firstCacheName).toMatch(/^toggle-shell-[a-z0-9]+$/u);
    expect(secondCacheName).toBe(firstCacheName);
  });

  test("pages require revalidation and GET resources also accept HEAD", async () => {
    const { familyKey, request } = fixture();
    for (const path of [
      "/",
      "/app",
      `/join/${familyKey}`,
      "/manifest.webmanifest",
      `/families/${familyKey}/manifest.webmanifest`,
      "/sw.js",
    ]) {
      const response = await request(path, { method: "HEAD" });
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("");
    }
    expect((await request("/")).headers.get("cache-control")).toBe("no-cache");
    expect((await request(`/join/${familyKey}`)).headers.get("cache-control")).toBe("no-cache");
    expect((await request("/app")).headers.get("cache-control")).toBe("no-cache");
  });

  test("page routes reject methods other than GET and HEAD", async () => {
    const { familyKey, request } = fixture();
    for (const path of ["/", "/app", `/join/${familyKey}`]) {
      const response = await request(path, { method: "POST" });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, HEAD");
    }
  });

  test("icons use a one-day cache", async () => {
    const webRoot = webFixture({ "icons/x.png": "not-a-real-png" });
    const icon = await iconResponse("/icons/x.png", webRoot);
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/png");
    expect(icon.headers.get("cache-control")).toBe("public, max-age=86400");
  });

  test("fonts are served from /fonts and kept for a year", async () => {
    const webRoot = webFixture({ "fonts/x.woff2": "not-a-real-font" });
    const font = await fontResponse("/fonts/x.woff2", webRoot);
    expect(font.status).toBe(200);
    expect(font.headers.get("content-type")).toBe("font/woff2");
    expect(font.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const { request } = fixture();
    expect((await request("/fonts/be-vietnam-pro-latin-700-normal.woff2")).status).toBe(200);
    expect((await request("/fonts/../src/server.ts")).status).toBe(404);
  });

  test("rejects a decoded NUL icon path with 404", async () => {
    const { request } = fixture();
    expect((await request("/icons/%00x")).status).toBe(404);
  });
});
