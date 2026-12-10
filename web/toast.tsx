import { useEffect, useState } from "preact/hooks";

// BR-35: one toast at a time, 4 s or until the next tap; a new toast
// replaces the old one. A tiny module-level store, since toasts are shown
// from anywhere (API error handlers), not just from the component tree.

// Round 11 toasts lead with an icon (Paper "Toasts" frame).
const ICONS = {
  done: "M5 12.5l4 5L19 7",
  offline: "M2 8.5a15 15 0 0 1 20 0M5.5 12a10 10 0 0 1 13 0M9 15.5a5 5 0 0 1 6 0M3 3l18 18",
  muted: "M6 9a6 6 0 0 1 9.5-4.9M18 9c0 6 2.5 7.5 2.5 7.5H8M10 20a2.2 2.2 0 0 0 4 0M3 3l18 18",
  bell: "M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9zM10 20a2.2 2.2 0 0 0 4 0",
  skip: "M5 6l7 6-7 6zM13 6l7 6-7 6z",
  link: "M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1",
  error: "M6 6l12 12M18 6L6 18",
};
export type ToastIcon = keyof typeof ICONS;

type ToastState = { title: string; line?: string; icon: ToastIcon } | null;

let current: ToastState = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(state: ToastState) => void>();

function publish(state: ToastState): void {
  current = state;
  for (const listener of listeners) listener(state);
}

export function showToast(title: string, line: string | undefined, icon: ToastIcon): void {
  if (hideTimer) clearTimeout(hideTimer);
  publish({ title, line, icon });
  hideTimer = setTimeout(() => publish(null), 4000);
}

function dismissToast(): void {
  if (hideTimer) clearTimeout(hideTimer);
  publish(null);
}

export function Toast() {
  const [state, setState] = useState<ToastState>(current);

  useEffect(() => {
    listeners.add(setState);
    return () => {
      listeners.delete(setState);
    };
  }, []);

  if (!state) return null;

  return (
    <div class="toast" role="status" key={`${state.title}\n${state.line ?? ""}`} onClick={dismissToast}>
      <svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={ICONS[state.icon]} /></svg>
      <div>
        <p class="toast-title">{state.title}</p>
        {state.line && <p class="toast-line">{state.line}</p>}
      </div>
    </div>
  );
}
