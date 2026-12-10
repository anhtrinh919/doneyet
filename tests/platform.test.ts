// BR-70 (supportsWebPush) and BR-71 (iPad = "Macintosh" + touch) as pure
// functions over real sample User-Agent strings. Each fixture is sourced —
// see the comment above it. This file is the oracle for web/platform.ts.

import { describe, expect, test } from "bun:test";
import { platform, shareLink, supportsWebPush } from "../web/platform";

const JOIN_URL = "https://doneyet.me/join/k";
const SHARE_TEXT = "Join our family on DoneYet";

describe("shareLink", () => {
  test("uses the phone share sheet when it is available", async () => {
    const calls: unknown[] = [];
    const nav = { share: async (data: unknown) => { calls.push(data); } };

    await expect(shareLink(JOIN_URL, SHARE_TEXT, nav)).resolves.toBe("shared");
    expect(calls).toEqual([{ text: SHARE_TEXT, url: JOIN_URL }]);
  });

  test("recognizes a dismissed phone share sheet", async () => {
    const nav = { share: async () => { throw new DOMException("x", "AbortError"); } };

    await expect(shareLink(JOIN_URL, SHARE_TEXT, nav)).resolves.toBe("cancelled");
  });

  test("copies the link when there is no phone share sheet", async () => {
    const calls: string[] = [];
    const nav = { clipboard: { writeText: async (url: string) => { calls.push(url); } } };

    await expect(shareLink(JOIN_URL, SHARE_TEXT, nav)).resolves.toBe("copied");
    expect(calls).toEqual([JOIN_URL]);
  });

  test("copies the link when the phone share sheet is unavailable", async () => {
    const calls: string[] = [];
    const nav = {
      share: async () => { throw new DOMException("x", "NotAllowedError"); },
      clipboard: { writeText: async (url: string) => { calls.push(url); } },
    };

    await expect(shareLink(JOIN_URL, SHARE_TEXT, nav)).resolves.toBe("copied");
    expect(calls).toEqual([JOIN_URL]);
  });

  test("reports a failed share when clipboard support is unavailable", async () => {
    await expect(shareLink(JOIN_URL, SHARE_TEXT, {})).resolves.toBe("failed");
  });

  test("reports a failed share when copying is rejected", async () => {
    const nav = { clipboard: { writeText: async () => { throw new Error("denied"); } } };

    await expect(shareLink(JOIN_URL, SHARE_TEXT, nav)).resolves.toBe("failed");
  });
});

describe("platform — iPhone", () => {
  // source: https://nielsleenheer.com/articles/2025/the-user-agent-string-of-safari-on-ios-26-and-macos-26/
  // and https://51degrees.com/blog/apple-ios26-safari26-user-agent-string-device-detection
  // Apple froze the "CPU iPhone OS x_y" token at 18_7 starting iOS/Safari 26
  // (an anti-fingerprinting change); only the "Version/x.y" token (Safari's
  // own version, not parsed for iPhone per the settled decision) moved to
  // 26.x. So a real current iPhone on iOS 26 reports iosVersion 18.7, not
  // 26 — still comfortably >= 16.4, so BR-43/BR-46 gating is unaffected.
  const IPHONE_IOS26 =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1";

  // source: https://www.whatismybrowser.com/guides/the-latest-user-agent/safari
  const IPHONE_IOS16_3 =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.3 Mobile/15E148 Safari/604.1";

  test("iPhone, iOS 26 Safari -> os iphone, iosVersion 18.7 (parsed from the frozen OS token)", () => {
    const p = platform(IPHONE_IOS26, 5, false);
    expect(p.os).toBe("iphone");
    expect(p.iosVersion).toBe(18.7);
    expect(p.inApp).toBe(null);
    expect(p.standalone).toBe(false);
  });

  test("iPhone, iOS 16.3 Safari -> os iphone, iosVersion 16.3", () => {
    const p = platform(IPHONE_IOS16_3, 5, false);
    expect(p.os).toBe("iphone");
    expect(p.iosVersion).toBe(16.3);
    expect(p.inApp).toBe(null);
  });

  test("standalone flag passes through unchanged", () => {
    expect(platform(IPHONE_IOS16_3, 5, true).standalone).toBe(true);
    expect(platform(IPHONE_IOS16_3, 5, false).standalone).toBe(false);
  });
});

