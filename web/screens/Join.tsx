import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";

import { api } from "../api";
import { COLORS, EMOJI } from "../../src/shared/constants";
import { colorName, t, type Lang } from "../../src/shared/i18n";
import { showToast } from "../toast";
import { ChevronRight, Hero } from "./Hero";

export type JoinMember = { id: number; name: string; color: string; emoji: string };
export type JoinedMember = JoinMember & { language: Lang };

type Props = {
  lang: Lang;
  familyKey: string;
  familyName: string;
  members: JoinMember[];
  onMembersChanged: (members: JoinMember[]) => void;
  onJoined: (member: JoinedMember) => void;
};

function firstUnused(all: readonly string[], used: Set<string>): string {
  return all.find((value) => !used.has(value)) ?? all[0]!;
}

async function reloadMembers(familyKey: string): Promise<JoinMember[] | null> {
  const result = await api("GET", `/api/families/${familyKey}/members`);
  if (result.ok && result.data && typeof result.data === "object" && "members" in result.data) {
    return (result.data as { members: JoinMember[] }).members;
  }
  return null;
}

export function Join({ lang, familyKey, familyName, members, onMembersChanged, onJoined }: Props) {
  const [view, setView] = useState<"list" | "add">("list");
  const [listError, setListError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function pickMember(member: JoinMember): Promise<void> {
    if (busy) return;
    setBusy(true);
    setListError(null);
    const result = await api("POST", `/api/families/${familyKey}/devices`, {
      memberId: member.id,
    });
    setBusy(false);
    if (result.ok) {
      const joined = (result.data as { member: JoinedMember }).member;
      onJoined(joined);
      return;
    }
    if ("network" in result) {
      showToast(t(lang, "toast.offlineTitle"), t(lang, "toast.offlineLine"), "offline");
      return;
    }
    if (result.error.code === "MEMBER_NOT_FOUND") {
      setListError(t(lang, "error.memberNotFound"));
      const fresh = await reloadMembers(familyKey);
      if (fresh) onMembersChanged(fresh);
    }
  }

  async function handlePickMyName(): Promise<void> {
    const fresh = await reloadMembers(familyKey);
    if (fresh) onMembersChanged(fresh);
    setView("list");
  }

  if (view === "add") {
    return (
      <div class="screen">
        <Hero back={{ label: t(lang, "join.back"), onClick: () => setView("list") }} title={t(lang, "join.addYourself")} />
        <AddForm
          lang={lang}
          path={`/api/families/${familyKey}/members`}
          members={members}
          submitLabel={t(lang, "join.joinFamily")}
          showTitle
          onJoined={onJoined}
          onNameTaken={handlePickMyName}
        />
      </div>
    );
  }

  const isEmpty = members.length === 0;

  return (
    <div class="screen">
      <Hero logo title={t(lang, "join.whoAreYou")} />
      <p class="screen-line">{t(lang, "join.pickLine", { family: familyName })}</p>

      {listError && <p class="error-banner">{listError}</p>}

      {isEmpty
        ? (
          <>
            <div class="empty-box">
              <p class="empty-title">{t(lang, "join.emptyTitle")}</p>
              <p class="empty-line">{t(lang, "join.emptyLine")}</p>
            </div>
            <AddForm
              lang={lang}
              path={`/api/families/${familyKey}/members`}
              members={members}
              submitLabel={t(lang, "join.addMyName")}
              showTitle={false}
              onJoined={onJoined}
              onNameTaken={handlePickMyName}
            />
          </>
        )
        : (
          <>
            <ul class="member-list">
              {members.map((member) => (
                <li key={member.id} class="member-row-item">
                  <button
                    type="button"
                    class="member-row"
                    disabled={busy}
                    onClick={() => pickMember(member)}
                  >
                    <Avatar color={member.color} emoji={member.emoji} />
                    <span class="member-name">{member.name}</span>
                    <ChevronRight />
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" class="primary-button outline" onClick={() => setView("add")}>
              {t(lang, "join.notListed")}
            </button>
          </>
        )}
    </div>
  );
}

export function ColorPicker({ lang, color, onChange }: { lang: Lang; color: string; onChange: (color: string) => void }) {
  return (
    <div class="color-row" role="radiogroup" aria-labelledby="color-label">
      {COLORS.map((swatch) => (
        <button
          key={swatch}
          type="button"
          role="radio"
          aria-checked={color === swatch}
          aria-label={colorName(lang, swatch)}
          class="color-swatch"
          style={{ backgroundColor: swatch }}
          data-selected={color === swatch}
          onClick={() => onChange(swatch)}
        />
      ))}
    </div>
  );
}

export function EmojiPicker({
  emoji,
  onChange,
  options = EMOJI,
  children,
}: {
  emoji: string;
  onChange: (emoji: string) => void;
  options?: readonly string[];
  children?: ComponentChildren;
}) {
  return (
    <div class="emoji-grid" role="radiogroup" aria-labelledby="emoji-label">
      {options.map((glyph) => (
        <button
          key={glyph}
          type="button"
          role="radio"
          aria-checked={emoji === glyph}
          class="emoji-option"
          data-selected={emoji === glyph}
          onClick={() => onChange(glyph)}
        >
          {glyph}
        </button>
      ))}
      {children}
    </div>
  );
}

export function Avatar(
  { color, emoji, size = "small" }: { color: string; emoji: string; size?: "small" | "large" },
) {
  return (
    <span
      class={`avatar avatar-${size}`}
      style={{ backgroundColor: color }}
      aria-hidden="true"
    >
      {emoji}
    </span>
  );
}

/** The name, color and emoji form. Start reuses it with its own fields above and its own errors. */
export function AddForm({
  lang,
  path,
  members,
  submitLabel,
  showTitle,
  onJoined,
  onNameTaken,
  children,
  extra = () => ({}),
  onOtherError,
}: {
  lang: Lang;
  path: string;
  members: JoinMember[];
  submitLabel: string;
  showTitle: boolean;
  onJoined: (member: JoinedMember) => void;
  onNameTaken: () => void;
  children?: ComponentChildren;
  /** Extra body fields, or null when they fail their own check. */
  extra?: () => Record<string, string> | null;
  /** True when the error was shown by the caller. */
  onOtherError?: (code: string) => boolean;
}) {
  const usedColors = new Set(members.map((m) => m.color));
  const usedEmoji = new Set(members.map((m) => m.emoji));
  const [name, setName] = useState("");
  const [color, setColor] = useState(() => firstUnused(COLORS, usedColors));
  const [emoji, setEmoji] = useState(() => firstUnused(EMOJI, usedEmoji));
  const [nameError, setNameError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [nameTaken, setNameTaken] = useState(false);
  const [saving, setSaving] = useState(false);

  function validate(): string | null {
    const trimmed = name.trim().replace(/\s+/gu, " ").normalize("NFC");
    if (trimmed.length === 0) return t(lang, "error.nameEmpty");
    if ([...trimmed].length > 24) return t(lang, "error.nameTooLong");
    return null;
  }

  async function submit(event: Event): Promise<void> {
    event.preventDefault();
    if (saving) return;
    const validationError = validate();
    setNameError(validationError);
    setFormError(null);
    setBusy(false);
    setNameTaken(false);
    const fields = extra();
    if (validationError || fields === null) return;

    setSaving(true);
    const result = await api("POST", path, {
      ...fields,
      name,
      color,
      emoji,
      language: lang,
    });
    setSaving(false);

    if (result.ok) {
      onJoined((result.data as { member: JoinedMember }).member);
      return;
    }
    if ("network" in result) {
      showToast(t(lang, "toast.offlineTitle"), t(lang, "toast.offlineLine"), "offline");
      return;
    }
    if (onOtherError?.(result.error.code)) return;
    if (result.error.code === "NAME_EMPTY") setNameError(t(lang, "error.nameEmpty"));
    else if (result.error.code === "NAME_TOO_LONG") setNameError(t(lang, "error.nameTooLong"));
    else if (result.error.code === "TOO_MANY") setFormError(t(lang, "error.tooMany"));
    else if (result.error.code === "BUSY") setBusy(true);
    else if (result.error.code === "NAME_TAKEN") {
      setNameError(t(lang, "error.nameTaken"));
      setNameTaken(true);
    } else {
      setFormError(t(lang, "error.generic"));
    }
  }

  return (
    <form class="add-form" onSubmit={submit}>
      {showTitle && (
        <>
          <div class="avatar-preview" aria-hidden="true">
            <Avatar color={color} emoji={emoji} size="large" />
          </div>
        </>
      )}

      {children}

      <div class="field">
        <label class="field-label" for="join-name">{t(lang, "join.yourName")}</label>
        <input
          id="join-name"
          class="text-input"
          type="text"
          value={name}
          autocomplete="name"
          onInput={(event) => setName((event.target as HTMLInputElement).value)}
        />
        {nameError && (
          <p class="error-text">
            {nameError}
            {nameTaken && (
              <>
                {" "}
                <button type="button" class="link-button" onClick={onNameTaken}>
                  {t(lang, "join.pickMyName")}
                </button>
              </>
            )}
          </p>
        )}
      </div>

      <div class="field">
        <span class="field-label" id="color-label">{t(lang, "join.color")}</span>
        <ColorPicker lang={lang} color={color} onChange={setColor} />
      </div>

      <div class="field">
        <span class="field-label" id="emoji-label">{t(lang, "join.emoji")}</span>
        <EmojiPicker emoji={emoji} onChange={setEmoji} />
      </div>

      {formError && <p class="error-banner">{formError}</p>}

      <button type="submit" class="primary-button" disabled={saving}>
        {submitLabel}
      </button>

      {busy && <p class="error-banner">{t(lang, "error.busy")}</p>}
    </form>
  );
}
