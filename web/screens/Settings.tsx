import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

import { familyLink } from "../../src/shared/constants";
import { shortDate, t, type Lang } from "../../src/shared/i18n";
import { api } from "../api";
import { alertsState, currentPermission, isStandalone, turnOnAlerts, type NotifPermission } from "../alerts";
import { platform, shareLink, supportsWebPush } from "../platform";
import { showToast } from "../toast";
import { Avatar, ColorPicker, EmojiPicker, type JoinMember } from "./Join";
import { toggleMute, type TodayData } from "./Today";
import { ChevronRight, Hero } from "./Hero";

/** Replaces one member's public fields everywhere they appear in `data`
 * (the members list) and, if it is the caller's own member, their language
 * too — the same shape PATCH /api/members/:id returns. */
function applyMemberUpdate(
  data: TodayData,
  member: { id: number; name: string; color: string; emoji: string; language: Lang },
): TodayData {
  const members = data.members.map((existing) => (
    existing.id === member.id
      ? { ...existing, name: member.name, color: member.color, emoji: member.emoji }
      : existing
  ));
  const me = member.id === data.me.memberId ? { ...data.me, language: member.language } : data.me;
  return { ...data, members, me };
}

function me(data: TodayData): JoinMember {
  return data.members.find((m) => m.id === data.me.memberId)
    ?? { id: data.me.memberId, name: "", color: "#E3DAD0", emoji: "🌿" };
}

export function manageCounts(data: TodayData): { people: number; chores: number } {
  return {
    people: data.members.filter((member) => !member.removed).length,
    chores: data.chores.length,
  };
}

type SettingsProps = {
  data: TodayData;
  onWrite: (update: (data: TodayData) => TodayData) => void;
  onRefetch: () => Promise<void>;
  onNoAccess: () => void;
  onBack: () => void;
  onEdit: () => void;
  onOpenFamily: () => void;
  onOpenChores: () => void;
  onOpenDeveloper: () => void;
  onOpenInstallGuide: () => void;
};

