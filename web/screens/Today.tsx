import { useEffect, useRef, useState } from "preact/hooks";

import type { ChoreJson, MarkJson, MemberJson, Role } from "../../src/shared/constants";
import { dateLine, hm, repeatLine, shortDate, slotLabel, t, type Lang } from "../../src/shared/i18n";
import { msUntilWallClock } from "../../src/time";
import { alertsState, bannerKind, currentPermission, isStandalone, turnOnAlerts } from "../alerts";
import { api } from "../api";
import { platform, supportsWebPush } from "../platform";
import { showToast } from "../toast";
import { FeedSwitch, switchState, type Pending } from "./FeedSwitch";
import { canManage } from "./Chores";
import { AppMark } from "./NoAccess";

/** A family name this long or shorter fits beside the header buttons on a 375px phone, in two lines. */
const LONG_FAMILY_NAME = 12;

type NotifPermission = ReturnType<typeof currentPermission>;

export type TodayData = {
  now: number;
  date: string;
  me: { memberId: number; language: Lang; alertsOn: boolean; role: Role; canInviteFamily: boolean };
  familyName: string;
  familyKey: string;
  /** The family's IANA zone: every time shown is on its clock. */
  timeZone: string;
  ownerMemberId: number | null;
  members: MemberJson[];
  chores: ChoreJson[];
};

type Props = {
  data: TodayData;
  onWrite: (update: (data: TodayData) => TodayData) => void;
  onRefetch: () => Promise<void>;
  onNoAccess: () => void;
  onOpenHistory: () => void;
  onOpenSettings: () => void;
  onOpenInstallGuide: () => void;
  onAddChore: (all: boolean) => void;
  onEditChore: (choreId: number, all: boolean) => void;
  /** Opens on "All chores" when coming back from that view's editor. */
  all?: boolean;
};

export function todayView(chores: ChoreJson[], meId: number): { running: ChoreJson[]; skipped: ChoreJson[]; paused: ChoreJson[] } {
  const view = allView(chores, meId);
  // Someone else's skip hides the chore; only "All chores" still shows it.
  return { running: view.running, skipped: view.skipped.filter((chore) => chore.skip?.memberId === meId), paused: view.paused };
}

export function allView(chores: ChoreJson[], meId: number): { running: ChoreJson[]; notDue: ChoreJson[]; skipped: ChoreJson[]; paused: ChoreJson[] } {
  const due = chores.filter((chore) => chore.pause === null && (chore.dueToday || chore.overdue !== null));
  const running = due.filter((chore) => chore.skip === null);
  return {
    running: [...running.filter((chore) => chore.overdue !== null), ...running.filter((chore) => chore.overdue === null)],
    notDue: chores.filter((chore) => chore.pause === null && !chore.dueToday && chore.overdue === null),
    skipped: due.filter((chore) => chore.skip !== null),
    paused: chores.filter((chore) => chore.pause !== null),
  };
}

export function allDone(chore: ChoreJson): boolean {
  return chore.slots.every((slot) => slot.mark !== null);
}

export function bellLabel(lang: Lang, chore: Pick<ChoreJson, "name" | "muted">): string {
  return t(lang, chore.muted ? "today.unmuteChore" : "today.muteChore", { chore: chore.name });
}

/** Chores with 2+ times, like feeding the dog, can never be skipped. */
export function canSkip(chore: ChoreJson): boolean {
  const open = chore.overdue?.slots ?? (chore.dueToday ? chore.slots : null);
  return chore.pause === null && chore.skip === null && chore.slots.length < 2 && open !== null && !open.every((slot) => slot.mark !== null);
}

export function skipRequest(chore: Pick<ChoreJson, "id" | "skip">): { method: "PUT" | "DELETE"; path: string } {
  return { method: chore.skip ? "DELETE" : "PUT", path: `/api/chores/${chore.id}/skip` };
}

export function missedLabel(lang: Lang, missed: number): string | null {
  if (missed < 1) return null;
  return missed === 1 ? t(lang, "today.missedOnce") : t(lang, "today.missedTimes", { n: String(missed) });
}

export function skipLine(lang: Lang, memberId: number, meId: number, members: MemberJson[]): string {
  return memberId === meId ? t(lang, "today.skippedByYou") : t(lang, "today.skippedByName", { name: memberName(members, memberId) });
}

