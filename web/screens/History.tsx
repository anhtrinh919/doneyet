import { useEffect, useRef, useState } from "preact/hooks";

import type {
  HistoryChoreJson,
  HistoryDayJson,
  HistoryJson,
  HistoryOutcomeJson,
  MemberJson,
} from "../../src/shared/constants";
import { dateLine, hm, shortDate, slotLabel, t, type Lang } from "../../src/shared/i18n";
import { addDays, localDate } from "../../src/time";
import { api } from "../api";
import { skipLine, type TodayData } from "./Today";
import { Hero } from "./Hero";

// ---------- pure helpers (tests/history-screen.test.ts) ----------

/** "Yesterday" for the one date that is, otherwise the usual date line. */
export function dayHeading(lang: Lang, date: string, today: string): string {
  return date === addDays(today, -1) ? t(lang, "history.yesterday") : dateLine(lang, date);
}

export type OutcomeView =
  | { kind: "done"; memberId: number; name: string; time: string }
  | { kind: "skipped"; label: string }
  | { kind: "paused" }
  | { kind: "notDone" };

/** The outcome a row shows: who (or "You") and when. */
export function outcomeView(lang: Lang, outcome: HistoryOutcomeJson, members: MemberJson[], meId: number, timeZone: string, date?: string): OutcomeView {
  if (outcome.kind === "skipped") return { kind: "skipped", label: skipLine(lang, outcome.memberId, meId, members) };
  if (outcome.kind !== "done") return outcome;
  const name = outcome.memberId === meId
    ? t(lang, "settings.you")
    : members.find((member) => member.id === outcome.memberId)?.name ?? "";
  const markedDate = localDate(outcome.markedAt, timeZone);
  const time = date !== undefined && markedDate !== date
    ? `${hm(outcome.markedAt, timeZone)}, ${shortDate(lang, markedDate)}`
    : hm(outcome.markedAt, timeZone);
  return { kind: "done", memberId: outcome.memberId, name, time };
}

export type HistoryChip = { choreId: number | null; label: string; emoji: string | null };

/** "All" first, then every chore in the order the server already sorted them. */
export function chipList(lang: Lang, chores: HistoryChoreJson[]): HistoryChip[] {
  return [
    { choreId: null, label: t(lang, "history.all"), emoji: null },
    ...chores.map((chore) => ({ choreId: chore.id, label: chore.name, emoji: chore.emoji })),
  ];
}

/** "Nothing was due" only makes sense unfiltered — a filtered day with no
 * row for that chore is never sent by the server at all. */
export function showNothingDue(lineCount: number, filtered: boolean): boolean {
  return lineCount === 0 && !filtered;
}

/** The family's very first day: nothing in the past yet. */
export function showEmpty(today: string, startDate: string): boolean {
  return today === startDate;
}

/** A null cursor means the start date is already on the page. */
export function showStarted(nextBefore: string | null): boolean {
  return nextBefore === null;
}

/** The query string for one page: `before` for an older page, `choreId` for a filter. */
export function pageQuery(choreId: number | null, before: string | null): string {
  const params = new URLSearchParams();
  if (before !== null) params.set("before", before);
  if (choreId !== null) params.set("choreId", String(choreId));
  const qs = params.toString();
  return `/api/history${qs ? `?${qs}` : ""}`;
}

/** Append to the loaded page only when it is still the same filter —
 * otherwise a new filter starts a fresh list (BR: resets paging). */
export function daysForFetch(
  prev: { choreId: number | null; days: HistoryDayJson[] } | null,
  choreId: number | null,
  newDays: HistoryDayJson[],
): HistoryDayJson[] {
  if (prev === null || prev.choreId !== choreId) return newDays;
  return [...prev.days, ...newDays];
}

// ---------- component ----------

type PageState = {
  choreId: number | null;
  today: string;
  startDate: string;
  chores: HistoryChoreJson[];
  days: HistoryDayJson[];
  nextBefore: string | null;
};

type Phase = "loading" | "idle" | "error";

type Props = {
  data: TodayData;
  onBack: () => void;
  onNoAccess: () => void;
};

