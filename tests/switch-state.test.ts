import { describe, expect, test } from "bun:test";

import { switchState } from "../web/screens/FeedSwitch";

const ME = 1;
const OTHER = 2;
const MINE = { memberId: ME, markedAt: 1000 };
const THEIRS = { memberId: OTHER, markedAt: 2000 };

describe("switchState", () => {
  // Not pending — the slot's own mark decides.
  test("no mark, not pending -> off", () => {
    expect(switchState(null, ME, null)).toBe("off");
  });
  test("my mark, not pending -> mine", () => {
    expect(switchState(MINE, ME, null)).toBe("mine");
  });
  test("someone else's mark, not pending -> theirs", () => {
    expect(switchState(THEIRS, ME, null)).toBe("theirs");
  });

  // pending: 'marking' always shows saving, whatever the slot currently holds.
  test("no mark, marking -> saving", () => {
    expect(switchState(null, ME, "marking")).toBe("saving");
  });
  test("my mark, marking -> saving", () => {
    expect(switchState(MINE, ME, "marking")).toBe("saving");
  });
  test("someone else's mark, marking -> saving", () => {
    expect(switchState(THEIRS, ME, "marking")).toBe("saving");
  });

  // pending: 'undoing' always shows undoing, whatever the slot currently holds.
  test("no mark, undoing -> undoing", () => {
    expect(switchState(null, ME, "undoing")).toBe("undoing");
  });
  test("my mark, undoing -> undoing", () => {
    expect(switchState(MINE, ME, "undoing")).toBe("undoing");
  });
  test("someone else's mark, undoing -> undoing", () => {
    expect(switchState(THEIRS, ME, "undoing")).toBe("undoing");
  });
});
