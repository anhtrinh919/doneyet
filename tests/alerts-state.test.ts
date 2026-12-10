// BR-46 (Settings Alerts row state) and BR-42/BR-43 (Today banner) as pure
// functions. This file is the oracle for web/alerts.ts — expected values are
// literals straight from the spec, not derived from the implementation.

import { describe, expect, test } from "bun:test";
import { alertsState, bannerKind } from "../web/alerts";
import type { platform } from "../web/platform";

type Plat = ReturnType<typeof platform>;

function plat(overrides: Partial<Plat> = {}): Plat {
  return { os: "other", iosVersion: null, inApp: null, standalone: false, ...overrides };
}

describe("alertsState (BR-46)", () => {
  test("alertsOn true with permission granted is 'on'", () => {
    expect(
      alertsState({ supportsPush: true, permission: "granted", alertsOn: true, plat: plat() }),
    ).toBe("on");
  });

  test("alertsOn true but alerts blocked in phone settings shows the blocked state, not 'on'", () => {
    expect(
      alertsState({ supportsPush: true, permission: "denied", alertsOn: true, plat: plat({ os: "android" }) }),
    ).toBe("off-denied");
  });

  test("Android, permission denied, alertsOn false -> off-denied", () => {
    expect(
      alertsState({
        supportsPush: true,
        permission: "denied",
        alertsOn: false,
        plat: plat({ os: "android" }),
      }),
    ).toBe("off-denied");
  });

  test("Android, permission default, alertsOn false -> off-can-ask", () => {
    expect(
      alertsState({
        supportsPush: true,
        permission: "default",
        alertsOn: false,
        plat: plat({ os: "android" }),
      }),
    ).toBe("off-can-ask");
  });

  test("Android, permission granted but alertsOn false (subscription not yet synced) -> off-can-ask", () => {
    expect(
      alertsState({
        supportsPush: true,
        permission: "granted",
        alertsOn: false,
        plat: plat({ os: "android" }),
      }),
    ).toBe("off-can-ask");
  });

  test("browser without Web Push support -> off-unsupported", () => {
    expect(
      alertsState({
        supportsPush: false,
        permission: null,
        alertsOn: false,
        plat: plat({ os: "other" }),
      }),
    ).toBe("off-unsupported");
  });

  test("iPhone, not standalone, iOS 16.4 exactly -> off-install-first (BR-43: '16.4 or later')", () => {
    expect(
      alertsState({
        supportsPush: false,
        permission: null,
        alertsOn: false,
        plat: plat({ os: "iphone", iosVersion: 16.4, standalone: false }),
      }),
    ).toBe("off-install-first");
  });

  test("iPhone, not standalone, iOS 16.3 -> off-unsupported (below 16.4)", () => {
    expect(
      alertsState({
        supportsPush: false,
        permission: null,
        alertsOn: false,
        plat: plat({ os: "iphone", iosVersion: 16.3, standalone: false }),
      }),
    ).toBe("off-unsupported");
  });

  test("iPhone, not standalone, iOS version unknown (null) -> off-unsupported (cannot confirm 16.4+, so treat conservatively)", () => {
    expect(
      alertsState({
        supportsPush: false,
        permission: null,
        alertsOn: false,
        plat: plat({ os: "iphone", iosVersion: null, standalone: false }),
      }),
    ).toBe("off-unsupported");
  });

  test("iPhone, standalone (home-screen app), iOS 16.4+, permission default -> off-can-ask (installed, normal rules apply)", () => {
    expect(
      alertsState({
        supportsPush: true,
        permission: "default",
        alertsOn: false,
        plat: plat({ os: "iphone", iosVersion: 17.0, standalone: true }),
      }),
    ).toBe("off-can-ask");
  });

  test("iPad, not standalone, iOS 17.0 -> off-install-first (BR-71: iPad follows iPhone rules)", () => {
    expect(
      alertsState({
        supportsPush: false,
        permission: null,
        alertsOn: false,
        plat: plat({ os: "ipad", iosVersion: 17.0, standalone: false }),
      }),
    ).toBe("off-install-first");
  });

  test("iPad, not standalone, iOS 16.0 -> off-unsupported", () => {
    expect(
      alertsState({
        supportsPush: false,
        permission: null,
        alertsOn: false,
        plat: plat({ os: "ipad", iosVersion: 16.0, standalone: false }),
      }),
    ).toBe("off-unsupported");
  });

  test("Windows Chrome, permission default, alertsOn false -> off-can-ask", () => {
    expect(
      alertsState({
        supportsPush: true,
        permission: "default",
        alertsOn: false,
        plat: plat({ os: "other" }),
      }),
    ).toBe("off-can-ask");
  });
});

describe("bannerKind (BR-42/BR-43)", () => {
  // BR-42 requires permission to be exactly 'default' for the Today "Turn
  // on alerts" banner — stricter than BR-46's off-can-ask (which also
  // covers 'granted' with alertsOn still false, e.g. a subscription that
  // hasn't synced yet). That case shows in Settings but not as a Today
  // banner, so bannerKind needs permission in addition to the state.

  test("off-can-ask + permission default -> turn-on", () => {
    expect(bannerKind("off-can-ask", "default")).toBe("turn-on");
  });

  test("off-can-ask + permission granted (not yet synced) -> no banner", () => {
    expect(bannerKind("off-can-ask", "granted")).toBe(null);
  });

  test("off-can-ask + permission denied -> no banner (should not occur per BR-46, but defensively no banner)", () => {
    expect(bannerKind("off-can-ask", "denied")).toBe(null);
  });

  test("off-install-first -> install-first, regardless of permission", () => {
    expect(bannerKind("off-install-first", null)).toBe("install-first");
    expect(bannerKind("off-install-first", "default")).toBe("install-first");
  });

  test("off-denied -> no banner", () => {
    expect(bannerKind("off-denied", "denied")).toBe(null);
  });

  test("off-unsupported -> no banner", () => {
    expect(bannerKind("off-unsupported", null)).toBe(null);
  });

  test("on -> no banner", () => {
    expect(bannerKind("on", "granted")).toBe(null);
  });
});
