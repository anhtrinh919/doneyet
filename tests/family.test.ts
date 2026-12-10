import { describe, expect, test } from "bun:test";

import type { MemberJson } from "../src/shared/constants";
import { memberActions, showAlertsOffNote } from "../web/screens/Family";

const owner: MemberJson = { id: 1, name: "Papa", color: "#F4C6D3", emoji: "🐻", role: "manager", removed: false, alertsOff: false };
const me: MemberJson = { id: 2, name: "Mom", color: "#FBD9A8", emoji: "🐯", role: "manager", removed: false, alertsOff: false };
const manager: MemberJson = { id: 3, name: "Bình", color: "#F7E7A1", emoji: "🦊", role: "manager", removed: false, alertsOff: false };
const member: MemberJson = { id: 4, name: "Na", color: "#C9E0C4", emoji: "🐼", role: "member", removed: false, alertsOff: false };

describe("memberActions", () => {
  test("does not offer actions for the owner or yourself, and offers role-appropriate actions to others", () => {
    expect(memberActions(owner, 2, 1)).toEqual([]);
    expect(memberActions(me, 2, 1)).toEqual([]);
    expect(memberActions(manager, 2, 1)).toEqual(["removeManager", "remove"]);
    expect(memberActions(member, 2, 1)).toEqual(["makeManager", "remove"]);
  });
});

test("shows the alerts-off note when a supplied member has alerts off", () => {
  expect(showAlertsOffNote([owner, member])).toBe(false);
  expect(showAlertsOffNote([{ ...member, alertsOff: true }])).toBe(true);
  expect(showAlertsOffNote([{ ...member, removed: true, alertsOff: true }])).toBe(true);
});
