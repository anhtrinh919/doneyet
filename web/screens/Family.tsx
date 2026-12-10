import { useState } from "preact/hooks";

import type { MemberJson, Role } from "../../src/shared/constants";
import { familyLink } from "../../src/shared/constants";
import { t, type Lang } from "../../src/shared/i18n";
import { api, type ApiResult } from "../api";
import { shareLink } from "../platform";
import { showToast } from "../toast";
import { Avatar } from "./Join";
import { Sheet } from "./Sheet";
import type { TodayData } from "./Today";
import { Hero } from "./Hero";

type MemberAction = "makeManager" | "removeManager" | "remove";

type Props = {
  data: TodayData;
  onBack: () => void;
  onRefetch: () => Promise<void>;
  onNoAccess: () => void;
  onManagerDenied: () => void;
};

export function memberActions(target: MemberJson, meId: number, ownerMemberId: number | null): MemberAction[] {
  if (target.id === meId || target.id === ownerMemberId) return [];
  return target.role === "manager" ? ["removeManager", "remove"] : ["makeManager", "remove"];
}

export function showAlertsOffNote(members: MemberJson[]): boolean {
  return members.some((member) => member.alertsOff);
}

export async function share(lang: Lang, url: string, message: string): Promise<void> {
  const result = await shareLink(url, message);
  if (result === "copied") showToast(t(lang, "inAppBrowser.linkCopied"), undefined, "link");
  if (result === "failed") showToast(t(lang, "error.generic"), undefined, "error");
}