describe("platform — iPad (BR-71)", () => {
  // source: https://scientiamobile.com/detect-ipados-13/
  // Apple's documented default since iPadOS 13: the UA reports as a Mac: an
  // iPad is told apart from a real Mac only by navigator.maxTouchPoints > 1.
  const IPAD_AS_MAC =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";

  // source: https://explore.whatismybrowser.com/useragents/explore/operating_platform_string/apple-ipad/9
  // An iPadOS UA that names "iPad" directly (older iPadOS default, or apps
  // that opt out of the desktop-class UA).
  const IPAD_DIRECT =
    "Mozilla/5.0 (iPad; CPU OS 17_7_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1";

  test("Macintosh UA + maxTouchPoints > 1 -> ipad, version from Version/x.y", () => {
    const p = platform(IPAD_AS_MAC, 5, false);
    expect(p.os).toBe("ipad");
    expect(p.iosVersion).toBe(17.4);
  });

  test("Macintosh UA + 0 touch points -> other (a real Mac, not an iPad)", () => {
    const p = platform(IPAD_AS_MAC, 0, false);
    expect(p.os).toBe("other");
  });

  test("UA says \"iPad\" directly -> ipad, regardless of touch points", () => {
    const p = platform(IPAD_DIRECT, 0, false);
    expect(p.os).toBe("ipad");
    expect(p.iosVersion).toBe(18.4);
  });
});

describe("platform — Android and desktop", () => {
  // source: https://deviceatlas.com/blog/list-of-user-agent-strings
  const ANDROID_CHROME =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.6312.86 Mobile Safari/537.36";

  // source: https://www.testmuai.com/latest-version/chrome-user-agents/
  const WINDOWS_CHROME =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

  test("Android Chrome -> os android, no iOS version, no in-app", () => {
    const p = platform(ANDROID_CHROME, 5, false);
    expect(p.os).toBe("android");
    expect(p.iosVersion).toBe(null);
    expect(p.inApp).toBe(null);
  });

  test("Windows Chrome -> os other", () => {
    const p = platform(WINDOWS_CHROME, 0, false);
    expect(p.os).toBe("other");
    expect(p.iosVersion).toBe(null);
  });
});

describe("platform — in-app browsers (BR-66)", () => {
  // Zalo: no real captured in-app-browser UA with a public, cited full
  // string was found (only Zalo's own network-client UA, which is a
  // different thing). Constructed from the standard "base OS UA + app
  // token" webview pattern per
  // https://scientiamobile.com/correctly-form-user-agents-for-webview-apps/ —
  // flagged here for the owner's real-device UA pass (Task 15).
  const ZALO_IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Zalo/24.09.01";
  const ZALO_ANDROID =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.6312.86 Mobile Safari/537.36 Zalo/24.09.01";

  // source (iPhone, real): https://medium.com/geekculture/how-to-detect-if-a-user-is-using-the-facebook-in-app-browser-41ccc2c5deca
  const FACEBOOK_IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/449.0.0.41.119;FBBV/301022282;FBDV/iPhone14,3;FBMD/iPhone;FBSN/iOS;FBSV/16.0;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5]";
  // Android: constructed from the well-documented FB_IAB/FB4A + FBAV
  // webview pattern (same family as the sourced Messenger-Android sample
  // below) — not independently captured for this task; flag for Task 15.
  const FACEBOOK_ANDROID =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/123.0.6312.86 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/470.0.0.21.107;]";

  // source (iPhone, real): https://user-agents.net/applications/facebook-messenger/platforms/ios
  const MESSENGER_IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 13_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/MessengerForiOS;FBDV/iPhone11,8;FBMD/iPhone;FBSN/iOS;FBSV/13.3;FBSS/2;FBID/phone;FBLC/ru_RU;FBOP/5]";
  // Android, constructed with the literal "FB_IAB/MESSENGER" token from the
  // settled decision. Note: a real captured Android Messenger UA (source:
  // https://gist.github.com/etienne-martin/bea6b38c6999c720d91bd77010fae4f4)
  // instead carries "FB_IAB/Orca-Android" (Messenger's internal codename),
  // which this token-based detector would NOT catch — a known gap to check
  // with a real device in Task 15.
  const MESSENGER_ANDROID =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/123.0.6312.86 Mobile Safari/537.36 [FB_IAB/MESSENGER;FBAV/470.0.0.21.107;]";

  // source (iPhone, real): https://useragents.io/uas/mozilla-5-0-iphone-cpu-iphone-os-16-1-2-like-mac-os-x-applewebkit-605-1-15-khtml-like-gecko-mobile-20b110-instagram-309-1-1-28-108-iphone15-3-ios-16-1-2-en-us-en-scale-3-00-1290x2796-537288535
  const INSTAGRAM_IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 16_1_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/20B110 Instagram 309.1.1.28.108 (iPhone15,3; iOS 16_1_2; en_US; en; scale=3.00; 1290x2796; 537288535)";
  // source (Android, real): https://user-agents.net/string/mozilla-5-0-linux-android-14-sm-g991b-build-up1a-231005-007-wv-applewebkit-537-36-khtml-like-gecko-version-4-0-chrome-122-0-6261-64-mobile-safari-537-36-instagram-320-0-0-42-101-android-34-14-480dpi-1080x2176-samsun-cc68a2931724b0047960e557876d6bf78d44d508
  const INSTAGRAM_ANDROID =
    "Mozilla/5.0 (Linux; Android 14; SM-G991B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/122.0.6261.64 Mobile Safari/537.36 Instagram 320.0.0.42.101 Android (34/14; 480dpi; 1080x2176; samsung; SM-G991B; o1s; exynos2100; pt_BR; 570683738)";

  test("Zalo, iPhone -> inApp zalo", () => {
    expect(platform(ZALO_IPHONE, 5, false).inApp).toBe("zalo");
  });
  test("Zalo, Android -> inApp zalo", () => {
    expect(platform(ZALO_ANDROID, 5, false).inApp).toBe("zalo");
  });

  test("Facebook, iPhone -> inApp facebook", () => {
    expect(platform(FACEBOOK_IPHONE, 5, false).inApp).toBe("facebook");
  });
  test("Facebook, Android -> inApp facebook", () => {
    expect(platform(FACEBOOK_ANDROID, 5, false).inApp).toBe("facebook");
  });

  test("Messenger, iPhone -> inApp messenger (not facebook, even though FBAN is present)", () => {
    expect(platform(MESSENGER_IPHONE, 5, false).inApp).toBe("messenger");
  });
  test("Messenger, Android -> inApp messenger", () => {
    expect(platform(MESSENGER_ANDROID, 5, false).inApp).toBe("messenger");
  });

  test("Instagram, iPhone -> inApp instagram", () => {
    expect(platform(INSTAGRAM_IPHONE, 5, false).inApp).toBe("instagram");
  });
  test("Instagram, Android -> inApp instagram", () => {
    expect(platform(INSTAGRAM_ANDROID, 5, false).inApp).toBe("instagram");
  });

  test("a plain Safari UA has no in-app token -> inApp null", () => {
    expect(
      platform(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.3 Mobile/15E148 Safari/604.1",
        5,
        false,
      ).inApp,
    ).toBe(null);
  });
});

