export function platform(
  ua: string,
  maxTouchPoints: number,
  standalone: boolean,
): {
  os: "iphone" | "ipad" | "android" | "other";
  iosVersion: number | null;
  inApp: "zalo" | "facebook" | "messenger" | "instagram" | null;
  standalone: boolean;
} {
  let os: "iphone" | "ipad" | "android" | "other";

  if (ua.includes("iPad") || (ua.includes("Macintosh") && maxTouchPoints > 1)) {
    os = "ipad";
  } else if (ua.includes("iPhone")) {
    os = "iphone";
  } else if (ua.includes("Android")) {
    os = "android";
  } else {
    os = "other";
  }

  let iosVersion: number | null = null;

  if (os === "iphone") {
    const match = ua.match(/\bOS (\d+)_(\d+)(?:_\d+)?\b/);
    if (match) {
      iosVersion = Number(`${match[1]}.${match[2]}`);
    }
  } else if (os === "ipad") {
    const match = ua.match(/\bVersion\/(\d+)\.(\d+)\b/);
    if (match) {
      iosVersion = Number(`${match[1]}.${match[2]}`);
    }
  }

  let inApp: "zalo" | "facebook" | "messenger" | "instagram" | null = null;

  if (ua.includes("Zalo")) {
    inApp = "zalo";
  } else if (ua.includes("Instagram")) {
    inApp = "instagram";
  } else if (ua.includes("FB_IAB/MESSENGER") || ua.includes("Messenger")) {
    inApp = "messenger";
  } else if (ua.includes("FBAN") || ua.includes("FBAV")) {
    inApp = "facebook";
  }

  return { os, iosVersion, inApp, standalone };
}

export function supportsWebPush(): boolean {
  return typeof navigator !== "undefined" && "serviceWorker" in navigator
    && typeof window !== "undefined" && "PushManager" in window && "Notification" in window;
}

type ShareNavigator = {
  share?: (data: { text: string; url: string }) => Promise<void>;
  clipboard?: { writeText: (text: string) => Promise<void> };
};

/** Shares a family link through the phone when possible, otherwise copies it. */
export async function shareLink(
  url: string,
  text: string,
  nav: ShareNavigator = navigator,
): Promise<"shared" | "copied" | "cancelled" | "failed"> {
  if (nav.share) {
    try {
      await nav.share({ text, url });
      return "shared";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
    }
  }

  if (!nav.clipboard) return "failed";
  try {
    await nav.clipboard.writeText(url);
    return "copied";
  } catch {
    return "failed";
  }
}