export function History({ data, onBack, onNoAccess }: Props) {
  const lang = data.me.language;
  const meId = data.me.memberId;
  const [choreId, setChoreId] = useState<number | null>(null);
  const [page, setPage] = useState<PageState | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const genRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  // Keep the last successful page visible while a different filter loads.
  // Its cursor cannot be used for the new filter, which always starts fresh.
  const shown = page;
  const pageMatchesFilter = shown?.choreId === choreId;

  async function runFetch(gen: number, before: string | null): Promise<void> {
    setPhase("loading");
    const result = await api("GET", pageQuery(choreId, before));
    if (genRef.current !== gen) return;
    if (result.ok) {
      const body = result.data as HistoryJson;
      setPage((previous) => ({
        choreId,
        today: body.today,
        startDate: body.startDate,
        chores: body.chores,
        days: daysForFetch(previous, choreId, body.days),
        nextBefore: body.nextBefore,
      }));
      setPhase("idle");
      return;
    }
    if (!("network" in result) && result.error.code === "NO_ACCESS") {
      onNoAccess();
      return;
    }
    setPhase("error");
  }

  useEffect(() => {
    const gen = ++genRef.current;
    void runFetch(gen, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choreId]);

  function loadMore(): void {
    if (phase === "loading") return;
    if (!pageMatchesFilter) return;
    if (shown !== null && shown.nextBefore === null) return;
    void runFetch(genRef.current, shown ? shown.nextBefore : null);
  }

  useEffect(() => {
    const node = sentinelRef.current;
    if (!node) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) loadMore();
    });
    observer.observe(node);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, phase]);

  const filtered = shown?.choreId !== null;
  const empty = shown !== null && showEmpty(shown.today, shown.startDate);
  const choreById = new Map((shown?.chores ?? []).map((chore) => [chore.id, chore] as const));

  return (
    <div class="screen">
      <Hero back={{ label: t(lang, "today.title"), onClick: onBack }} title={t(lang, "history.title")} />

      {empty && (
        <div class="empty-box">
          <p class="empty-title">{t(lang, "history.emptyTitle")}</p>
          <p class="empty-line">{t(lang, "history.emptyLine")}</p>
        </div>
      )}

      {shown !== null && !empty && (
        <FilterChips lang={lang} chips={chipList(lang, shown.chores)} selected={choreId} onSelect={setChoreId} />
      )}

      {shown !== null && !empty && shown.days.map((day) => (
        <DayCard
          key={day.date}
          lang={lang}
          day={day}
          today={shown.today}
          filtered={filtered}
          choreById={choreById}
          members={data.members}
          timeZone={data.timeZone}
          meId={meId}
        />
      ))}

      {phase === "loading" && shown !== null && (
        <div class="history-more" role="status"><SpinnerIcon />{t(lang, "history.loadingMore")}</div>
      )}

      {phase === "error" && (
        <RetryCard lang={lang} onRetry={() => void runFetch(genRef.current, pageMatchesFilter && shown ? shown.nextBefore : null)} />
      )}

      {shown !== null && !empty && phase !== "error" && showStarted(shown.nextBefore) && (
        <p class="history-start"><span>{t(lang, "history.started", { date: dateLine(lang, shown.startDate) })}</span></p>
      )}

      {shown !== null && pageMatchesFilter && phase !== "error" && shown.nextBefore !== null && (
        <div ref={sentinelRef} aria-hidden="true" style={{ height: "1px" }} />
      )}
    </div>
  );
}

function FilterChips({ lang, chips, selected, onSelect }: {
  lang: Lang; chips: HistoryChip[]; selected: number | null; onSelect: (choreId: number | null) => void;
}) {
  return (
    <div class="filter-chips" role="group" aria-label={t(lang, "history.filterLabel")}>
      {chips.map((chip) => (
        <button
          type="button"
          class="filter-chip"
          key={chip.choreId ?? "all"}
          aria-pressed={chip.choreId === selected}
          onClick={() => onSelect(chip.choreId)}
        >
          {chip.emoji !== null && <span aria-hidden="true">{chip.emoji}</span>}
          <span>{chip.label}</span>
        </button>
      ))}
    </div>
  );
}

