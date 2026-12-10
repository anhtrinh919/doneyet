import { useEffect, useRef, useState } from "preact/hooks";

import { CHORE_EMOJI, isEveryDay, type ChoreJson, type RepeatUnit, type Schedule, type ScheduleInput } from "../../src/shared/constants";
import { shortDate, t, UNIT_KEYS, UNIT_ONE_KEYS, type StringKey } from "../../src/shared/i18n";
import { api } from "../api";
import { showToast } from "../toast";
import { EmojiPicker } from "./Join";
import { Sheet } from "./Sheet";
import type { TodayData } from "./Today";
import { Hero } from "./Hero";

export type SlotInput = { id?: number; time: string };

export function nextFreeTime(slots: SlotInput[]): string {
  const times = new Set(slots.map((slot) => slot.time));
  for (let offset = 0; offset < 24; offset += 1) {
    const hour = (7 + offset) % 24;
    const time = `${String(hour).padStart(2, "0")}:00`;
    if (!times.has(time)) return time;
  }
  return "07:00";
}

export type EditorForm = {
  name: string;
  emoji: string;
  ownEmoji: string;
  note: string;
  kind: Schedule["kind"];
  weekdays: number[];
  n: number;
  unit: RepeatUnit;
  fromLastDone: boolean;
  monthDays: number[];
  slots: SlotInput[];
  /** Undefined when this member may not set it: only the creator may. */
  private?: boolean;
};

type Field = "name" | "note" | "weekdays" | "monthDays" | "slots";
type EditorErrors = Partial<Record<Field, StringKey>>;

function cleanName(raw: string): string {
  return raw.trim().replace(/\s+/gu, " ").normalize("NFC");
}

export function editorErrors(form: EditorForm): EditorErrors {
  const errors: EditorErrors = {};
  if (cleanName(form.name).length === 0) errors.name = "error.choreNameEmpty";
  if ([...cleanName(form.name)].length > 40) errors.name = "error.choreNameTooLong";
  if ([...form.note.trim()].length > 120) errors.note = "error.noteTooLong";
  if (form.kind === "weekdays" && form.weekdays.length === 0) errors.weekdays = "error.noWeekday";
  if (form.kind === "monthly" && form.monthDays.length === 0) errors.monthDays = "error.noMonthDay";
  // No time means all day, which a chore due every day can't be.
  if (form.slots.length === 0 && isEveryDay(formSchedule(form))) errors.slots = "error.noTime";
  else if (new Set(form.slots.map((slot) => slot.time)).size !== form.slots.length) errors.slots = "error.timeDuplicate";
  return errors;
}

function formSchedule(form: EditorForm): ScheduleInput {
  switch (form.kind) {
    case "daily": return { kind: "daily" };
    case "weekdays": return { kind: "weekdays", weekdays: [...form.weekdays].sort((a, b) => a - b) };
    case "everyN": return { kind: "everyN", n: form.n, unit: form.unit, fromLastDone: form.fromLastDone };
    case "monthly": return { kind: "monthly", monthDays: [...form.monthDays].sort((a, b) => a - b) };
  }
}

export function editorBody(form: EditorForm): {
  name: string;
  emoji: string;
  note: string | null;
  schedule: ScheduleInput;
  slots: SlotInput[];
  private?: boolean;
} {
  return {
    name: cleanName(form.name),
    emoji: form.ownEmoji.trim() || form.emoji,
    note: form.note.trim() || null,
    schedule: formSchedule(form),
    slots: form.slots.map((slot) => slot.id === undefined ? { time: slot.time } : { id: slot.id, time: slot.time }),
    ...(form.private === undefined ? {} : { private: form.private }),
  };
}

/** A new chore's adder is its creator; a chore with no creator can't be private. */
export function privateChoice(original: Pick<ChoreJson, "createdBy" | "private"> | null, meId: number): boolean | undefined {
  if (original === null) return false;
  return original.createdBy !== null && original.createdBy === meId ? original.private : undefined;
}

export function countsFromToday(form: EditorForm, original: ChoreJson | null): boolean {
  return form.kind === "everyN" && (
    original === null || original.schedule.kind !== "everyN" || original.schedule.n !== form.n || original.schedule.unit !== form.unit
    || original.schedule.fromLastDone !== form.fromLastDone
  );
}

function tomorrow(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
}

function newForm(): EditorForm {
  return { name: "", emoji: CHORE_EMOJI[0], ownEmoji: "", note: "", kind: "daily", weekdays: [], n: 1, unit: "day", fromLastDone: false, monthDays: [1], slots: [{ time: "07:00" }], private: false };
}

