export const COLORS = [
  "#F4C6D3",
  "#FBD9A8",
  "#F7E7A1",
  "#C9E0C4",
  "#BFD7F2",
  "#D9CCF0",
  "#E3DAD0",
] as const;

export const EMOJI = [
  "🌸",
  "🐻",
  "🐯",
  "🦊",
  "🐼",
  "🐸",
  "🦁",
  "🐰",
  "🌻",
  "🌿",
  "⭐",
  "🌙",
  "🍀",
  "🍉",
  "⚽",
  "🎸",
] as const;

export const LANGUAGES = ["en", "vi"] as const;
export type Language = (typeof LANGUAGES)[number];

export type Role = "manager" | "member";

export type RepeatUnit = "day" | "week" | "month";

export type Schedule =
  | { kind: "daily" }
  | { kind: "weekdays"; weekdays: number[] }
  /** fromLastDone: the next turn counts from the day the last one was done or skipped. */
  | { kind: "everyN"; n: number; unit: RepeatUnit; anchorDate: string; fromLastDone: boolean }
  | { kind: "monthly"; monthDays: number[] };

/** True when the chore repeats every day, whatever form its schedule takes. */
export function isEveryDay(schedule: Schedule | ScheduleInput): boolean {
  return schedule.kind === "daily"
    || (schedule.kind === "weekdays" && schedule.weekdays.length === 7)
    || (schedule.kind === "monthly" && schedule.monthDays.length === 31)
    || (schedule.kind === "everyN" && schedule.n === 1 && schedule.unit === "day" && !schedule.fromLastDone);
}

/** A schedule as a request sends it: every-N has no anchor yet. */
export type ScheduleInput =
  | Exclude<Schedule, { kind: "everyN" }>
  | { kind: "everyN"; n: number; unit: RepeatUnit; fromLastDone?: boolean };

export const CHORE_EMOJI = [
  "🐕", "🐈", "🐠", "🪴", "🗑️", "🧹", "🧺", "🍽️",
  "🧽", "🛏️", "💊", "🛒", "🚗", "💧", "📚", "🌱",
] as const;

export type MarkJson = { memberId: number; markedAt: number };

/** time is null for an all-day chore. */
export type SlotJson = { id: number; time: string | null; mark: MarkJson | null };

export type ChoreJson = {
  id: number;
  name: string;
  emoji: string;
  note: string | null;
  schedule: Schedule;
  pause: { until: string | null } | null;
  dueToday: boolean;
  overdue: { date: string; days: number; slots: SlotJson[] } | null;
  muted: boolean;
  createdBy: number | null;
  /** Only its creator sees it; other members never get it. */
  private: boolean;
  /** The skip on the chore's open turn (today, or its overdue day). */
  skip: { date: string; memberId: number; skippedAt: number } | null;
  /** Turns in a row before the open turn that were neither done nor skipped; 0 for chores with 2+ times. */
  missed: number;
  /** No time: one slot with time null, reminded at 08:00. */
  allDay: boolean;
  slots: SlotJson[];
};

export type MemberJson = {
  id: number;
  name: string;
  color: string;
  emoji: string;
  role: Role;
  removed: boolean;
  alertsOff: boolean;
};

export type HistoryChoreJson = {
  id: number;
  name: string;
  emoji: string;
  deleted: boolean;
};

export type HistoryOutcomeJson =
  | { kind: "done"; memberId: number; markedAt: number }
  | { kind: "skipped"; memberId: number }
  | { kind: "paused" }
  | { kind: "notDone" };

export type HistoryLineJson = {
  slotId: number;
  choreId: number;
  /** null for an all-day chore. */
  time: string | null;
  outcome: HistoryOutcomeJson;
};

export type HistoryDayJson = { date: string; lines: HistoryLineJson[] };

export type HistoryJson = {
  today: string;
  startDate: string;
  chores: HistoryChoreJson[];
  days: HistoryDayJson[];
  nextBefore: string | null;
};

// Screens share links on the address they were opened from; the server reads it from the environment.
export const PUBLIC_URL = typeof location !== "undefined"
  ? location.origin
  : (process.env.TOGGLE_PUBLIC_URL || "https://doneyet.me").replace(/\/+$/, "");
export const DEFAULT_PORT = 3400;

export function familyLink(familyKey: string): string {
  return `${PUBLIC_URL}/join/${familyKey}`;
}

/** A one-time link that starts a new family. */
export function startLink(code: string): string {
  return `${PUBLIC_URL}/start/${code}`;
}