export function muteRequest(chore: Pick<ChoreJson, "id" | "muted">): { method: "PUT" | "DELETE"; path: string } {
  return {
    method: chore.muted ? "DELETE" : "PUT",
    path: `/api/members/current/muted-chores/${chore.id}`,
  };
}

type ToggleMuteOptions = {
  chore: Pick<ChoreJson, "id" | "name" | "muted">;
  lang: Lang;
  pendingRef: { current: Record<number, boolean> };
  setPending: (choreId: number, pending: boolean) => void;
  onRefetch: () => Promise<void>;
  onNoAccess: () => void;
};

export async function toggleMute({ chore, lang, pendingRef, setPending, onRefetch, onNoAccess }: ToggleMuteOptions): Promise<void> {
  if (pendingRef.current[chore.id]) return;
  pendingRef.current[chore.id] = true;
  setPending(chore.id, true);

  try {
    const request = muteRequest(chore);
    const result = await api(request.method, request.path);
    if (result.ok) {
      showToast(
        t(lang, chore.muted ? "toast.unmutedTitle" : "toast.mutedTitle"),
        t(lang, chore.muted ? "toast.unmutedLine" : "toast.mutedLine", { chore: chore.name }),
        chore.muted ? "bell" : "muted",
      );
      await onRefetch();
      return;
    }
    if ("network" in result) {
      showToast(t(lang, "toast.offlineTitle"), t(lang, "toast.offlineLine"), "offline");
      return;
    }
    if (result.status === 401) {
      onNoAccess();
      return;
    }
    if (result.error.code === "CHORE_NOT_FOUND") {
      await onRefetch();
      return;
    }
    showToast(t(lang, "error.generic"), undefined, "error");
  } finally {
    pendingRef.current[chore.id] = false;
    setPending(chore.id, false);
  }
}

type ToggleSkipOptions = Omit<ToggleMuteOptions, "chore"> & { chore: Pick<ChoreJson, "id" | "name" | "skip">; members: MemberJson[] };

export async function toggleSkip({ chore, lang, members, pendingRef, setPending, onRefetch, onNoAccess }: ToggleSkipOptions): Promise<void> {
  if (pendingRef.current[chore.id]) return;
  pendingRef.current[chore.id] = true;
  setPending(chore.id, true);

  try {
    const request = skipRequest(chore);
    const result = await api(request.method, request.path);
    if (result.ok) {
      showToast(
        t(lang, chore.skip ? "toast.unskippedTitle" : "toast.skippedTitle"),
        t(lang, chore.skip ? "toast.unskippedLine" : "toast.skippedLine", { chore: chore.name }),
        "skip",
      );
      await onRefetch();
      return;
    }
    if ("network" in result) {
      showToast(t(lang, "toast.offlineTitle"), t(lang, "toast.offlineLine"), "offline");
      return;
    }
    if (result.status === 401) {
      onNoAccess();
      return;
    }
    if (result.error.code === "ALREADY_SKIPPED") {
      const skip = (result.data as { skip: ChoreJson["skip"] }).skip;
      if (skip) showToast(t(lang, "toast.alreadySkippedTitle", { name: memberName(members, skip.memberId) }), undefined, "skip");
      await onRefetch();
      return;
    }
    if (["CHORE_NOT_FOUND", "CANNOT_SKIP", "NOT_YOUR_SKIP"].includes(result.error.code)) {
      await onRefetch();
      return;
    }
    showToast(t(lang, "error.generic"), undefined, "error");
  } finally {
    pendingRef.current[chore.id] = false;
    setPending(chore.id, false);
  }
}

export function withSlotMark(data: TodayData, date: string, slotId: number, mark: MarkJson | null): TodayData {
  return {
    ...data,
    chores: data.chores.map((chore) => {
      if (date === data.date) {
        if (!chore.slots.some((slot) => slot.id === slotId)) return chore;
        return { ...chore, slots: chore.slots.map((slot) => slot.id === slotId ? { ...slot, mark } : slot) };
      }
      if (chore.overdue?.date !== date || !chore.overdue.slots.some((slot) => slot.id === slotId)) return chore;
      return { ...chore, overdue: { ...chore.overdue, slots: chore.overdue.slots.map((slot) => slot.id === slotId ? { ...slot, mark } : slot) } };
    }),
  };
}

function member(members: MemberJson[], memberId: number): MemberJson | undefined {
  return members.find((item) => item.id === memberId);
}

function memberName(members: MemberJson[], memberId: number): string {
  return member(members, memberId)?.name ?? "";
}

