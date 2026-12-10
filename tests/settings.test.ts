import { expect, test } from "bun:test";

import { manageCounts } from "../web/screens/Settings";
import type { TodayData } from "../web/screens/Today";

test("manage counts active people and every chore, including paused chores", () => {
  const chore = (id: number, pause: { until: string | null } | null) => ({
    id,
    name: `Chore ${id}`,
    emoji: "🪴",
    note: null,
    schedule: { kind: "daily" as const },
    pause,
    dueToday: true,
    muted: false,
    slots: [],
  });
  const data: TodayData = {
    now: 0,
    date: "2026-09-27",
    me: { memberId: 1, language: "en", alertsOn: false, role: "manager" },
    familyKey: "family-key",
    ownerMemberId: 1,
    members: [
      { id: 1, name: "A", color: "#111111", emoji: "🌿", role: "manager", removed: false, alertsOff: false },
      { id: 2, name: "B", color: "#222222", emoji: "🌿", role: "member", removed: true, alertsOff: false },
      { id: 3, name: "C", color: "#333333", emoji: "🌿", role: "member", removed: false, alertsOff: false },
    ],
    chores: [chore(1, null), chore(2, { until: null }), chore(3, null)],
  };

  expect(manageCounts(data)).toEqual({ people: 2, chores: 3 });
});
