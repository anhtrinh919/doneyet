import { chromium } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";

const iconsDirectory = new URL("../web/icons/", import.meta.url);
const iconSvg = await readFile(new URL("doneyet.svg", iconsDirectory), "utf8");
// The square version fills masks, and iPhone, which paints transparent corners black.
const squareSvg = iconSvg.replace(/ rx="\d+"/, "");

await mkdir(iconsDirectory, { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const { file, size, svg } of [
    { file: "doneyet-apple-touch.png", size: 180, svg: squareSvg },
    { file: "doneyet-192.png", size: 192, svg: iconSvg },
    { file: "doneyet-512.png", size: 512, svg: iconSvg },
    { file: "doneyet-512-maskable.png", size: 512, svg: squareSvg },
  ]) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<!doctype html><style>html,body{margin:0;width:100%;height:100%;overflow:hidden}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
    await page.screenshot({ path: new URL(file, iconsDirectory).pathname, omitBackground: true });
  }
} finally {
  await browser.close();
}
