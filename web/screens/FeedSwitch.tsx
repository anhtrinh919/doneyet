// The feed switch: 92x52, a rounded square with a 38px knob that slides and swaps
// icon on state change (round 11: a dark knob means not done) (design frame 15, BR-28..BR-33). Pure state math is
// separated from the component so it has one small, fully-tested surface.

export type Mark = { memberId: number; markedAt: number };
export type Pending = "marking" | "undoing" | null;
export type SwitchStateValue = "off" | "saving" | "mine" | "theirs" | "undoing";

/** BR-28..BR-32: a pending flip always wins over the slot's saved mark —
 * it is what the switch is moving *toward*, not what is saved yet. */
export function switchState(slotMark: Mark | null, meId: number, pending: Pending): SwitchStateValue {
  if (pending === "marking") return "saving";
  if (pending === "undoing") return "undoing";
  if (slotMark === null) return "off";
  return slotMark.memberId === meId ? "mine" : "theirs";
}

type Props = {
  label: string; // accessible name, e.g. "Morning 7:00" / "Sáng 7:00"
  state: SwitchStateValue;
  shaking: boolean;
};

/** true once the switch is visually "on" (knob at the right, green-ish track). */
function isOn(state: SwitchStateValue): boolean {
  return state !== "off" && state !== "undoing";
}

export function FeedSwitch({ label, state, shaking }: Props) {
  const on = isOn(state);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      class={`feed-switch feed-switch-${state}${on ? " feed-switch-on" : ""}${
        shaking ? " feed-switch-shake" : ""
      }`}
    >
      <span class="feed-switch-knob">
        <SpinnerIcon active={state === "saving" || state === "undoing"} />
        <CheckIcon active={state === "mine" || state === "theirs"} />
      </span>
    </button>
  );
}

function CheckIcon({ active }: { active: boolean }) {
  return (
    <svg class="switch-icon" data-active={active} viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M5 12.5l4 5L19 7"
        fill="none"
        stroke="#2F7D5B"
        stroke-width="3.4"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

function SpinnerIcon({ active }: { active: boolean }) {
  return (
    <svg class="switch-icon switch-icon-spinner" data-active={active} viewBox="0 0 24 24" aria-hidden="true">
      <circle
        cx="12"
        cy="12"
        r="8"
        fill="none"
        stroke="#2F7D5B"
        stroke-width="2.4"
        stroke-linecap="round"
        stroke-dasharray="30 100"
      />
    </svg>
  );
}
