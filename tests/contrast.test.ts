import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Round 11: every text colour must be readable on what it sits on.
// The ratio math is WCAG 2.x, written here; nothing comes from the app.

const css = readFileSync(join(import.meta.dir, "..", "web", "styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The :root colour tokens, with var() references followed. */
function tokens(): Map<string, string> {
  const root = css.match(/:root\s*{([^}]*)}/)?.[1] ?? "";
  const raw = new Map<string, string>();
  for (const [, name, value] of root.matchAll(/--([\w-]+):\s*([^;]+);/g)) raw.set(name!, value!.trim());
  const resolve = (value: string): string => {
    const ref = value.match(/^var\(--([\w-]+)\)$/);
    return ref ? resolve(raw.get(ref[1]!) ?? "") : value;
  };
  return new Map([...raw].map(([name, value]) => [name, resolve(value)]));
}

const TOKENS = tokens();

function hex(name: string): string {
  if (name.startsWith("#")) return name;
  const value = TOKENS.get(name);
  if (!value || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`--${name} is not a #rrggbb colour: ${value}`);
  return value;
}

function luminance(color: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = parseInt(color.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function ratio(a: string, b: string): number {
  const [light, dark] = [luminance(hex(a)), luminance(hex(b))].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

test("the ratio math matches known WCAG values", () => {
  expect(ratio("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
  expect(ratio("#FFFFFF", "#FFFFFF")).toBeCloseTo(1, 5);
  expect(ratio("#777777", "#FFFFFF")).toBeCloseTo(4.48, 2);
});

// [text, background, why]. Normal text needs 4.5:1.
const NORMAL: [string, string, string][] = [
  ["text", "bg", "ink on the cream page"],
  ["text", "card", "ink on white cards"],
  ["text", "card-line", "ink on the paused badge"],
  ["text", "manager-bg", "ink on the manager badge and done-today chip"],
  ["text-soft", "bg", "grey helper text on the page"],
  ["text-soft", "card", "grey second lines on cards"],
  ["#FFFFFF", "action", "white text on deep orange buttons and the share card"],
  ["#FFFFFF", "error", "white text on the red button"],
  ["#FFFFFF", "fed", "white tick and icon on green"],
  ["fed", "card", "green done lines on cards"],
  ["fed", "bg", "green text on the page"],
  ["error", "bg", "red error text on the page"],
  ["error", "card", "red delete text on cards"],
  ["bg", "banner", "cream text on the ink toast"],
  ["bg", "text", "cream text on the selected chip"],
];

for (const [fg, bg, why] of NORMAL) {
  test(`${why}: ${fg} on ${bg} is at least 4.5:1`, () => {
    expect(ratio(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });
}

// Large text (20px bold or bigger) needs 3:1. The header block only holds large text.
test("white header text on logo orange is at least 3:1", () => {
  expect(ratio("#FFFFFF", "hero")).toBeGreaterThanOrEqual(3);
});

test("the header block holds only 20px/700 text or bigger", () => {
  const rules = [...css.matchAll(/([^{}]+){([^}]*)}/g)]
    .filter(([, selector]) => /\.hero|\.back-link/.test(selector!))
    .map(([, selector, body]) => [selector!.trim(), body!] as const);
  expect(rules.length).toBeGreaterThan(3);
  for (const [selector, body] of rules) {
    for (const [, size] of body.matchAll(/font-size:\s*(\d+)px/g)) {
      expect({ selector, size: Number(size) >= 20 }).toEqual({ selector, size: true });
    }
    for (const [, weight] of body.matchAll(/font-weight:\s*(\d+)/g)) {
      expect({ selector, weight: Number(weight) >= 700 }).toEqual({ selector, weight: true });
    }
  }
});

test("logo orange is only a background on the header block", () => {
  const uses = [...css.matchAll(/([^{}]+){[^}]*background(?:-color)?:\s*var\(--hero\)/g)].map(([, selector]) => selector!.trim());
  expect(uses).toEqual([".hero"]);
});