export function Family({ data, onBack, onRefetch, onNoAccess, onManagerDenied }: Props) {
  const lang = data.me.language;
  const meId = data.me.memberId;
  const members = data.members.filter((member) => !member.removed);
  const [selected, setSelected] = useState<MemberJson | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<MemberJson | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [newFamilyKey, setNewFamilyKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function afterFailure(result: ApiResult): Promise<void> {
    if (result.ok) return;
    if ("network" in result) {
      showToast(t(lang, "toast.offlineTitle"), t(lang, "toast.offlineLine"), "offline");
      return;
    }
    if (result.status === 401) {
      onNoAccess();
      return;
    }
    if (result.error.code === "NOT_MANAGER") {
      await onRefetch();
      onManagerDenied();
      return;
    }
    showToast(t(lang, "error.generic"), undefined, "error");
  }

  async function setRole(member: MemberJson, role: Role): Promise<void> {
    if (saving) return;
    setSaving(true);
    const result = await api("PATCH", `/api/members/${member.id}`, { role });
    setSaving(false);
    if (result.ok) {
      setSelected(null);
      await onRefetch();
      return;
    }
    await afterFailure(result);
  }

  async function remove(member: MemberJson): Promise<void> {
    if (saving) return;
    setSaving(true);
    const result = await api("DELETE", `/api/members/${member.id}`);
    setSaving(false);
    if (result.ok) {
      setConfirmRemove(null);
      setSelected(null);
      await onRefetch();
      return;
    }
    await afterFailure(result);
  }

  async function resetLink(): Promise<void> {
    if (saving) return;
    setSaving(true);
    const result = await api("POST", "/api/families/current/link");
    setSaving(false);
    if (result.ok && result.status === 201) {
      const body = result.data as { familyKey: string };
      setConfirmReset(false);
      setNewFamilyKey(body.familyKey);
      await onRefetch();
      return;
    }
    if (result.ok) {
      showToast(t(lang, "error.generic"), undefined, "error");
      return;
    }
    await afterFailure(result);
  }

  return (
    <div class="screen">
      <Hero
        back={{ label: t(lang, "settings.title"), onClick: onBack }}
        title={t(lang, "settings.familyRow")}
        sub={t(lang, members.length === 1 ? "family.countOne" : "family.count", { n: String(members.length) })}
      />

      <div class="row-card family-members">
        {members.map((member) => {
          const actions = memberActions(member, meId, data.ownerMemberId);
          return (
            <div class="row-item" key={member.id}>
              <Avatar color={member.color} emoji={member.emoji} />
              <div class="row-text">
                <p class="row-title">
                  {member.name}
                  {member.alertsOff && <span class="alerts-off-mark" role="img" aria-label={t(lang, "family.alertsOff")} title={t(lang, "family.alertsOff")}>🔕</span>}
                  {member.id === meId && <span class="you-mark">· {t(lang, "settings.you")}</span>}
                </p>
                {(member.id === data.ownerMemberId || member.role === "manager") && (
                  <div class="badges">
                    {member.id === data.ownerMemberId && <span class="badge owner">{t(lang, "family.owner")}</span>}
                    {member.role === "manager" && <span class="badge manager">{t(lang, "family.manager")}</span>}
                  </div>
                )}
              </div>
              {actions.length > 0 && (
                <button type="button" class="more-button" aria-label={t(lang, "family.actionsFor", { name: member.name })} onClick={() => setSelected(member)}>
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2.2" /><circle cx="12" cy="12" r="2.2" /><circle cx="19" cy="12" r="2.2" /></svg>
                </button>
              )}
            </div>
          );
        })}
      </div>
      {showAlertsOffNote(members) && <p class="family-note">{t(lang, "family.alertsOffNote")}</p>}

      <div class="settings-section">
        <span class="field-label">{t(lang, "family.linkSection")}</span>
        {newFamilyKey !== null && (
          <div class="success-card">
            <div>
              <p class="settings-card-title">✓ {t(lang, "family.newLinkTitle")}</p>
              <p class="settings-card-line">{t(lang, "family.newLinkLine")}</p>
            </div>
            <div class="link-box">{familyLink(newFamilyKey)}</div>
            <button type="button" class="primary-button family-share-button" onClick={() => void share(lang, familyLink(newFamilyKey), t(lang, "settings.shareMessage"))}>
              {t(lang, "family.shareNewLink")}
            </button>
          </div>
        )}
        <div class="settings-card family-action-card">
          <span class="settings-alert-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" /><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" /></svg>
          </span>
          <div class="settings-card-text">
            <p class="settings-card-title">{t(lang, "family.resetTitle")}</p>
            <p class="settings-card-line">{t(lang, "family.resetLine")}</p>
            <button type="button" class="settings-edit-button" disabled={saving} onClick={() => setConfirmReset(true)}>
              {t(lang, "family.resetButton")}
            </button>
          </div>
        </div>
      </div>



      {selected !== null && <MemberSheet member={selected} actions={memberActions(selected, meId, data.ownerMemberId)} lang={lang} saving={saving} onClose={() => setSelected(null)} onRole={setRole} onRemove={() => { setSelected(null); setConfirmRemove(selected); }} />}
      {confirmRemove !== null && <RemoveSheet member={confirmRemove} lang={lang} saving={saving} onClose={() => setConfirmRemove(null)} onRemove={remove} />}
      {confirmReset && <ResetSheet lang={lang} saving={saving} onClose={() => setConfirmReset(false)} onReset={resetLink} />}
    </div>
  );
}

function MemberSheet({ member, actions, lang, saving, onClose, onRole, onRemove }: { member: MemberJson; actions: MemberAction[]; lang: TodayData["me"]["language"]; saving: boolean; onClose: () => void; onRole: (member: MemberJson, role: Role) => Promise<void>; onRemove: () => void }) {
  return <Sheet onClose={onClose}>
    <div class="sheet-member">
      <Avatar color={member.color} emoji={member.emoji} />
      <div><p class="sheet-title">{member.name}</p>{member.role === "manager" && <div class="badges"><span class="badge manager">{t(lang, "family.manager")}</span></div>}</div>
    </div>
    <div class="row-card sheet-actions">
      {actions.includes("makeManager") && <button type="button" class="action-row" disabled={saving} onClick={() => void onRole(member, "manager")}><span class="row-icon" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M4 18h16M5 15l-1.5-8 5 4L12 5l3.5 6 5-4L19 15z" /></svg></span><span class="row-text"><span class="row-title">{t(lang, "family.makeManager")}</span><span class="row-line">{t(lang, "family.makeManagerLine")}</span></span></button>}
      {actions.includes("removeManager") && <button type="button" class="action-row" disabled={saving} onClick={() => void onRole(member, "member")}><span class="row-icon" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M4 18h16M5 15l-1.5-8 5 4L12 5l3.5 6 5-4L19 15z" /></svg></span><span class="row-text"><span class="row-title">{t(lang, "family.removeManager")}</span><span class="row-line">{t(lang, "family.removeManagerLine")}</span></span></button>}
      {actions.includes("remove") && <button type="button" class="action-row danger" disabled={saving} onClick={onRemove}><span class="row-icon" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg></span><span class="row-text"><span class="row-title">{t(lang, "family.remove")}</span><span class="row-line">{t(lang, "family.removeLine")}</span></span></button>}
    </div>
    <button type="button" class="install-guide-dismiss" disabled={saving} onClick={onClose}>{t(lang, "family.cancel")}</button>
  </Sheet>;
}

function RemoveSheet({ member, lang, saving, onClose, onRemove }: { member: MemberJson; lang: TodayData["me"]["language"]; saving: boolean; onClose: () => void; onRemove: (member: MemberJson) => Promise<void> }) {
  return <Sheet onClose={onClose}>
    <p class="sheet-title">{t(lang, "family.confirmRemoveTitle", { name: member.name })}</p>
    <p class="sheet-line">{t(lang, "family.confirmRemoveLine", { name: member.name })}</p>
    <button type="button" class="primary-button danger-button" disabled={saving} onClick={() => void onRemove(member)}>{t(lang, "family.confirmRemoveButton", { name: member.name })}</button>
    <button type="button" class="install-guide-dismiss tight" disabled={saving} onClick={onClose}>{t(lang, "family.cancel")}</button>
  </Sheet>;
}

function ResetSheet({ lang, saving, onClose, onReset }: { lang: TodayData["me"]["language"]; saving: boolean; onClose: () => void; onReset: () => Promise<void> }) {
  return <Sheet onClose={onClose}>
    <p class="sheet-title">{t(lang, "family.confirmResetTitle")}</p>
    <p class="sheet-line">{t(lang, "family.confirmResetLine")}</p>
    <button type="button" class="primary-button danger-button" disabled={saving} onClick={() => void onReset()}>{t(lang, "family.confirmResetButton")}</button>
    <button type="button" class="install-guide-dismiss tight" disabled={saving} onClick={onClose}>{t(lang, "family.cancel")}</button>
  </Sheet>;
}