describe("supportsWebPush (BR-70)", () => {
  const realNavigator = (globalThis as { navigator?: unknown }).navigator;
  const realWindow = (globalThis as { window?: unknown }).window;
  const realNotification = (globalThis as { Notification?: unknown }).Notification;

  function restore(): void {
    (globalThis as Record<string, unknown>).navigator = realNavigator;
    (globalThis as Record<string, unknown>).window = realWindow;
    (globalThis as Record<string, unknown>).Notification = realNotification;
  }

  test("all three present -> true", () => {
    (globalThis as Record<string, unknown>).navigator = { serviceWorker: {} };
    (globalThis as Record<string, unknown>).Notification = function () {};
    (globalThis as Record<string, unknown>).window = {
      PushManager: function () {},
      Notification: (globalThis as Record<string, unknown>).Notification,
    };
    try {
      expect(supportsWebPush()).toBe(true);
    } finally {
      restore();
    }
  });

  test("missing PushManager on window -> false", () => {
    (globalThis as Record<string, unknown>).navigator = { serviceWorker: {} };
    (globalThis as Record<string, unknown>).Notification = function () {};
    (globalThis as Record<string, unknown>).window = {};
    try {
      expect(supportsWebPush()).toBe(false);
    } finally {
      restore();
    }
  });

  test("no serviceWorker in navigator -> false", () => {
    (globalThis as Record<string, unknown>).navigator = {};
    (globalThis as Record<string, unknown>).Notification = function () {};
    (globalThis as Record<string, unknown>).window = { PushManager: function () {} };
    try {
      expect(supportsWebPush()).toBe(false);
    } finally {
      restore();
    }
  });
});

describe("platform — iPod touch (BR-57: not a laptop)", () => {
  // Real UA, user-agents.net. iPods say "CPU iPhone OS", so they match as iPhone.
  test("an iPod touch follows the iPhone rules", () => {
    const ua = "Mozilla/5.0 (iPod touch; CPU iPhone OS 15_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.3 Mobile/15E148 Safari/604.1";
    expect(platform(ua, 5, false)).toEqual({ os: "iphone", iosVersion: 15.3, inApp: null, standalone: false });
  });
});
