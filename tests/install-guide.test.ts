import { describe, expect, test } from "bun:test";
import { guideKind, shouldAutoShow } from "../web/screens/InstallGuide";
import { platform } from "../web/platform";

const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1";
const IPAD_AS_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";
const IPOD_SAFARI =
  "Mozilla/5.0 (iPod touch; CPU iPhone OS 15_7_9 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Mobile/15E148 Safari/604.1";
const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.6312.86 Mobile Safari/537.36";
const WINDOWS_CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";
const FACEBOOK_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/449.0.0.41.119;FBBV/301022282;FBDV/iPhone14,3;FBMD/iPhone;FBSN/iOS;FBSV/16.0;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5]";
const INSTAGRAM_ANDROID =
  "Mozilla/5.0 (Linux; Android 14; SM-G991B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/122.0.6261.64 Mobile Safari/537.36 Instagram 320.0.0.42.101 Android (34/14; 480dpi; 1080x2176; samsung; SM-G991B; o1s; exynos2100; pt_BR; 570683738)";

describe("install guide decision", () => {
  test("a non-standalone iPhone browser gets the iPhone guide", () => {
    const plat = platform(IPHONE_SAFARI, 5, false);
    expect(guideKind(plat, { standalone: false })).toBe("iphone");
  });

  test("iPad follows the iPhone guide", () => {
    const plat = platform(IPAD_AS_MAC, 5, false);
    expect(guideKind(plat, { standalone: false })).toBe("iphone");
  });

  test("iPod follows the iPhone guide", () => {
    const plat = platform(IPOD_SAFARI, 5, false);
    expect(plat.os).toBe("iphone");
    expect(guideKind(plat, { standalone: false })).toBe("iphone");
  });

  test("Android Chrome gets the Android guide", () => {
    const plat = platform(ANDROID_CHROME, 5, false);
    expect(guideKind(plat, { standalone: false })).toBe("android");
  });

  test("iPhone and Android in-app browsers get their open-in-browser guides", () => {
    const iphone = platform(FACEBOOK_IPHONE, 5, false);
    const android = platform(INSTAGRAM_ANDROID, 5, false);
    expect(guideKind(iphone, { standalone: false })).toBe("in-app-iphone");
    expect(guideKind(android, { standalone: false })).toBe("in-app-android");
  });

  test("a laptop never gets an install guide", () => {
    const plat = platform(WINDOWS_CHROME, 0, false);
    expect(guideKind(plat, { standalone: false })).toBeNull();
  });

  test("a standalone phone never gets an install guide", () => {
    const iphone = platform(IPHONE_SAFARI, 5, true);
    const android = platform(ANDROID_CHROME, 5, true);
    expect(guideKind(iphone, { standalone: true })).toBeNull();
    expect(guideKind(android, { standalone: true })).toBeNull();
  });
});

describe("install guide auto-show", () => {
  test("shows only for an eligible unseen guide", () => {
    expect(shouldAutoShow("iphone", false)).toBe(true);
    expect(shouldAutoShow("android", false)).toBe(true);
    expect(shouldAutoShow("in-app-iphone", false)).toBe(true);
    expect(shouldAutoShow("in-app-android", false)).toBe(true);
    expect(shouldAutoShow("iphone", true)).toBe(false);
    expect(shouldAutoShow(null, false)).toBe(false);
  });
});
