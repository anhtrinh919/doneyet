import { cleanName } from "./names";
import { isEveryDay, type ScheduleInput } from "./shared/constants";
import { isValidDate } from "./time";

export type SlotInput = { id?: number; time: string };

export type CheckedChoreFields = {
  name?: string;
  emoji?: string;
  note?: string | null;
  schedule?: ScheduleInput;
  slots?: SlotInput[];
  pause?: { paused: boolean; pausedUntil: string | null };
  private?: boolean;
};

/** What a full (non-partial) check always holds. */
export type NewChoreFields = Required<Omit<CheckedChoreFields, "pause" | "private">> & Pick<CheckedChoreFields, "pause" | "private">;

type CheckResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; field: string };

type Slot = { id: number; time: string };
type RemovedSlot = Slot & { removedAt: number };

export type SlotPlan = {
  update: Slot[];
  revive: number[];
  add: string[];
  remove: number[];
};

const emojiPattern = /^\p{RGI_Emoji}$/v;
const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

function sourceOf(body: unknown): Record<string, unknown> {
  return body !== null && typeof body === "object" && !Array.isArray(body)
    ? body as Record<string, unknown>
    : {};
}

function has(source: Record<string, unknown>, field: string): boolean {
  return Object.prototype.hasOwnProperty.call(source, field);
}

export function checkChoreEmoji(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (emojiPattern.test(raw)) return raw;

  const withVariationSelector = `${raw}️`;
  return emojiPattern.test(withVariationSelector) ? withVariationSelector : null;
}

export function checkChoreFields(
  body: unknown,
  opts: { partial: false; today: string },
): CheckResult<NewChoreFields>;
export function checkChoreFields(
  body: unknown,
  opts: { partial: boolean; today: string },
): CheckResult<CheckedChoreFields>;
export function checkChoreFields(
  body: unknown,
  { partial, today }: { partial: boolean; today: string },
): CheckResult<CheckedChoreFields> {
  const source = sourceOf(body);
  const value: CheckedChoreFields = {};

  if (!partial || has(source, "name")) {
    const name = typeof source.name === "string" ? cleanName(source.name) : "";
    if (name.length === 0) return { ok: false, code: "CHORE_NAME_EMPTY", field: "name" };
    if ([...name].length > 40) {
      return { ok: false, code: "CHORE_NAME_TOO_LONG", field: "name" };
    }
    value.name = name;
  }

  if (!partial || has(source, "emoji")) {
    const emoji = checkChoreEmoji(source.emoji);
    if (emoji === null) return { ok: false, code: "CHORE_EMOJI_INVALID", field: "emoji" };
    value.emoji = emoji;
  }

  if (has(source, "note")) {
    const raw = source.note;
    if (typeof raw !== "string" && raw !== null) {
      return { ok: false, code: "NOTE_INVALID", field: "note" };
    }
    const note = raw?.trim() ?? "";
    if (note.length > 120) return { ok: false, code: "NOTE_TOO_LONG", field: "note" };
    value.note = note.length === 0 ? null : note;
  } else if (!partial) {
    value.note = null;
  }

  if (!partial || has(source, "schedule")) {
    const schedule = sourceOf(source.schedule);
    if (typeof schedule.kind !== "string") {
      return { ok: false, code: "SCHEDULE_INVALID", field: "schedule" };
    }

    switch (schedule.kind) {
      case "daily":
        value.schedule = { kind: "daily" };
        break;
      case "weekdays": {
        if (!Array.isArray(schedule.weekdays)) {
          return { ok: false, code: "WEEKDAY_INVALID", field: "schedule.weekdays" };
        }
        if (schedule.weekdays.length === 0) {
          return { ok: false, code: "NO_WEEKDAY", field: "schedule.weekdays" };
        }
        if (schedule.weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7)
          || new Set(schedule.weekdays).size !== schedule.weekdays.length) {
          return { ok: false, code: "WEEKDAY_INVALID", field: "schedule.weekdays" };
        }
        value.schedule = { kind: "weekdays", weekdays: [...schedule.weekdays].sort((a, b) => a - b) };
        break;
      }
      case "everyN":
        if (typeof schedule.n !== "number" || !Number.isInteger(schedule.n) || schedule.n < 1) {
          return { ok: false, code: "EVERY_N_INVALID", field: "schedule.n" };
        }
        if (schedule.unit !== "day" && schedule.unit !== "week" && schedule.unit !== "month") {
          return { ok: false, code: "UNIT_INVALID", field: "schedule.unit" };
        }
        if (has(schedule, "fromLastDone") && typeof schedule.fromLastDone !== "boolean") {
          return { ok: false, code: "FROM_LAST_DONE_INVALID", field: "schedule.fromLastDone" };
        }
        value.schedule = { kind: "everyN", n: schedule.n, unit: schedule.unit, fromLastDone: schedule.fromLastDone === true };
        break;
      case "monthly":
        if (!Array.isArray(schedule.monthDays)
          || schedule.monthDays.some((day) => !Number.isInteger(day) || day < 1 || day > 31)
          || new Set(schedule.monthDays).size !== schedule.monthDays.length) {
          return { ok: false, code: "MONTH_DAY_INVALID", field: "schedule.monthDays" };
        }
        if (schedule.monthDays.length === 0) {
          return { ok: false, code: "NO_MONTH_DAY", field: "schedule.monthDays" };
        }
        value.schedule = { kind: "monthly", monthDays: [...schedule.monthDays].sort((a, b) => a - b) };
        break;
      default:
        return { ok: false, code: "SCHEDULE_INVALID", field: "schedule" };
    }
  }

  if (!partial || has(source, "slots")) {
    // No times means all day, which a chore due every day can't be.
    if (!Array.isArray(source.slots) || (source.slots.length === 0 && value.schedule && isEveryDay(value.schedule))) {
      return { ok: false, code: "NO_TIME", field: "slots" };
    }

    const slots: SlotInput[] = [];
    for (const rawSlot of source.slots) {
      const slot = sourceOf(rawSlot);
      if (typeof slot.time !== "string" || !timePattern.test(slot.time)) {
        return { ok: false, code: "TIME_INVALID", field: "slots" };
      }
      slots.push(has(slot, "id") ? { id: slot.id as number, time: slot.time } : { time: slot.time });
    }
    if (new Set(slots.map(({ time }) => time)).size !== slots.length) {
      return { ok: false, code: "TIME_DUPLICATE", field: "slots" };
    }
    value.slots = slots;
  }

  const paused = typeof source.paused === "boolean" ? source.paused : undefined;
  const hasPausedUntil = has(source, "pausedUntil");
  if (hasPausedUntil) {
    const pausedUntil = source.pausedUntil;
    if (paused !== true
      || (pausedUntil !== null && (typeof pausedUntil !== "string"
        || !isValidDate(pausedUntil) || pausedUntil <= today))) {
      return { ok: false, code: "PAUSE_DATE_INVALID", field: "pausedUntil" };
    } else {
      value.pause = { paused: true, pausedUntil: pausedUntil ?? null };
    }
  } else if (paused !== undefined) {
    value.pause = { paused, pausedUntil: null };
  }

  if (has(source, "private")) {
    if (typeof source.private !== "boolean") return { ok: false, code: "PRIVATE_INVALID", field: "private" };
    value.private = source.private;
  }

  return { ok: true, value };
}

