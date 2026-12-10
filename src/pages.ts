import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";

const MANIFEST_PLACEHOLDER_ORIGIN = "https://toggle.invalid/";
const WEB_ROOT = resolve(import.meta.dir, "../web");

export type BuiltPage = { html: string; assets: Map<string, Blob> };

function isServerOwnedPath(reference: string): boolean {
  const pathname = reference.split(/[?#]/u, 1)[0]!;
  return pathname === "/manifest.webmanifest"
    || pathname === "/sw.js"
    || pathname.startsWith("/icons/")
    || pathname.startsWith("/families/");
}

export async function buildPage(
  htmlPath = resolve(WEB_ROOT, "index.html"),
): Promise<BuiltPage> {
  const result = await Bun.build({
    entrypoints: [htmlPath],
    minify: true,
    publicPath: "/",
    plugins: [{
      name: "root-assets-are-server-routes",
      setup(builder) {
        builder.onLoad({ filter: /\.html$/ }, async ({ path }) => ({
          contents: (await Bun.file(path).text()).replace(
            /\b(href|src)(\s*=\s*)(["'])(\/(?!\/)[^"']*)\3/giu,
            (match, attribute: string, assignment: string, quote: string, reference: string) => {
              if (!isServerOwnedPath(reference)) return match;
              return `${attribute}${assignment}${quote}${MANIFEST_PLACEHOLDER_ORIGIN}${reference.slice(1)}${quote}`;
            },
          ),
          loader: "html",
        }));
      },
    }],
  }).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not build ${htmlPath}: ${detail}`, { cause: error });
  });

  if (!result.success) {
    throw new Error(`Could not build web/index.html: ${result.logs.map(String).join("\n")}`);
  }

  const htmlOutput = result.outputs.find((output) => output.path.endsWith(".html"));
  if (!htmlOutput) throw new Error("Bun.build did not produce an HTML page");

  const assets = new Map<string, Blob>();
  for (const output of result.outputs) {
    if (output === htmlOutput) continue;
    const path = `/${output.path.replace(/^\.\//u, "")}`;
    assets.set(path, output);
  }

  const html = (await htmlOutput.text()).replaceAll(MANIFEST_PLACEHOLDER_ORIGIN, "/");
  if (/\b(?:href|src)\s*=\s*(?:["'][^"']*\.tsx?(?:[?#][^"']*)?["']|[^\s>]*\.tsx?(?:[?#][^\s>]*)?)/iu.test(html)) {
    throw new Error("Built HTML still references a TypeScript source file");
  }
  return { html, assets };
}

const pageSource = await buildPage();
let serviceWorkerSource: Promise<string> | undefined;

export function pageResponse(manifestHref: string): Response {
  const rewriter = new HTMLRewriter().on('link[rel="manifest"]', {
    element(element) {
      element.setAttribute("href", manifestHref);
    },
  });
  return rewriter.transform(new Response(pageSource.html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  }));
}

export function builtAssetResponse(
  pathname: string,
  source: BuiltPage = pageSource,
): Response | null {
  const asset = source.assets.get(pathname);
  if (!asset) return null;
  return new Response(asset, {
    headers: {
      "Content-Type": asset.type,
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}

export function manifestResponse(familyKey?: string): Response {
  const encodedKey = familyKey === undefined ? undefined : encodeURIComponent(familyKey);
  return new Response(JSON.stringify({
    // Installs from before /app had the implicit id "/"; keeping it keeps them the same app.
    ...(encodedKey === undefined ? { id: "/" } : {}),
    name: "DoneYet",
    short_name: "DoneYet",
    start_url: encodedKey === undefined ? "/app" : `/join/${encodedKey}`,
    scope: "/",
    display: "standalone",
    background_color: "#F7F3EC",
    theme_color: "#D9692F",
    icons: [
      { src: "/icons/doneyet-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/doneyet-512.png", sizes: "512x512", type: "image/png" },
      {
        src: "/icons/doneyet-512-maskable.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  }), {
    headers: {
      "Content-Type": "application/manifest+json",
      "Cache-Control": "no-cache",
    },
  });
}

export async function serviceWorkerResponse(): Promise<Response> {
  serviceWorkerSource ??= buildServiceWorkerSource();
  return new Response(await serviceWorkerSource, {
    headers: {
      "Content-Type": "text/javascript",
      "Cache-Control": "no-cache",
    },
  });
}

async function buildServiceWorkerSource(): Promise<string> {
  const file = Bun.file(resolve(WEB_ROOT, "sw.js"));
  if (!(await file.exists())) return "";
  const source = await file.text();
  const version = Bun.hash(`${source}\0${pageSource.html}`).toString(36).slice(0, 12);
  return source.replace("__VERSION__", version);
}

export function iconResponse(pathname: string, webRoot = WEB_ROOT): Promise<Response> {
  return folderFileResponse("icons", pathname, webRoot, "public, max-age=86400");
}

export function fontResponse(pathname: string, webRoot = WEB_ROOT): Promise<Response> {
  return folderFileResponse("fonts", pathname, webRoot, "public, max-age=31536000, immutable");
}

export function landingFileResponse(pathname: string, webRoot = WEB_ROOT): Promise<Response> {
  return folderFileResponse("landing", pathname, webRoot, "no-cache");
}

/**
 * The landing page for visitors; read from disk so it needs no build step.
 * The page marks two blocks: `signup-open` (Start your family) and `signup-closed` (the ask form); only the one that matches stays.
 */
export function landingResponse(status = 200, openSignup = false, webRoot = WEB_ROOT, analyticsToken?: string): Response {
  const drop = openSignup ? "closed" : "open";
  let html = readFileSync(resolve(webRoot, "landing", "index.html"), "utf8")
    .replace(new RegExp(`[ \\t]*<!--signup-${drop}-->[\\s\\S]*?<!--/signup-${drop}-->\\r?\\n`, "gu"), "")
    .replace(/[ \t]*<!--\/?signup-(?:open|closed)-->\r?\n/gu, "");
  // Visit counts for the landing page only (Cloudflare Web Analytics, no cookies); the app never loads it.
  if (analyticsToken) {
    const beacon = `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${JSON.stringify({ token: analyticsToken }).replace(/'/gu, "&#39;")}'></script>`;
    html = html.replace(/([ \t]*)<\/body>/u, `$1  ${beacon}\n$1</body>`);
  }
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}

/** Serves `/<folder>/<file>` from `web/<folder>`, never a file outside it. */
async function folderFileResponse(
  folder: string,
  pathname: string,
  webRoot: string,
  cacheControl: string,
): Promise<Response> {
  let relativePath: string;
  try {
    relativePath = decodeURIComponent(pathname.slice(`/${folder}/`.length));
  } catch {
    return new Response("Not Found", { status: 404 });
  }
  if (relativePath.includes("\0")) return new Response("Not Found", { status: 404 });
  const folderRoot = resolve(webRoot, folder);
  const path = resolve(folderRoot, relativePath);
  if (path !== folderRoot && !path.startsWith(`${folderRoot}${sep}`)) {
    return new Response("Not Found", { status: 404 });
  }
  try {
    const file = Bun.file(path);
    if (!(await file.exists())) return new Response("Not Found", { status: 404 });
    return new Response(file, {
      headers: {
        "Content-Type": file.type,
        "Cache-Control": cacheControl,
      },
    });
  } catch {
    return new Response("Not Found", { status: 404 });
  }
}