function editForm(chore: ChoreJson, meId: number): EditorForm {
  return {
    name: chore.name,
    emoji: chore.emoji,
    // A typed emoji shows in its own tile when the chore is opened again.
    ownEmoji: CHORE_EMOJI.includes(chore.emoji) ? "" : chore.emoji,
    note: chore.note ?? "",
    kind: chore.schedule.kind,
    weekdays: chore.schedule.kind === "weekdays" ? chore.schedule.weekdays : [],
    n: chore.schedule.kind === "everyN" ? chore.schedule.n : 1,
    unit: chore.schedule.kind === "everyN" ? chore.schedule.unit : "day",
    fromLastDone: chore.schedule.kind === "everyN" && chore.schedule.fromLastDone,
    monthDays: chore.schedule.kind === "monthly" ? chore.schedule.monthDays : [1],
    // An all-day chore's one slot has no time to edit.
    slots: chore.allDay ? [] : chore.slots.map(({ id, time }) => ({ id, time: time! })),
    private: privateChoice(chore, meId),
  };
}

function memberName(data: TodayData, memberId: number): string {
  return data.members.find((member) => member.id === memberId)?.name ?? "";
}

type Props = {
  data: TodayData;
  choreId: number | null;
  onBack: () => void;
  backTo: "today" | "all" | "chores";
  onRefetch: () => Promise<void>;
  onNoAccess: () => void;
  onManagerDenied: () => void;
  onSlotNotFound: () => void;
};

