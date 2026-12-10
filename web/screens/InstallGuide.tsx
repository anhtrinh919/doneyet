import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";

import { t, type Lang } from "../../src/shared/i18n";
import type { platform } from "../platform";
import { AppMark } from "./NoAccess";

export type GuideKind = "iphone" | "android" | "in-app-iphone" | "in-app-android";

export function guideKind(
  plat: ReturnType<typeof platform>,
  input: { standalone: boolean },
): GuideKind | null {
  if (input.standalone) return null;

  if (plat.os === "iphone" || plat.os === "ipad") {
    return plat.inApp === null ? "iphone" : "in-app-iphone";
  }
  if (plat.os === "android") {
    return plat.inApp === null ? "android" : "in-app-android";
  }
  return null;
}

export function shouldAutoShow(kind: GuideKind | null, seen: boolean): boolean {
  return kind !== null && !seen;
}

type InstallChoice = { outcome: "accepted" | "dismissed"; platform: string };
type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<InstallChoice>;
};

let savedInstallPrompt: InstallPromptEvent | null = null;
const installPromptListeners = new Set<(event: InstallPromptEvent | null) => void>();

function publishInstallPrompt(event: InstallPromptEvent | null): void {
  savedInstallPrompt = event;
  for (const listener of installPromptListeners) listener(event);
}

// Chrome can dispatch this at page load, before Preact renders any screen.
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    publishInstallPrompt(event as InstallPromptEvent);
  });
}

function useInstallPrompt(): InstallPromptEvent | null {
  const [event, setEvent] = useState<InstallPromptEvent | null>(savedInstallPrompt);

  useEffect(() => {
    installPromptListeners.add(setEvent);
    setEvent(savedInstallPrompt);
    return () => {
      installPromptListeners.delete(setEvent);
    };
  }, []);

  return event;
}

type Props = {
  kind: GuideKind;
  lang: Lang;
  familyKey: string;
  onClose: () => void;
};

export function InstallGuide({ kind, lang, familyKey, onClose }: Props) {
  const installPrompt = useInstallPrompt();
  const [copied, setCopied] = useState(false);
  const inApp = kind === "in-app-iphone" || kind === "in-app-android";
  const iphone = kind === "iphone";
  const title = inApp
    ? t(lang, kind === "in-app-iphone" ? "inAppBrowser.openSafariTitle" : "inAppBrowser.openChromeTitle")
    : t(lang, "install.title");

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  async function install(): Promise<void> {
    if (!installPrompt) return;
    try {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      publishInstallPrompt(null);
      if (choice.outcome === "accepted") onClose();
    } catch {
      publishInstallPrompt(null);
    }
  }

  async function copyLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(`${location.origin}/join/${familyKey}`);
      // Shown on the button itself, so nothing covers "Not now".
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // The Clipboard API can be unavailable outside HTTPS. Keep the guide open.
    }
  }

  return (
    <div class="install-guide-overlay">
      <section class="install-guide-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div class="install-guide-handle" aria-hidden="true" />
        <h2 class="install-guide-title">{title}</h2>

        {inApp ? (
          <>
            <p class="install-guide-line">
              {t(
                lang,
                kind === "in-app-iphone"
                  ? "inAppBrowser.openSafariLine"
                  : "inAppBrowser.openChromeLine",
              )}
            </p>
            <button type="button" class="primary-button install-guide-primary" onClick={() => void copyLink()}>
              {copied ? <CheckIcon /> : <CopyIcon />}
              {t(lang, copied ? "inAppBrowser.linkCopied" : "inAppBrowser.copyLink")}
            </button>
          </>
        ) : (
          <>
            <p class="install-guide-line">
              {t(lang, iphone ? "install.iphoneLine" : "install.androidLine")}
            </p>

            {iphone ? (
              <ol class="install-guide-steps">
                <InstallStep
                  number="1"
                  title={t(lang, "install.step1")}
                  note={t(lang, "install.step1Note")}
                  icon={<ShareIcon />}
                />
                <InstallStep
                  number="2"
                  title={t(lang, "install.step2")}
                  icon={<AddToHomeIcon />}
                />
                <InstallStep
                  number="3"
                  title={t(lang, "install.step3")}
                  note={t(lang, "install.step3Note")}
                  icon={<AppMark />}
                  appIcon
                />
              </ol>
            ) : (
              <>
                {installPrompt && (
                  <button
                    type="button"
                    class="primary-button install-guide-primary"
                    onClick={() => void install()}
                  >
                    <DownloadIcon />
                    {t(lang, "install.installApp")}
                  </button>
                )}
                <div class="install-guide-fallback">
                  <span class="install-guide-menu-icon" aria-hidden="true">⋮</span>
                  <p>{t(lang, "install.androidFallback")}</p>
                </div>
              </>
            )}
          </>
        )}

        <button type="button" class="install-guide-dismiss" onClick={onClose}>
          {t(lang, "install.notNow")}
        </button>
      </section>
    </div>
  );
}

function InstallStep({
  number,
  title,
  note,
  icon,
  appIcon = false,
}: {
  number: string;
  title: string;
  note?: string;
  icon: ComponentChildren;
  appIcon?: boolean;
}) {
  return (
    <li class="install-guide-step">
      <span class="install-guide-step-number" aria-hidden="true">{number}</span>
      <div class="install-guide-step-copy">
        <p class="install-guide-step-title">{title}</p>
        {note && <p class="install-guide-step-note">{note}</p>}
      </div>
      <span class={`install-guide-step-icon${appIcon ? " install-guide-app-icon" : ""}`} aria-hidden="true">
        {icon}
      </span>
    </li>
  );
}

function ShareIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 3v12" />
      <path d="m7.5 7.5 4.5-4.5 4.5 4.5" />
      <path d="M7 11H5.5A2.5 2.5 0 0 0 3 13.5v5A2.5 2.5 0 0 0 5.5 21h13a2.5 2.5 0 0 0 2.5-2.5v-5a2.5 2.5 0 0 0-2.5-2.5H17" />
    </svg>
  );
}

function AddToHomeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
      <rect x="4" y="3" width="16" height="18" rx="4" />
      <path d="M12 8v8M8 12h8" />
    </svg>
  );
}

function DownloadIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 21h14" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect width="14" height="14" x="8" y="8" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </svg>
  );
}
