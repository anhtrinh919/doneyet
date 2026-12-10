import { useState } from "preact/hooks";

import { api } from "../api";
import { t, type Lang } from "../../src/shared/i18n";
import { Hero } from "./Hero";

// Frame 12 (No access) and the BR-69 "Can't reach DoneYet" state. Same shape,
// different copy — one small screen, not two files.

export function NoAccess({ lang, kind, openSignup = false }: { lang: Lang; kind: "no-access" | "offline"; openSignup?: boolean }) {
  const titleKey = kind === "no-access" ? "noAccess.title" : "offline.title";
  const lineKey = kind === "no-access" ? "noAccess.line" : "offline.line";

  return (
    <div class={kind === "no-access" ? "screen no-access" : "screen"}>
      <Hero logo title={t(lang, titleKey)} />
      <p class="screen-line">{t(lang, lineKey)}</p>
      {kind === "no-access" && openSignup && <a class="primary-button" href="/start">{t(lang, "start.newFamily")}</a>}
      {/* With open sign-up the Start button above is the way in; an invite form would only ask for an email nobody needs. */}
      {kind === "no-access" ? (!openSignup && <AskInvite lang={lang} />) : (
        <div class="offline-tile" aria-hidden="true">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18M8.5 16.4a5 5 0 0 1 7 0M5 12.9a10 10 0 0 1 4.2-2.5M14.8 10.4A10 10 0 0 1 19 12.9M2 9.3a15 15 0 0 1 4.2-2.9M10.6 5.1A15 15 0 0 1 22 9.3M12 20h.01" /></svg>
        </div>
      )}
    </div>
  );
}

// Round 10: a stranger asks for an invite; the first family's owner gets the alert.
// Vietnamese names put the given name last: "Trần Thị Lan" is Lan.
export function givenName(name: string, lang: Lang) {
  const words = name.trim().split(/\s+/u);
  return lang === "vi" ? words.at(-1)! : words[0]!;
}

function AskInvite({ lang }: { lang: Lang }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<"fields" | "retry" | null>(null);
  const [sent, setSent] = useState(false);

  async function send(event: Event) {
    event.preventDefault();
    setSending(true);
    setError(null);
    const result = await api("POST", "/api/invite-requests", { name, email });
    setSending(false);
    if (result.ok) setSent(true);
    else setError("status" in result && result.status === 422 ? "fields" : "retry");
  }

  if (sent) {
    return (
      <div class="ask-invite ask-sent" role="status">
        <span class="ask-tick" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </span>
        <h2 class="ask-title">{t(lang, "ask.thanks", { name: givenName(name, lang) })}</h2>
        <p class="ask-line">{t(lang, "ask.thanksLine")}</p>
        <p class="ask-line">{t(lang, "ask.checkSpam")}</p>
        <div class="ask-sending">
          <span>{t(lang, "ask.sendingTo")}</span>
          <b>{email.trim()}</b>
        </div>
        <p class="ask-line">
          {t(lang, "ask.wrongEmail")}{" "}
          <button type="button" class="text-link" onClick={() => setSent(false)}>{t(lang, "ask.fix")}</button>
        </p>
      </div>
    );
  }

  return (
    <>
    <form class="ask-invite" onSubmit={send}>
      <div class="ask-head">
        <h2 class="ask-title">{t(lang, "ask.title")}</h2>
        <p class="ask-line">{t(lang, "ask.line")}</p>
      </div>
      <div class="field">
        <label class="field-label" for="ask-name">{t(lang, "ask.name")}</label>
        <input id="ask-name" class="text-input" autocomplete="name" required maxLength={60} value={name}
          onInput={(event) => setName((event.target as HTMLInputElement).value)} />
      </div>
      <div class="field">
        <label class="field-label" for="ask-email">{t(lang, "ask.email")}</label>
        <input id="ask-email" class="text-input" type="email" autocomplete="email" required maxLength={254} value={email}
          onInput={(event) => setEmail((event.target as HTMLInputElement).value)} />
      </div>
      {error && <p class="error-text" role="alert">{t(lang, error === "fields" ? "ask.errorFields" : "ask.errorRetry")}</p>}
      <button type="submit" class="primary-button" disabled={sending}>{t(lang, "ask.send")}</button>
      <p class="ask-line">{t(lang, "ask.privacy")}</p>
    </form>
    <a class="ask-what" href="/">{t(lang, "ask.what")}</a>
    </>
  );
}

// The app icon itself, so every screen shows the same mark as the home screen.
export function AppMark() {
  return <img src="/icons/doneyet.svg" alt="" />;
}
