import { useState } from "preact/hooks";

import { t, type Lang } from "../../src/shared/i18n";
import { AddForm, type JoinedMember } from "./Join";
import { Hero } from "./Hero";

type Props = {
  lang: Lang;
  /** The one-time link's code; null for open sign-up at /start. */
  code: string | null;
  onJoined: (member: JoinedMember) => void;
  onClosed: (reason: ClosedReason) => void;
};

export type ClosedReason = "used" | "invalid" | "closed";

/** A new-family link or open sign-up: name the family, then add yourself as its owner. */
export function Start({ lang, code, onJoined, onClosed }: Props) {
  const [familyName, setFamilyName] = useState("");
  const [familyNameError, setFamilyNameError] = useState<string | null>(null);

  function checkFamilyName(): Record<string, string> | null {
    const trimmed = familyName.trim().replace(/\s+/gu, " ").normalize("NFC");
    const error = trimmed.length === 0
      ? t(lang, "error.familyNameEmpty")
      : [...trimmed].length > 40 ? t(lang, "error.familyNameTooLong") : null;
    setFamilyNameError(error);
    // shortcut: zone fixed at start, add a settings choice if families move.
    return error === null ? { familyName, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } : null;
  }

  function otherError(code: string): boolean {
    if (code === "FAMILY_NAME_EMPTY") setFamilyNameError(t(lang, "error.familyNameEmpty"));
    else if (code === "FAMILY_NAME_TOO_LONG") setFamilyNameError(t(lang, "error.familyNameTooLong"));
    else if (code === "SIGNUP_CLOSED") onClosed("closed");
    else if (code === "INVITE_USED") onClosed("used");
    else if (code === "LINK_INVALID") onClosed("invalid");
    else return false;
    return true;
  }

  return (
    <div class="screen">
      <Hero logo title={t(lang, "start.title")} />
      <p class="screen-line">{t(lang, "start.line")}</p>
      <AddForm
        lang={lang}
        path={code === null ? "/api/families" : `/api/invites/${encodeURIComponent(code)}`}
        members={[]}
        submitLabel={t(lang, "start.button")}
        showTitle={false}
        onJoined={onJoined}
        onNameTaken={() => {}}
        extra={checkFamilyName}
        onOtherError={otherError}
      >
        <div class="field">
          <label class="field-label" for="start-family-name">{t(lang, "start.familyName")}</label>
          <input
            id="start-family-name"
            class="text-input"
            type="text"
            value={familyName}
            onInput={(event) => setFamilyName((event.target as HTMLInputElement).value)}
          />
          {familyNameError && <p class="error-text">{familyNameError}</p>}
        </div>
      </AddForm>
    </div>
  );
}

const CLOSED_TEXT = {
  used: { title: "start.usedTitle", line: "start.usedLine" },
  invalid: { title: "start.invalidTitle", line: "start.invalidLine" },
  closed: { title: "start.closedTitle", line: "start.closedLine" },
} as const;

/** A used or unknown new-family link, or sign-up that is closed. With open sign-up, a used or unknown link offers a new family. */
export function StartClosed({ lang, reason, openSignup }: { lang: Lang; reason: ClosedReason; openSignup: boolean }) {
  return (
    <div class="screen">
      <Hero logo title={t(lang, CLOSED_TEXT[reason].title)} />
      <p class="screen-line">{t(lang, CLOSED_TEXT[reason].line)}</p>
      {openSignup && reason !== "closed" && <a class="primary-button" href="/start">{t(lang, "start.newFamily")}</a>}
    </div>
  );
}

/** A phone already in a family opened another family's link: it asks before leaving. */
export function SwitchFamily({ lang, from, to, onStay, onSwitch }: {
  lang: Lang;
  from: string;
  /** Null for a new family, which has no name yet. */
  to: string | null;
  onStay: () => void;
  onSwitch: () => void;
}) {
  return (
    <div class="screen">
      <Hero logo title={t(lang, "switch.title")} />
      <p class="screen-line">
        {to === null ? t(lang, "switch.startLine", { from }) : t(lang, "switch.joinLine", { from, to })}
      </p>
      {/* Staying is the safe choice, so it gets the main button. */}
      <div class="editor-actions switch-actions">
        <button type="button" class="primary-button" onClick={onStay}>{t(lang, "switch.stay")}</button>
        <button type="button" class="primary-button outline" onClick={onSwitch}>{t(lang, "switch.switch")}</button>
      </div>
    </div>
  );
}