export function Settings({ data, onWrite, onRefetch, onNoAccess, onBack, onEdit, onOpenFamily, onOpenChores, onOpenDeveloper, onOpenInstallGuide }: SettingsProps) {
  const lang = data.me.language;
  const you = me(data);
  const counts = manageCounts(data);

  const [permission, setPermission] = useState<NotifPermission>(currentPermission);
  const [turningOn, setTurningOn] = useState(false);
  const [choresOpen, setChoresOpen] = useState(false);
  const [changingLanguage, setChangingLanguage] = useState(false);
  const [pendingChoreIds, setPendingChoreIds] = useState<Record<number, boolean>>({});
  const pendingMuteRef = useRef<Record<number, boolean>>({});
  const [waiting, setWaiting] = useState<number | null>(null);

  useEffect(() => {
    if (!data.me.canInviteFamily) return;
    void api("GET", "/api/invite-requests").then((result) => {
      if (result.ok && result.status === 200) setWaiting((result.data as { requests: unknown[] }).requests.length);
    });
  }, [data.me.canInviteFamily]);

  const plat = platform(navigator.userAgent, navigator.maxTouchPoints, isStandalone());
  const alertState = alertsState({
    supportsPush: supportsWebPush(),
    permission,
    alertsOn: data.me.alertsOn,
    plat,
  });

  async function changeLanguage(next: Lang): Promise<void> {
    if (changingLanguage || next === lang) return;
    setChangingLanguage(true);
    const result = await api("PATCH", `/api/members/${data.me.memberId}`, { language: next });
    setChangingLanguage(false);
    if (result.ok) {
      const updated = (result.data as { member: Parameters<typeof applyMemberUpdate>[1] }).member;
      onWrite((d) => applyMemberUpdate(d, updated));
      return;
    }
    if ("network" in result) {
      showToast(t(lang, "toast.offlineTitle"), t(lang, "toast.offlineLine"), "offline");
      return;
    }
    if (result.error.code === "NO_ACCESS") {
      onNoAccess();
    }
  }

  async function onTurnOn(): Promise<void> {
    if (turningOn) return;
    setTurningOn(true);
    const result = await turnOnAlerts();
    setPermission(currentPermission());
    setTurningOn(false);
    if (result === "on") {
      await onRefetch();
    }
  }

  async function onShareLink(): Promise<void> {
    const result = await shareLink(familyLink(data.familyKey), t(lang, "settings.shareMessage"));
    if (result === "copied") showToast(t(lang, "inAppBrowser.linkCopied"), undefined, "link");
    if (result === "failed") showToast(t(lang, "error.generic"), undefined, "error");
  }

  async function toggleChoreAlerts(chore: TodayData["chores"][number]): Promise<void> {
    await toggleMute({
      chore,
      lang,
      pendingRef: pendingMuteRef,
      setPending: (choreId, pending) => setPendingChoreIds((previous) => ({ ...previous, [choreId]: pending })),
      onRefetch,
      onNoAccess,
    });
  }

  return (
    <div class="screen">
      <Hero back={{ label: t(lang, "today.title"), onClick: onBack }} title={t(lang, "settings.title")} />

      <div class="settings-section">
        <span class="field-label">{t(lang, "settings.you")}</span>
        <div class="settings-card">
          <Avatar color={you.color} emoji={you.emoji} />
          <div class="settings-card-text">
            <p class="settings-card-title">{you.name}</p>
            <p class="settings-card-line">{t(lang, "settings.nameColorEmoji")}</p>
          </div>
          <button type="button" class="settings-edit-button" onClick={onEdit}>
            {t(lang, "settings.edit")}
          </button>
        </div>
      </div>

      <div class="settings-section">
        <span class="field-label">{t(lang, "settings.inviteSection")}</span>
        <button type="button" class="settings-card settings-action-card" onClick={() => void onShareLink()}>
          <span class="settings-card-text">
            <span class="settings-card-title">{t(lang, "settings.shareLink")}</span>
            <span class="settings-card-line">{t(lang, "settings.shareLinkLine")}</span>
          </span>
          <span class="settings-share-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 13v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6" />
              <path d="M16 7l-4-4-4 4" />
              <path d="M12 3v12" />
            </svg>
          </span>
        </button>
      </div>

      <div class="settings-section">
        <span class="field-label">{t(lang, "settings.manageSection")}</span>
        <div class="row-card">
          {data.me.role === "manager" && <button type="button" class="row-item settings-nav-row" onClick={onOpenFamily}>
            <span class="row-text">
              <span class="row-title">{t(lang, "settings.familyRow")}</span>
              <span class="row-line">{t(lang, counts.people === 1 ? "settings.familyRowLineOne" : "settings.familyRowLine", { n: String(counts.people) })}</span>
            </span>
            <ChevronRight />
          </button>}
          <button type="button" class="row-item settings-nav-row" onClick={onOpenChores}>
            <span class="row-text">
              <span class="row-title">{t(lang, "settings.choresRow")}</span>
              <span class="row-line">{t(lang, counts.chores === 1 ? "settings.choresRowLineOne" : "settings.choresRowLine", { n: String(counts.chores) })}</span>
            </span>
            <ChevronRight />
          </button>
          {data.me.canInviteFamily && <button type="button" class="row-item settings-nav-row" onClick={onOpenDeveloper}>
            <span class="row-text">
              <span class="row-title">{t(lang, "settings.developerRow")}</span>
              {waiting !== null && <span class="row-line">{t(lang, waiting === 0 ? "settings.developerRowLineNone" : waiting === 1 ? "settings.developerRowLineOne" : "settings.developerRowLine", { n: String(waiting) })}</span>}
            </span>
            <ChevronRight />
          </button>}
        </div>
      </div>

      <div class="settings-section">
        <span class="field-label">{t(lang, "settings.languageSection")}</span>
        <div class="lang-switch">
          <button
            type="button"
            class="lang-option"
            data-selected={lang === "vi"}
            disabled={changingLanguage}
            onClick={() => changeLanguage("vi")}
          >
            {lang === "vi" && <CheckMark />}{t(lang, "settings.tiengViet")}
          </button>
          <button
            type="button"
            class="lang-option"
            data-selected={lang === "en"}
            disabled={changingLanguage}
            onClick={() => changeLanguage("en")}
          >
            {lang === "en" && <CheckMark />}{t(lang, "settings.english")}
          </button>
        </div>
      </div>

      <div class="settings-section">
        <span class="field-label">{t(lang, "settings.alerts")}</span>
        <div class="row-card alerts-card">
          <AlertsRow
            lang={lang}
            state={alertState}
            busy={turningOn}
            onTurnOn={onTurnOn}
            onOpenInstallGuide={onOpenInstallGuide}
          />
          {data.chores.length > 0 && (
            <button type="button" class="row-item settings-nav-row requests-toggle" aria-expanded={choresOpen} onClick={() => setChoresOpen((value) => !value)}>
              <span class="row-text">
                <span class="row-title">{t(lang, "settings.choreAlerts")}</span>
                <span class="row-line">{t(lang, "settings.choreAlertsOn", { on: String(data.chores.filter((chore) => !chore.muted).length), n: String(data.chores.length) })}</span>
              </span>
              <svg class="chevron requests-chevron" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
            </button>
          )}
          {choresOpen && data.chores.map((chore) => {
            const paused = chore.pause !== null;
            return (
            <div class={`row-item${paused ? " muted" : ""}`} key={chore.id}>
              <div class="row-text">
                <p class="alerts-chore-name">{chore.name}</p>
                {paused && (
                  <span class="paused-badge">
                    {chore.pause?.until
                      ? t(lang, "today.pausedUntil", { date: shortDate(lang, chore.pause.until) })
                      : t(lang, "today.paused")}
                  </span>
                )}
              </div>
              <button
                type="button"
                role="switch"
                class="alert-switch"
                aria-checked={!chore.muted}
                aria-label={t(lang, "settings.alertsForChore", { chore: chore.name })}
                disabled={pendingChoreIds[chore.id]}
                onClick={() => void toggleChoreAlerts(chore)}
              />
            </div>
            );
          })}
        </div>
      </div>
      <a class="ask-what" href="/?landing">{t(lang, "ask.what")}</a>
    </div>
  );
}