function DayCard({ lang, day, today, filtered, choreById, members, meId, timeZone }: {
  lang: Lang; day: HistoryDayJson; today: string; filtered: boolean;
  choreById: Map<number, HistoryChoreJson>; members: MemberJson[]; meId: number; timeZone: string;
}) {
  return (
    <section class="history-day">
      <h2 class="date-line">{dayHeading(lang, day.date, today)}</h2>
      <div class="row-card">
        {showNothingDue(day.lines.length, filtered)
          ? <p class="history-quiet">{t(lang, "history.nothingDue")}</p>
          : day.lines.map((line) => (
            <HistoryRow key={line.slotId} lang={lang} date={day.date} chore={choreById.get(line.choreId)} time={line.time} outcome={line.outcome} members={members} meId={meId} timeZone={timeZone} />
          ))}
      </div>
    </section>
  );
}

function HistoryRow({ lang, date, chore, time, outcome, members, meId, timeZone }: {
  lang: Lang; date: string; chore: HistoryChoreJson | undefined; time: string | null; outcome: HistoryOutcomeJson; members: MemberJson[]; meId: number; timeZone: string;
}) {
  const view = outcomeView(lang, outcome, members, meId, timeZone, date);
  const marker = view.kind === "done" ? members.find((member) => member.id === view.memberId) : undefined;
  return (
    <div class={`history-row${view.kind === "done" ? " done" : ""}${view.kind === "paused" || view.kind === "skipped" ? " paused" : ""}`}>
      <span class="history-time">{slotLabel(lang, time)}</span>
      <span class="history-main">
      <span class="history-what">
        <span class="history-emoji" aria-hidden="true">{chore?.emoji ?? ""}</span>
        <span class="history-chore">{chore?.name ?? ""}</span>
      </span>
      <span class="history-outcome">
        {view.kind === "paused" && (
          <>
            <span class="slot-icon" aria-hidden="true"><PauseIcon /></span>
            <span class="history-who">{t(lang, "today.paused")}</span>
          </>
        )}
        {view.kind === "skipped" && (
          <>
            <span class="slot-icon" aria-hidden="true"><SkipIcon /></span>
            <span class="history-who">{view.label}</span>
          </>
        )}
        {view.kind === "notDone" && (
          <>
            <span class="dash-mini" aria-hidden="true" />
            <span class="history-who">{t(lang, "history.notDone")}</span>
          </>
        )}
        {view.kind === "done" && (
          <>
            <span class="avatar avatar-mini" style={{ backgroundColor: marker?.color ?? "#E3DAD0" }} aria-hidden="true">{marker?.emoji ?? "🌿"}</span>
            <span class="history-who">{view.name}</span>
            <span class="history-at">{view.time}</span>
          </>
        )}
      </span>
      </span>
    </div>
  );
}

function RetryCard({ lang, onRetry }: { lang: Lang; onRetry: () => void }) {
  return (
    <div class="settings-card" role="alert">
      <span class="settings-alert-icon" aria-hidden="true"><WifiOffIcon /></span>
      <div class="settings-card-text">
        <p class="settings-card-title">{t(lang, "offline.title")}</p>
        <p class="settings-card-line">{t(lang, "history.offlineLine")}</p>
      </div>
      <button type="button" class="settings-edit-button" onClick={onRetry}>{t(lang, "history.retry")}</button>
    </div>
  );
}

function PauseIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M9 5v14M15 5v14" /></svg>;
}

function SkipIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 6l7 6-7 6zM13 6l7 6-7 6z" /></svg>;
}

function WifiOffIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 20h.01" /><path d="M8.5 16.43a5 5 0 0 1 7 0" /><path d="M5 12.86a10 10 0 0 1 5.17-2.69" />
      <path d="M19 12.86a10 10 0 0 0-2-1.43" /><path d="M2 8.82a15 15 0 0 1 4.18-2.65" /><path d="M22 8.82a15 15 0 0 0-11.29-3.76" />
      <path d="m2 2 20 20" />
    </svg>
  );
}

function SpinnerIcon() {
  return (
    <svg class="switch-icon-spinner" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" stroke="#E8E1D6" stroke-width="2.4" />
      <circle cx="12" cy="12" r="9" fill="none" stroke="#6B6157" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="14 100" />
    </svg>
  );
}
