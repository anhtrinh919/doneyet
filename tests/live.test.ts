import { expect, test } from "bun:test";

import { createReplyOrder, LIVE_BACKOFF_START_MS, nextBackoff } from "../web/live";

test("reply order rejects older and duplicate replies after accepting a newer reply", () => {
  const order = createReplyOrder();
  const g = order.next();
  expect(g).toBe(1);
  const w = order.next();
  expect(w).toBe(2);
  expect(order.accept(w)).toBe(true);
  expect(order.accept(g)).toBe(false);
  const g2 = order.next();
  expect(g2).toBe(3);
  expect(order.accept(g2)).toBe(true);
  expect(order.accept(g2)).toBe(false);
});

test("live retry backoff doubles from 2 seconds and caps at 30 seconds", () => {
  expect(LIVE_BACKOFF_START_MS).toBe(2_000);

  const expected = [4_000, 8_000, 16_000, 30_000, 30_000];
  let backoff = LIVE_BACKOFF_START_MS;

  for (const next of expected) {
    backoff = nextBackoff(backoff);
    expect(backoff).toBe(next);
  }
});