export function planSlots(live: Slot[], removed: RemovedSlot[], incoming: SlotInput[]): SlotPlan | "SLOT_NOT_FOUND" {
  const liveIds = new Set(live.map(({ id }) => id));
  const incomingIdEntries = new Map<number, string>();
  const update: Slot[] = [];
  const revive: number[] = [];
  const add: string[] = [];

  for (const slot of incoming) {
    if (slot.id !== undefined) {
      if (!liveIds.has(slot.id) || incomingIdEntries.has(slot.id)) return "SLOT_NOT_FOUND";
      incomingIdEntries.set(slot.id, slot.time);
    }
  }

  const incomingLiveIds = new Set(incomingIdEntries.keys());
  const incomingIdTimes = new Set(incomingIdEntries.values());
  for (const slot of incoming) {
    if (slot.id !== undefined) {
      update.push({ id: slot.id, time: slot.time });
      continue;
    }

    if (incomingIdTimes.has(slot.time)) continue;
    const matchingLive = live.find(({ id, time }) => time === slot.time && !incomingLiveIds.has(id));
    if (matchingLive) {
      incomingLiveIds.add(matchingLive.id);
      continue;
    }

    // The most recently removed slot comes back, so a same-day re-add keeps today's mark.
    const latest = removed
      .filter(({ time }) => time === slot.time)
      .sort((a, b) => b.removedAt - a.removedAt || b.id - a.id)[0];
    if (latest) {
      revive.push(latest.id);
    } else {
      add.push(slot.time);
    }
  }

  return {
    update,
    revive,
    add,
    remove: live.filter(({ id }) => !incomingLiveIds.has(id)).map(({ id }) => id),
  };
}