export function Today({ data, onWrite, onRefetch, onNoAccess, onOpenHistory, onOpenSettings, onOpenInstallGuide, onAddChore, onEditChore, all = false }: Props) {
  const lang = data.me.language;
  const meId = data.me.memberId;
  const [permission, setPermission] = useState<NotifPermission>(currentPermission);
  const [turningOn, setTurningOn] = useState(false);
  const [showAll, setShowAll] = useState(all);
  const [pendingBySlot, setPendingBySlot] = useState<Record<number, Pending>>({});
  const [pendingByChore, setPendingByChore] = useState<Record<number, boolean>>({});
  const [shakingBySlot, setShakingBySlot] = useState<Record<number, boolean>>({});
  const dataRef = useRef(data);
  const pendingMuteRef = useRef<Record<number, boolean>>({});
  const offsetRef = useRef(data.now - Date.now());
  dataRef.current = data;
  offsetRef.current = data.now - Date.now();

  useEffect(() => {
    const untilMidnight = msUntilWallClock(Date.now() + offsetRef.current, 0, data.timeZone);
    const midnightTimer = setTimeout(() => onRefetch(), untilMidnight + 500);
    return () => clearTimeout(midnightTimer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.now, data.date]);

  function setPendingFor(slotId: number, value: Pending): void {
    setPendingBySlot((previous) => ({ ...previous, [slotId]: value }));
  }

  function shake(slotId: number): void {
    setShakingBySlot((previous) => ({ ...previous, [slotId]: true }));
    setTimeout(() => setShakingBySlot((previous) => ({ ...previous, [slotId]: false })), 300);
  }

  async function handleMute(chore: ChoreJson): Promise<void> {
    await toggleMute({
      chore,
      lang,
      pendingRef: pendingMuteRef,
      setPending: (choreId, pending) => setPendingByChore((previous) => ({ ...previous, [choreId]: pending })),
      onRefetch,
      onNoAccess,
    });
  }

  async function handleSkip(chore: ChoreJson): Promise<void> {
    await toggleSkip({
      chore,
      lang,
      members: dataRef.current.members,
      pendingRef: pendingMuteRef,
      setPending: (choreId, pending) => setPendingByChore((previous) => ({ ...previous, [choreId]: pending })),
      onRefetch,
      onNoAccess,
    });
  }

  async function startMark(date: string, slotId: number): Promise<void> {
    setPendingFor(slotId, "marking");
    const currentDate = dataRef.current.date;
    const result = await api("PUT", `/api/marks/${date}/${slotId}`);
    setPendingFor(slotId, null);
    const fresh = dataRef.current;
    if (result.ok) {
      const mark = (result.data as { mark: MarkJson }).mark;
      onWrite((d) => d.date !== currentDate ? d : withSlotMark(d, date, slotId, mark));
      return;
    }
    if ("network" in result) {
      showToast(t(lang, "toast.offlineTitle"), t(lang, "toast.offlineLine"), "offline");
      await onRefetch();
      return;
    }
    if (result.error.code === "NO_ACCESS") {
      onNoAccess();
      return;
    }
    if (result.error.code === "ALREADY_MARKED") {
      const mark = (result.data as { mark: MarkJson }).mark;
      showToast(t(lang, "toast.alreadyDoneTitle", { name: memberName(fresh.members, mark.memberId) }), t(lang, "toast.alreadyDoneLine"), "done");
      onWrite((d) => d.date !== currentDate ? d : withSlotMark(d, date, slotId, mark));
      return;
    }
    if (["SLOT_NOT_FOUND", "SLOT_REMOVED", "CHORE_DELETED", "CHORE_PAUSED", "NOT_DUE_TODAY", "DAY_OVER", "SKIPPED"].includes(result.error.code)) await onRefetch();
  }

  async function startUndo(date: string, slotId: number): Promise<void> {
    setPendingFor(slotId, "undoing");
    const currentDate = dataRef.current.date;
    const result = await api("DELETE", `/api/marks/${date}/${slotId}`);
    setPendingFor(slotId, null);
    const fresh = dataRef.current;
    if (result.ok) {
      onWrite((d) => d.date !== currentDate ? d : withSlotMark(d, date, slotId, null));
      return;
    }
    if ("network" in result) {
      showToast(t(lang, "toast.offlineTitle"), t(lang, "toast.offlineLine"), "offline");
      await onRefetch();
      return;
    }
    if (result.error.code === "NO_ACCESS") {
      onNoAccess();
      return;
    }
    if (result.error.code === "NOT_YOUR_MARK") {
      const mark = (result.data as { mark: MarkJson }).mark;
      showToast(t(lang, "toast.alreadyDoneTitle", { name: memberName(fresh.members, mark.memberId) }), t(lang, "toast.alreadyDoneLine"), "done");
      onWrite((d) => d.date !== currentDate ? d : withSlotMark(d, date, slotId, mark));
      return;
    }
    if (["SLOT_NOT_FOUND", "SLOT_REMOVED", "CHORE_DELETED", "CHORE_PAUSED", "NOT_DUE_TODAY", "DAY_OVER", "SKIPPED"].includes(result.error.code)) await onRefetch();
  }

  function openChore(chore: ChoreJson): void {
    if (canManage(dataRef.current, chore)) onEditChore(chore.id, showAll);
    else showToast(t(lang, "today.cantEdit"), undefined, "error");
  }

  /** A tap anywhere on a card opens it, except on its buttons and time rows, which keep their own job. */
  function onCardClick(event: MouseEvent, chore: ChoreJson): void {
    if (!(event.target as Element).closest("button, .slot-row")) openChore(chore);
  }

  function handleTap(date: string, slot: ChoreJson["slots"][number]): void {
    const pending = pendingBySlot[slot.id] ?? null;
    if (pending) return;
    const state = switchState(slot.mark, meId, pending);
    if (state === "theirs") shake(slot.id);
    else if (state === "mine") void startUndo(date, slot.id);
    else void startMark(date, slot.id);
  }

  const banner = bannerKind(alertsState({
    supportsPush: supportsWebPush(), permission, alertsOn: data.me.alertsOn,
    plat: platform(navigator.userAgent, navigator.maxTouchPoints, isStandalone()),
  }), permission);
  const { running, notDue, skipped, paused } = showAll ? allView(data.chores, meId) : { ...todayView(data.chores, meId), notDue: [] };
  const empty = showAll ? data.chores.length === 0 : running.length === 0;

  async function onTurnOn(): Promise<void> {
    if (turningOn) return;
    setTurningOn(true);
    const result = await turnOnAlerts();
    setPermission(currentPermission());
    setTurningOn(false);
    if (result === "on") await onRefetch();
  }

  return (
    <div class="screen today-screen">
      <header class="hero">
        <div class={[...data.familyName].length > LONG_FAMILY_NAME ? "today-header long-name" : "today-header"}>
          <span class="logo-tile" aria-hidden="true"><AppMark /></span>
          <p class="hero-family">{data.familyName}</p>
          <div class="header-buttons">
            <button type="button" class="gear-button" aria-label={t(lang, "history.title")} onClick={onOpenHistory}><HistoryIcon /></button>
            <button type="button" class="gear-button" aria-label={t(lang, "settings.title")} onClick={onOpenSettings}><GearIcon /></button>
          </div>
        </div>
        <p class="hero-date">{dateLine(lang, data.date)}</p>
        <h1 class="screen-title"><button type="button" class="title-toggle" onClick={() => setShowAll((all) => !all)}>{t(lang, showAll ? "today.allTitle" : "today.title")}<ChevronIcon /></button></h1>
      </header>
      {banner && <AlertsBanner kind={banner} lang={lang} busy={turningOn} onTurnOn={onTurnOn} onOpenInstallGuide={onOpenInstallGuide} />}
      {empty && <div class="empty-box"><span class="empty-tick" aria-hidden="true"><TickIcon /></span><p class="empty-title">{t(lang, showAll ? "chores.emptyTitle" : "today.emptyTitle")}</p><p class="empty-line">{t(lang, showAll ? "chores.emptyLine" : "today.emptyLine")}</p></div>}
      {running.map((chore) => <ChoreCard key={chore.id} chore={chore.overdue ? { ...chore, slots: chore.overdue.slots } : chore} date={chore.overdue?.date ?? data.date} lang={lang} meId={meId} members={data.members} pendingBySlot={pendingBySlot} pendingMute={pendingByChore[chore.id] ?? false} shakingBySlot={shakingBySlot} skippable={canSkip(chore)} timeZone={data.timeZone} onOpen={openChore} onCard={onCardClick} onMute={handleMute} onSkip={handleSkip} onTap={handleTap} />)}
      {notDue.map((chore) => <NotDueChoreCard key={chore.id} chore={chore} lang={lang} onOpen={openChore} onCard={onCardClick} pendingMute={pendingByChore[chore.id] ?? false} onMute={handleMute} />)}
      {skipped.map((chore) => <SkippedChoreCard key={chore.id} chore={chore} lang={lang} onOpen={openChore} onCard={onCardClick} meId={meId} members={data.members} pendingMute={pendingByChore[chore.id] ?? false} onMute={handleMute} onSkip={handleSkip} />)}
      {paused.map((chore) => <PausedChoreCard key={chore.id} chore={chore} lang={lang} onOpen={openChore} onCard={onCardClick} pendingMute={pendingByChore[chore.id] ?? false} onMute={handleMute} />)}
      <button type="button" class="add-fab" aria-label={t(lang, "chores.add")} onClick={() => onAddChore(showAll)}><PlusIcon /></button>
    </div>
  );
}

type OpenProps = { onOpen: (chore: ChoreJson) => void; onCard: (event: MouseEvent, chore: ChoreJson) => void };

function ChoreCard({ chore, date, lang, meId, members, pendingBySlot, pendingMute, shakingBySlot, skippable, timeZone, onOpen, onCard, onMute, onSkip, onTap }: OpenProps & {
  chore: ChoreJson; date: string; lang: Lang; meId: number; members: MemberJson[]; timeZone: string;
  pendingBySlot: Record<number, Pending>; shakingBySlot: Record<number, boolean>;
  pendingMute: boolean; skippable: boolean; onMute: (chore: ChoreJson) => Promise<void>; onSkip: (chore: ChoreJson) => Promise<void>;
  onTap: (date: string, slot: ChoreJson["slots"][number]) => void;
}) {
  return <section class={`chore-card${allDone(chore) ? " all-done" : ""}`} onClick={(event) => onCard(event, chore)}>
    <ChoreHead chore={chore} lang={lang} pendingMute={pendingMute} onOpen={onOpen} onMute={onMute} onSkip={skippable ? onSkip : undefined} />
    {chore.overdue && !allDone(chore) && <p class="days-late">{t(lang, chore.overdue.days === 1 ? "today.dayLate" : "today.daysLate", { n: String(chore.overdue.days) })}</p>}
    {!allDone(chore) && chore.missed > 0 && <p class="days-late">{missedLabel(lang, chore.missed)}</p>}
    {chore.slots.map((slot) => {
      const pending = pendingBySlot[slot.id] ?? null;
      const state = switchState(slot.mark, meId, pending);
      const done = state === "mine" || state === "theirs";
      return <div class={`slot-row${done ? " done" : ""}`} key={slot.id} onClick={() => onTap(date, slot)}>
        <div class="slot-text">
          <p class="slot-time">{slotLabel(lang, slot.time)}</p>
          {state === "off" && <p class="slot-status">{t(lang, "today.notDone")}</p>}
          {(state === "saving" || state === "undoing") && <p class="slot-status">{t(lang, "today.saving")}</p>}
          {state === "mine" && slot.mark && <><p class="slot-status"><span>{t(lang, "today.doneByYou")} {t(lang, "today.atTime", { time: hm(slot.mark.markedAt, timeZone) })}</span></p><p class="slot-undo">{t(lang, "today.flipBackToUndo")}</p></>}
          {state === "theirs" && slot.mark && <p class="slot-status"><span>{t(lang, "today.doneByName", { name: memberName(members, slot.mark.memberId) })} {t(lang, "today.atTime", { time: hm(slot.mark.markedAt, timeZone) })}</span></p>}
        </div>
        <FeedSwitch label={`${chore.name} ${slotLabel(lang, slot.time)}`} state={state} shaking={shakingBySlot[slot.id] ?? false} />
      </div>;
    })}
  </section>;
}

function ChoreHead({ chore, lang, pendingMute, onOpen, onMute, onSkip }: { chore: ChoreJson; lang: Lang; pendingMute: boolean; onOpen: OpenProps["onOpen"]; onMute: (chore: ChoreJson) => Promise<void>; onSkip?: (chore: ChoreJson) => Promise<void> }) {
  const repeat = repeatLine(lang, chore.schedule);
  return <div class="chore-head"><span class="chore-emoji" aria-hidden="true">{chore.emoji}</span><div><p class="chore-name"><button type="button" class="chore-name-button" aria-label={t(lang, "today.editChore", { chore: chore.name })} onClick={() => onOpen(chore)}>{chore.name}</button>{chore.private && <span class="private-mark" role="img" aria-label={t(lang, "today.private")}>🔒</span>}</p>{repeat && <p class="chore-repeat">{repeat}</p>}{chore.note && <p class="chore-note">{chore.note}</p>}</div>{onSkip && <button type="button" class="skip-button" aria-label={t(lang, "today.skipChore", { chore: chore.name })} disabled={pendingMute} onClick={() => void onSkip(chore)}><SkipIcon /></button>}<button type="button" class={`bell-button${chore.muted ? " muted" : ""}`} aria-label={bellLabel(lang, chore)} disabled={pendingMute} onClick={() => void onMute(chore)}>{chore.muted ? <BellOffIcon /> : <BellOnIcon />}</button></div>;
}

function PausedChoreCard({ chore, lang, onOpen, onCard, pendingMute, onMute }: { chore: ChoreJson; lang: Lang; pendingMute: boolean; onMute: (chore: ChoreJson) => Promise<void> } & OpenProps) {
  return <section class="chore-card paused" onClick={(event) => onCard(event, chore)}><ChoreHead chore={chore} lang={lang} pendingMute={pendingMute} onOpen={onOpen} onMute={onMute} /><p class="paused-line">{chore.pause?.until ? t(lang, "today.pausedUntil", { date: shortDate(lang, chore.pause.until) }) : t(lang, "today.paused")}</p></section>;
}

function SkippedChoreCard({ chore, lang, onOpen, onCard, meId, members, pendingMute, onMute, onSkip }: { chore: ChoreJson; lang: Lang; meId: number; members: MemberJson[]; pendingMute: boolean; onMute: (chore: ChoreJson) => Promise<void>; onSkip: (chore: ChoreJson) => Promise<void> } & OpenProps) {
  const mine = chore.skip?.memberId === meId;
  return <section class="chore-card paused" onClick={(event) => onCard(event, chore)}><ChoreHead chore={chore} lang={lang} pendingMute={pendingMute} onOpen={onOpen} onMute={onMute} /><div class="skipped-row"><p class="paused-line">{chore.skip && skipLine(lang, chore.skip.memberId, meId, members)}</p>{mine && <button type="button" class="small-button" disabled={pendingMute} onClick={() => void onSkip(chore)}>{t(lang, "today.undoSkip")}</button>}</div></section>;
}

function NotDueChoreCard({ chore, lang, onOpen, onCard, pendingMute, onMute }: { chore: ChoreJson; lang: Lang; pendingMute: boolean; onMute: (chore: ChoreJson) => Promise<void> } & OpenProps) {
  return <section class="chore-card paused" onClick={(event) => onCard(event, chore)}><ChoreHead chore={chore} lang={lang} pendingMute={pendingMute} onOpen={onOpen} onMute={onMute} /><p class="paused-line">{chore.slots.map((slot) => slotLabel(lang, slot.time)).join(", ")} · {t(lang, "today.notDueToday")}</p></section>;
}

function AlertsBanner({ kind, lang, busy, onTurnOn, onOpenInstallGuide }: { kind: "turn-on" | "install-first"; lang: Lang; busy: boolean; onTurnOn: () => void; onOpenInstallGuide: () => void }) {
  const title = kind === "turn-on" ? t(lang, "banner.alertsOffTitle") : t(lang, "banner.installFirstTitle");
  const line = kind === "turn-on" ? t(lang, "banner.alertsOffLine") : t(lang, "banner.installFirstLine");
  const buttonLabel = kind === "turn-on" ? t(lang, "banner.turnOn") : t(lang, "banner.howToInstall");
  return <div class="alerts-banner" role="status"><div class="alerts-banner-text"><p class="alerts-banner-title">{title}</p><p class="alerts-banner-line">{line}</p></div><button type="button" class="alerts-banner-button" disabled={busy} onClick={kind === "turn-on" ? onTurnOn : onOpenInstallGuide}>{buttonLabel}</button></div>;
}

function BellOnIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z" /><path d="M10 20a2.2 2.2 0 0 0 4 0" /></svg>;
}

function BellOffIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5" /><path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /><path d="m2 2 20 20" /></svg>;
}

function SkipIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 6l7 6-7 6zM13 6l7 6-7 6z" /></svg>;
}

function PlusIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>;
}

function ChevronIcon() {
  return <svg class="title-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>;
}

function TickIcon() {
  return <svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="#2F7D5B" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4 5L19 7" /></svg>;
}

function HistoryIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="#1F1B16" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>;
}

function GearIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="#1F1B16" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></svg>;
}
