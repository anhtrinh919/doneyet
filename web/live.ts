export const LIVE_BACKOFF_START_MS = 2_000;

export function createReplyOrder() {
  let last = 0;
  let applied = 0;
  return {
    next(): number {
      return ++last;
    },
    accept(n: number): boolean {
      if (n <= applied) return false;
      applied = n;
      return true;
    },
  };
}

export function nextBackoff(ms: number): number {
  return Math.min(ms * 2, 30_000);
}