export function ChoreEditor({ data, choreId, onBack, backTo, onRefetch, onNoAccess, onManagerDenied, onSlotNotFound }: Props) {
  const original = choreId === null ? null : data.chores.find((chore) => chore.id === choreId) ?? null;
  const lang = data.me.language;
  useEffect(() => {
    if (choreId !== null && original === null) onBack();
  }, [choreId, onBack, original]);
  const [form, setForm] = useState<EditorForm>(() => original ? editForm(original, data.me.memberId) : newForm());
  const [errors, setErrors] = useState<EditorErrors>({});
  const [formError, setFormError] = useState<StringKey | null>(null);
  const [saving, setSaving] = useState(false);
  const [sheet, setSheet] = useState<"pause" | "delete" | null>(null);
  const [pauseUntil, setPauseUntil] = useState<string | null>(tomorrow(data.date));
  const newTimeInput = useRef<HTMLInputElement | null>(null);
  const [openNewTimePicker, setOpenNewTimePicker] = useState(false);

  useEffect(() => {
    if (!openNewTimePicker) return;
    setOpenNewTimePicker(false);
    const input = newTimeInput.current;
    if (!input) return;
    input.focus();
    try {
      input.showPicker?.();
    } catch {}
  }, [form.slots, openNewTimePicker]);

  function change(patch: Partial<EditorForm>): void {
    setForm((current) => ({ ...current, ...patch }));
    setFormError(null);
    // A new repeat or time list can make "no time" fine (all day), so its error goes.
    if (patch.kind !== undefined || patch.slots !== undefined) setErrors(({ slots: _, ...rest }) => rest);
  }

  function setFieldError(code: string): boolean {
    const keyByCode: Record<string, { field: Field; key: StringKey }> = {
      CHORE_NAME_EMPTY: { field: "name", key: "error.choreNameEmpty" },
      CHORE_NAME_TOO_LONG: { field: "name", key: "error.choreNameTooLong" },
      NOTE_TOO_LONG: { field: "note", key: "error.noteTooLong" },
      NO_WEEKDAY: { field: "weekdays", key: "error.noWeekday" },
      NO_MONTH_DAY: { field: "monthDays", key: "error.noMonthDay" },
      NO_TIME: { field: "slots", key: "error.noTime" },
      TIME_DUPLICATE: { field: "slots", key: "error.timeDuplicate" },
    };
    const match = keyByCode[code];
    if (!match) return false;
    setErrors({ [match.field]: match.key });
    return true;
  }

  async function handleError(result: Exclude<Awaited<ReturnType<typeof api>>, { ok: true }>): Promise<void> {
    if ("network" in result) {
      showToast(t(lang, "toast.offlineTitle"), t(lang, "toast.offlineLine"), "offline");
      return;
    }
    if (result.status === 401 || result.error.code === "NO_ACCESS") {
      onNoAccess();
      return;
    }
    if (result.status === 403 && result.error.code === "NOT_MANAGER") {
      await onRefetch();
      onManagerDenied();
      return;
    }
    if (result.status === 404 && result.error.code === "CHORE_NOT_FOUND") {
      onBack();
      return;
    }
    if (result.status === 422 && result.error.code === "SLOT_NOT_FOUND") {
      await onRefetch();
      onSlotNotFound();
      return;
    }
    if (!setFieldError(result.error.code)) setFormError("error.generic");
  }

  async function save(event: Event): Promise<void> {
    event.preventDefault();
    if (saving) return;
    const localErrors = editorErrors(form);
    setErrors(localErrors);
    setFormError(null);
    if (Object.keys(localErrors).length > 0) return;

    setSaving(true);
    const result = choreId === null
      ? await api("POST", "/api/chores", editorBody(form))
      : await api("PATCH", `/api/chores/${choreId}`, editorBody(form));
    setSaving(false);
    if (result.ok) {
      await onRefetch();
      onBack();
      return;
    }
    await handleError(result);
  }

  async function setPause(paused: boolean, pausedUntil?: string | null): Promise<void> {
    if (choreId === null || saving) return;
    setSaving(true);
    const body = paused ? { paused: true, pausedUntil: pausedUntil ?? null } : { paused: false };
    const result = await api("PATCH", `/api/chores/${choreId}`, body);
    setSaving(false);
    if (result.ok) {
      setSheet(null);
      await onRefetch();
      return;
    }
    await handleError(result);
  }

  async function deleteChore(): Promise<void> {
    if (choreId === null || saving) return;
    setSaving(true);
    const result = await api("DELETE", `/api/chores/${choreId}`);
    setSaving(false);
    if (result.ok) {
      await onRefetch();
      onBack();
      return;
    }
    await handleError(result);
  }

  function toggleWeekday(day: number): void {
    change({ weekdays: form.weekdays.includes(day) ? form.weekdays.filter((item) => item !== day) : [...form.weekdays, day] });
  }

  function toggleMonthDay(day: number): void {
    change({ monthDays: form.monthDays.includes(day) ? form.monthDays.filter((item) => item !== day) : [...form.monthDays, day] });
  }

  function updateSlot(index: number, time: string): void {
    change({ slots: form.slots.map((slot, item) => item === index ? { ...slot, time } : slot) });
  }

  const weekdays = t(lang, "sched.weekdaysShort").split(", ");
  const isPaused = original?.pause !== null && original !== null;

  return (
    <div class="screen">
      <Hero
        back={{ label: t(lang, backTo === "today" ? "today.title" : backTo === "all" ? "today.allTitle" : "settings.choresRow"), onClick: onBack }}
        title={t(lang, original ? "editor.editTitle" : "editor.newTitle")}
      />
      <form class="chore-editor" onSubmit={save}>

        <div class="field">
          <label class="field-label" for="chore-name">{t(lang, "editor.name")}</label>
          <input id="chore-name" class={`text-input${errors.name ? " invalid" : ""}`} type="text" value={form.name} onInput={(event) => change({ name: (event.target as HTMLInputElement).value })} />
          {errors.name ? <p class="error-text">{t(lang, errors.name)}</p> : <p class="field-hint">{t(lang, "editor.nameHint")}</p>}
        </div>

        <div class="field">
          <span class="field-label" id="emoji-label">{t(lang, "join.emoji")}</span>
          <EmojiPicker emoji={form.ownEmoji.trim() ? "" : form.emoji} options={CHORE_EMOJI} onChange={(emoji) => change({ emoji, ownEmoji: "" })}>
            {/* The last tile takes a typed emoji (round 11 design E1). */}
            <input class="emoji-option emoji-own" data-selected={form.ownEmoji.trim() !== ""} type="text" value={form.ownEmoji} placeholder="Aa" aria-label={t(lang, "editor.emojiOwn")} onInput={(event) => change({ ownEmoji: (event.target as HTMLInputElement).value })} />
          </EmojiPicker>
        </div>

        <div class="field">
          <label class="field-label" for="chore-note">{t(lang, "editor.note")}</label>
          <textarea id="chore-note" class={`text-input${errors.note ? " invalid" : ""}`} rows={3} value={form.note} placeholder={t(lang, "editor.notePlaceholder")} onInput={(event) => change({ note: (event.target as HTMLTextAreaElement).value })} />
          {errors.note && <p class="error-text">{t(lang, errors.note)}</p>}
        </div>

        <div class="field">
          <span class="field-label">{t(lang, "editor.repeat")}</span>
          <div class="repeat-grid">
            {(["daily", "weekdays", "monthly", "everyN"] as const).map((kind) => {
              const key: Record<Schedule["kind"], StringKey> = { daily: "sched.everyDay", weekdays: "editor.weekdays", everyN: "editor.everyN", monthly: "editor.monthly" };
              return <button type="button" class="lang-option" data-selected={form.kind === kind} onClick={() => change({ kind })}>{t(lang, key[kind])}</button>;
            })}
          </div>
          {form.kind === "weekdays" && (
            <>
              <div class={`sub-panel${errors.weekdays ? " invalid" : ""}`}><div class="day-chips">
                {weekdays.map((day, index) => <button type="button" class="day-chip" data-selected={form.weekdays.includes(index + 1)} onClick={() => toggleWeekday(index + 1)}>{day}</button>)}
              </div></div>
              {errors.weekdays && <p class="error-text">{t(lang, errors.weekdays)}</p>}
            </>
          )}
          {form.kind === "everyN" && <><div class="sub-panel"><div class="stepper">{t(lang, "editor.every")}<button type="button" class="step-btn" onClick={() => change({ n: Math.max(1, form.n - 1) })}>−</button><span class="step-num">{form.n}</span><button type="button" class="step-btn" onClick={() => change({ n: form.n + 1 })}>+</button><span class="unit-pick"><select aria-label={t(lang, "editor.unit")} value={form.unit} onChange={(event) => change({ unit: event.currentTarget.value as RepeatUnit })}>{(["day", "week", "month"] as const).map((unit) => <option value={unit}>{t(lang, (form.n === 1 ? UNIT_ONE_KEYS : UNIT_KEYS)[unit])}</option>)}</select></span></div></div>{countsFromToday(form, original) && <p class="field-hint">{t(lang, "editor.countsFromToday")}</p>}</>}
          {form.kind === "monthly" && <><div class={`sub-panel${errors.monthDays ? " invalid" : ""}`}><span class="field-label">{t(lang, "editor.onDay")}</span><div class="month-grid">{Array.from({ length: 31 }, (_, index) => <button type="button" class="day-chip" data-selected={form.monthDays.includes(index + 1)} onClick={() => toggleMonthDay(index + 1)}>{index + 1}</button>)}</div></div>{errors.monthDays ? <p class="error-text">{t(lang, errors.monthDays)}</p> : <p class="field-hint">{t(lang, "editor.shortMonths")}</p>}</>}
        </div>

        <div class="field">
          <span class="field-label">{t(lang, "editor.times")}</span>
          <div class={`time-chips${errors.slots ? " invalid" : ""}`}>
            {form.slots.map((slot, index) => (
              <span class="time-chip" key={slot.id ?? `new-${index}`}>
                <input ref={index === form.slots.length - 1 ? newTimeInput : undefined} type="time" value={slot.time} aria-label={slot.time} onClick={(event) => (event.currentTarget as HTMLInputElement).showPicker?.()} onInput={(event) => updateSlot(index, (event.target as HTMLInputElement).value)} />
                {original?.slots.find((item) => item.id === slot.id)?.mark && <small>{t(lang, "editor.doneToday", { name: memberName(data, original.slots.find((item) => item.id === slot.id)!.mark!.memberId) })}</small>}
                <button type="button" class="x" aria-label={t(lang, "editor.removeTime", { time: slot.time })} onClick={() => change({ slots: form.slots.filter((_, item) => item !== index) })}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button>
              </span>
            ))}
            {form.slots.length === 0 && !isEveryDay(formSchedule(form)) && <span class="time-chip all-day">{t(lang, "sched.allDay")}{original?.allDay && original.slots[0]?.mark && <small>{t(lang, "editor.doneToday", { name: memberName(data, original.slots[0].mark.memberId) })}</small>}</span>}
            <button type="button" class="time-chip add" onClick={() => { change({ slots: [...form.slots, { time: nextFreeTime(form.slots) }] }); setOpenNewTimePicker(true); }}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{t(lang, "editor.addTime")}</button>
          </div>
          {errors.slots && <p class="error-text">{t(lang, errors.slots)}</p>}
          {original && <p class="field-hint">{t(lang, "editor.marksStay")}</p>}
        </div>

        {form.private !== undefined && <div class="field"><div class="row-card"><div class="row-item"><div class="row-text"><p class="row-title">{t(lang, "editor.onlyMe")}</p><p class="row-line">{t(lang, "editor.onlyMeLine")}</p></div><button type="button" role="switch" class="alert-switch" aria-checked={form.private} aria-label={t(lang, "editor.onlyMe")} onClick={() => change({ private: !form.private })} /></div></div></div>}

        {form.kind === "everyN" && <div class="field"><div class="row-card"><div class="row-item"><div class="row-text"><p class="row-title">{t(lang, "editor.fromLastDone")}</p><p class="row-line">{t(lang, "editor.fromLastDoneLine")}</p></div><button type="button" role="switch" class="alert-switch" aria-checked={form.fromLastDone} aria-label={t(lang, "editor.fromLastDone")} onClick={() => change({ fromLastDone: !form.fromLastDone })} /></div></div></div>}

        {original && <div class="field"><span class="field-label">{t(lang, "editor.pauseSection")}</span><div class={`settings-card editor-pause-card${isPaused ? " paused-card" : ""}`}><span class={`settings-alert-icon${isPaused ? "" : " settings-alert-icon-on"}`} aria-hidden="true">{isPaused ? <svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg> : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><path d="M8 5.5v13l10-6.5z" /></svg>}</span><div class="settings-card-text"><p class="settings-card-title">{isPaused ? (original.pause!.until === null ? t(lang, "today.paused") : t(lang, "today.pausedUntil", { date: shortDate(lang, original.pause!.until) })) : t(lang, "editor.activeTitle")}</p><p class="settings-card-line">{isPaused ? (original.pause!.until === null ? t(lang, "editor.backOnResume") : t(lang, "editor.backOn", { date: shortDate(lang, original.pause!.until) })) : t(lang, "editor.activeLine")}</p></div><button type="button" class="settings-edit-button" disabled={saving} onClick={() => isPaused ? void setPause(false) : setSheet("pause")}>{t(lang, isPaused ? "editor.resume" : "editor.pause")}</button></div></div>}

        {formError && <p class="error-banner">{t(lang, formError)}</p>}
        <div class="editor-actions"><button type="submit" class="primary-button" disabled={saving}>{t(lang, "settings.save")}</button>{original && <button type="button" class="delete-button" disabled={saving} onClick={() => setSheet("delete")}>{t(lang, "editor.delete")}</button>}</div>
      </form>

      {sheet === "pause" && original && <PauseSheet lang={lang} chore={original} date={pauseUntil} min={tomorrow(data.date)} saving={saving} onDate={setPauseUntil} onClose={() => setSheet(null)} onPause={() => void setPause(true, pauseUntil)} onPauseUntilResume={() => void setPause(true, null)} />}
      {sheet === "delete" && original && <Sheet onClose={() => setSheet(null)}><p class="sheet-title">{t(lang, "editor.confirmDeleteTitle", { chore: original.name })}</p><p class="sheet-line">{t(lang, "editor.confirmDeleteLine")}</p><button type="button" class="primary-button danger-button" disabled={saving} onClick={() => void deleteChore()}>{t(lang, "editor.confirmDeleteButton")}</button><button type="button" class="install-guide-dismiss tight" onClick={() => setSheet(null)}>{t(lang, "family.cancel")}</button></Sheet>}
    </div>
  );
}