function AlertsRow({
  lang,
  state,
  busy,
  onTurnOn,
  onOpenInstallGuide,
}: {
  lang: Lang;
  state: ReturnType<typeof alertsState>;
  busy: boolean;
  onTurnOn: () => void;
  onOpenInstallGuide: () => void;
}) {
  const on = state === "on";
  const title = on ? t(lang, "settings.alertsOnTitle") : t(lang, "settings.alertsOffTitle");
  let line: string;
  let button: { label: string; onClick: () => void } | null = null;
  if (on) {
    line = t(lang, "settings.alertsOnLine");
  } else if (state === "off-can-ask") {
    line = t(lang, "settings.alertsOffLine");
    button = { label: t(lang, "banner.turnOn"), onClick: onTurnOn };
  } else if (state === "off-install-first") {
    line = t(lang, "settings.alertsOffLine");
    button = { label: t(lang, "banner.howToInstall"), onClick: onOpenInstallGuide };
  } else if (state === "off-denied") {
    line = t(lang, "settings.alertsDeniedLine");
  } else {
    line = t(lang, "settings.alertsUnsupportedLine");
  }

  return (
    <div class="alerts-status">
      <span class={`settings-alert-icon${on ? " settings-alert-icon-on" : ""}`} aria-hidden="true">
        <BellIcon on={on} />
      </span>
      <div class="settings-card-text">
        <p class="settings-card-title">{title}</p>
        <p class="settings-card-line">{line}</p>
      </div>
      {button && (
        <button type="button" class="alerts-banner-button" disabled={busy} onClick={button.onClick}>
          {button.label}
        </button>
      )}
    </div>
  );
}

function CheckMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
  );
}

function BellIcon({ on }: { on: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}

type EditYouProps = {
  data: TodayData;
  onNoAccess: () => void;
  onBack: () => void;
  onWrite: (update: (data: TodayData) => TodayData) => void;
};

function cleanName(raw: string): string {
  return raw.trim().replace(/\s+/gu, " ").normalize("NFC");
}

export function EditYou({ data, onNoAccess, onBack, onWrite }: EditYouProps) {
  const lang = data.me.language;
  const original = me(data);
  const [name, setName] = useState(original.name);
  const [color, setColor] = useState(original.color);
  const [emoji, setEmoji] = useState(original.emoji);
  const [nameError, setNameError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const mounted = useRef(false);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function save(event: Event): Promise<void> {
    event.preventDefault();
    if (saving) return;

    const trimmed = cleanName(name);
    const changes: Record<string, string> = {};
    if (trimmed !== original.name) changes.name = trimmed;
    if (color !== original.color) changes.color = color;
    if (emoji !== original.emoji) changes.emoji = emoji;

    if (Object.keys(changes).length === 0) {
      onBack();
      return;
    }

    if (changes.name !== undefined) {
      if (trimmed.length === 0) {
        setNameError(t(lang, "error.nameEmpty"));
        return;
      }
      if ([...trimmed].length > 24) {
        setNameError(t(lang, "error.nameTooLong"));
        return;
      }
    }
    setNameError(null);
    setFormError(null);

    setSaving(true);
    const result = await api("PATCH", `/api/members/${data.me.memberId}`, changes);
    setSaving(false);

    if (result.ok) {
      const updated = (result.data as { member: Parameters<typeof applyMemberUpdate>[1] }).member;
      onWrite((d) => applyMemberUpdate(d, updated));
      if (mounted.current) onBack();
      return;
    }
    if ("network" in result) {
      showToast(t(lang, "toast.offlineTitle"), t(lang, "toast.offlineLine"), "offline");
      return;
    }
    if (result.error.code === "NO_ACCESS") {
      onNoAccess();
      return;
    }
    if (result.error.code === "NAME_EMPTY") setNameError(t(lang, "error.nameEmpty"));
    else if (result.error.code === "NAME_TOO_LONG") setNameError(t(lang, "error.nameTooLong"));
    else if (result.error.code === "NAME_TAKEN") setNameError(t(lang, "error.nameTaken"));
    else setFormError(t(lang, "error.generic"));
  }

  return (
    <div class="screen">
      <Hero back={{ label: t(lang, "settings.title"), onClick: onBack }} title={t(lang, "settings.editYouTitle")} />
      <form class="add-form" onSubmit={save}>
        <div class="avatar-preview" aria-hidden="true">
          <Avatar color={color} emoji={emoji} size="large" />
        </div>

        <div class="field">
          <label class="field-label" for="edit-name">{t(lang, "join.yourName")}</label>
          <input
            id="edit-name"
            class="text-input"
            type="text"
            value={name}
            autocomplete="name"
            onInput={(event) => setName((event.target as HTMLInputElement).value)}
          />
          {nameError && <p class="error-text">{nameError}</p>}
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
          {t(lang, "settings.save")}
        </button>
      </form>
    </div>
  );
}
