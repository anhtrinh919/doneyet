// Recaptures the landing page's app screens: bun scripts/landing-shots.ts
// The family, names and marks below are SAMPLE DATA, made up for the pictures only.
import { chromium } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "../src/server";
import { runSetup } from "../src/setup";
import { setNowOverride } from "../src/time";

const outDir = new URL("../web/landing/", import.meta.url).pathname;
const dataDir = mkdtempSync(join(tmpdir(), "doneyet-landing-"));
process.env.TZ = "UTC"; // the sample family takes the server zone; `at` writes wall-clock times in the same zone
const at = (date: string, time: string) => Date.parse(`${date}T${time}:00Z`);

setNowOverride(at("2026-10-18", "06:00"));
const familyKey = new URL(runSetup(dataDir).link).pathname.split("/").at(-1)!;
const server = startServer({ dataDir, port: 0, test: true, openSignup: true }); // the live site has open sign-up, so the share picture shows its Start button
const api = async (path: string, cookie: string | null, init: RequestInit = {}) => {
  const response = await fetch(new URL(path, server.url), {
    ...init,
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
  });
  if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${response.status} ${await response.text()}`);
  return response;
};

try {
  const people: Record<string, string> = {};
  for (const [name, color, emoji] of [["Mom", "#F4C6D3", "🌸"], ["Dad", "#BFD7F2", "🐻"], ["Sam", "#FBD9A8", "🦊"]] as const) {
    const response = await api(`/api/families/${familyKey}/members`, null, {
      method: "POST",
      body: JSON.stringify({ name, color, emoji, language: "en" }),
    });
    people[name] = response.headers.get("set-cookie")!.split(";")[0]!;
  }

  const slotIds: Record<string, number> = {};
  for (const [name, emoji, times] of [["Feed the dog", "🐕", ["07:00", "19:00"]], ["Water plants", "🪴", ["18:00"]]] as const) {
    const { chore } = await (await api("/api/chores", people.Mom!, {
      method: "POST",
      body: JSON.stringify({ name, emoji, note: null, schedule: { kind: "daily" }, slots: times.map((time) => ({ time })) }),
    })).json() as { chore: { slots: { id: number; time: string }[] } };
    for (const slot of chore.slots) slotIds[`${name} ${slot.time}`] = slot.id;
  }

  const marks: [string, string, string, string][] = [
    ["2026-10-18", "07:05", "Dad", "Feed the dog 07:00"],
    ["2026-10-18", "18:02", "Mom", "Water plants 18:00"],
    ["2026-10-18", "19:12", "Sam", "Feed the dog 19:00"],
    ["2026-10-19", "06:58", "Mom", "Feed the dog 07:00"],
    ["2026-10-19", "18:30", "Sam", "Water plants 18:00"],
    ["2026-10-19", "19:20", "Dad", "Feed the dog 19:00"],
    ["2026-10-20", "07:04", "Dad", "Feed the dog 07:00"],
    ["2026-10-20", "18:10", "Sam", "Water plants 18:00"],
  ];
  // The test clock hook also records each new day, as the real timer would.
  const setClock = (ms: number) => api("/__test/now", null, { method: "PUT", body: JSON.stringify({ now: ms }) });
  for (const [date, time, who, slot] of marks) {
    await setClock(at(date, time));
    await api(`/api/marks/${date}/${slotIds[slot]}`, people[who]!, { method: "PUT" });
  }
  await setClock(at("2026-10-20", "18:40"));

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    const [name, value] = people.Mom!.split("=") as [string, string];
    await context.addCookies([{ name, value, url: server.url.href }]);
    const page = await context.newPage();
    await page.goto(new URL("/app", server.url).href);
    await page.locator(".chore-card").first().waitFor();
    // The pictures show the cards only, not the banners a plain browser tab adds.
    await page.addStyleTag({ content: ".alerts-banner, .bottom-dock { display: none !important; }" });
    await page.locator(".chore-card").first().screenshot({ path: join(outDir, "today.png"), omitBackground: true });

    await page.goto(new URL("/app", server.url).href);
    await page.getByRole("button", { name: /history/i }).first().click();
    await page.locator(".history-day").first().waitFor();
    await page.addStyleTag({ content: ".alerts-banner, .bottom-dock { display: none !important; }" });
    await page.locator(".history-day .row-card").first().screenshot({ path: join(outDir, "history.png"), omitBackground: true });

    // Share image for link previews: the landing page's own top, at the 1200×630 size chat apps use.
    const visitor = await browser.newPage({ viewport: { width: 1200, height: 630 } });
    await visitor.goto(new URL("/", server.url).href);
    // The page's top is a little taller than 630; less space above the headline keeps the button whole.
    await visitor.addStyleTag({ content: ".top { padding-top: 20px; } .hero { padding-top: 16px; }" });
    await visitor.screenshot({ path: join(outDir, "share.png") });
  } finally {
    await browser.close();
  }
} finally {
  await server.stop(true);
  setNowOverride(null);
  rmSync(dataDir, { recursive: true, force: true });
}