function PauseSheet({ lang, chore, date, min, saving, onDate, onClose, onPause, onPauseUntilResume }: { lang: TodayData["me"]["language"]; chore: ChoreJson; date: string | null; min: string; saving: boolean; onDate: (value: string | null) => void; onClose: () => void; onPause: () => void; onPauseUntilResume: () => void }) {
  const [untilDate, setUntilDate] = useState(date !== null);
  return <Sheet onClose={onClose}><p class="sheet-title">{t(lang, "editor.pauseTitle", { chore: chore.name })}</p><p class="sheet-line">{t(lang, "editor.pauseLine")}</p><div class="pause-options"><label class="option-card" data-selected={untilDate}><input type="radio" name="pause-until" checked={untilDate} onChange={() => setUntilDate(true)} /><span class="radio" /><span><span class="settings-card-title">{t(lang, "editor.untilDate")}</span><span class="settings-card-line">{t(lang, "editor.untilDateLine")}</span>{untilDate && <input class="date-field" type="date" min={min} value={date ?? min} onInput={(event) => onDate((event.target as HTMLInputElement).value)} />}</span></label><label class="option-card" data-selected={!untilDate}><input type="radio" name="pause-until" checked={!untilDate} onChange={() => setUntilDate(false)} /><span class="radio" /><span><span class="settings-card-title">{t(lang, "editor.untilResume")}</span><span class="settings-card-line">{t(lang, "editor.untilResumeLine")}</span></span></label></div><button type="button" class="primary-button" disabled={saving} onClick={untilDate ? onPause : onPauseUntilResume}>{t(lang, "editor.pauseButton")}</button><button type="button" class="install-guide-dismiss tight" onClick={onClose}>{t(lang, "family.cancel")}</button></Sheet>;
}
