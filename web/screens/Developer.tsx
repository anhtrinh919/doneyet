import { useEffect, useState } from "preact/hooks";

import { startLink } from "../../src/shared/constants";
import { hm, shortDate, t, type Lang } from "../../src/shared/i18n";
import { localDate } from "../../src/time";
import { api, type ApiResult } from "../api";
import { showToast } from "../toast";
import { share } from "./Family";
import type { TodayData } from "./Today";
import { Hero } from "./Hero";

type Props = {
  data: TodayData;
  onBack: () => void;
  onNoAccess: () => void;
};

type InviteRequest = { id: number; name: string; email: string; createdAt: number };
type InviteNumbers = { sentAuto: number; sentByHand: number; limit: number };

/** Only the first family's owner reaches this: invite numbers, waiting requests, and new-family links. */
export function Developer({ data, onBack, onNoAccess }: Props) {
  const lang = data.me.language;
  const [requests, setRequests] = useState<InviteRequest[]>([]);
  const [numbers, setNumbers] = useState<InviteNumbers | null>(null);
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [making, setMaking] = useState(false);

  async function load(): Promise<void> {
    const result = await api("GET", "/api/invite-requests");
    if (result.ok && result.status === 200) {
      const body = result.data as InviteNumbers & { requests: InviteRequest[] };
      setRequests(body.requests);
      setNumbers({ sentAuto: body.sentAuto, sentByHand: body.sentByHand, limit: body.limit });
    }
  }

  useEffect(() => {
    void load();
  }, []);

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
    showToast(t(lang, "error.generic"), undefined, "error");
  }

  async function makeInvite(): Promise<void> {
    if (making) return;
    setMaking(true);
    const result = await api("POST", "/api/invites");
    setMaking(false);
    if (result.ok && result.status === 201) {
      setInviteCode((result.data as { code: string }).code);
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
      <Hero back={{ label: t(lang, "settings.title"), onClick: onBack }} title={t(lang, "settings.developerRow")} />

      {numbers !== null && (
        <div class="settings-section">
          <span class="field-label">{t(lang, "developer.numbersSection")}</span>
          <div class="dev-stats">
            {([
              [numbers.sentAuto, t(lang, "developer.sentAuto")],
              [Math.max(0, numbers.limit - numbers.sentAuto), t(lang, "developer.left", { limit: String(numbers.limit) })],
              [numbers.sentByHand, t(lang, "developer.sentByHand")],
              [requests.length, t(lang, "developer.waiting")],
            ] as const).map(([value, label]) => <div class="dev-stat" key={label}><b>{value}</b><span>{label}</span></div>)}
          </div>
        </div>
      )}

      <InviteRequests lang={lang} timeZone={data.timeZone} requests={requests} setRequests={setRequests} onSent={load} onFailure={afterFailure} />

      <div class="settings-section">
        <span class="field-label">{t(lang, "family.newFamilySection")}</span>
        {inviteCode !== null && (
          <div class="success-card">
            <div>
              <p class="settings-card-title">✓ {t(lang, "family.inviteReadyTitle")}</p>
              <p class="settings-card-line">{t(lang, "family.inviteReadyLine")}</p>
            </div>
            <div class="link-box">{startLink(inviteCode)}</div>
            <button type="button" class="primary-button family-share-button" onClick={() => void share(lang, startLink(inviteCode), t(lang, "family.inviteMessage"))}>
              {t(lang, "family.shareInvite")}
            </button>
          </div>
        )}
        <div class="settings-card family-action-card">
          <span class="settings-alert-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14" /></svg>
          </span>
          <div class="settings-card-text">
            <p class="settings-card-title">{t(lang, "family.inviteTitle")}</p>
            <p class="settings-card-line">{t(lang, "family.inviteLine")}</p>
            <button type="button" class="settings-edit-button" disabled={making} onClick={() => void makeInvite()}>
              {t(lang, "family.inviteButton")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Strangers who asked for an invite on the landing page. */
function InviteRequests({ lang, timeZone, requests, setRequests, onSent, onFailure }: {
  lang: Lang;
  timeZone: string;
  requests: InviteRequest[];
  setRequests: (update: (list: InviteRequest[]) => InviteRequest[]) => void;
  onSent: () => Promise<void>;
  onFailure: (result: ApiResult) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState<number | null>(null);

  async function remove(id: number): Promise<void> {
    const result = await api("DELETE", `/api/invite-requests/${id}`);
    if (result.ok && (result.status === 204 || result.status === 404)) {
      setRequests((list) => list.filter((request) => request.id !== id));
      return;
    }
    if (result.ok) showToast(t(lang, "error.generic"), undefined, "error");
    else await onFailure(result);
  }

  async function send(request: InviteRequest): Promise<void> {
    if (sending !== null) return;
    setSending(request.id);
    const result = await api("POST", `/api/invite-requests/${request.id}/send`);
    setSending(null);
    // 404: sent or removed already, so it no longer waits.
    if (result.ok ? result.status === 204 : "status" in result && result.status === 404) {
      setRequests((list) => list.filter((item) => item.id !== request.id));
      // The sent numbers changed too.
      void onSent();
    }
    if (result.ok && result.status === 204) {
      showToast(t(lang, "family.requestSent", { name: request.name }), undefined, "done");
      return;
    }
    // A failed email (502) or no mail set up (503) reaches here as "network", like offline: both mean try later.
    if (result.ok || "network" in result) showToast(t(lang, "family.requestSendFailed"), undefined, "error");
    else if (result.status !== 404) await onFailure(result);
  }

  if (requests.length === 0) return null;
  return <div class="settings-section invite-requests" aria-label={t(lang, "family.requestsTitle")}>
    <div class="row-card">
      <button type="button" class="row-item settings-nav-row requests-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span class="row-text">
          <span class="row-title">{t(lang, "family.requestsTitle")}</span>
          <span class="row-line">{t(lang, "family.requestsWaiting", { n: String(requests.length) })}</span>
        </span>
        <svg class="chevron requests-chevron" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && requests.map((request) => <div class="row-item request-row" key={request.id}>
        <span class="row-text">
          <span class="row-title">{request.name}</span>
          <a class="row-line request-email" href={`mailto:${encodeURIComponent(request.email)}`}>{request.email}</a>
          <span class="row-line">{shortDate(lang, localDate(request.createdAt, timeZone))} {hm(request.createdAt, timeZone)}</span>
        </span>
        <span class="request-actions">
          <button type="button" class="small-button primary" disabled={sending !== null} onClick={() => void send(request)}>{t(lang, "family.requestSend")}</button>
          <button type="button" class="settings-edit-button" disabled={sending === request.id} onClick={() => void remove(request.id)}>{t(lang, "family.requestRemove")}</button>
        </span>
      </div>)}
    </div>
  </div>;
}
