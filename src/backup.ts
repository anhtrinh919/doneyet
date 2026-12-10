import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { now as currentTime, vnDate } from "./time";

const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1_000;
const ONE_DAY_MS = 24 * 60 * 60 * 1_000;

type BackupOptions = {
  db: Database;
  dataDir: string;
  log?: (line: string) => void;
  now?: () => number;
};

function sqliteString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export function msUntilNext0300(nowMs: number): number {
  const vietnamTime = new Date(nowMs + VIETNAM_OFFSET_MS);
  let next = Date.UTC(
    vietnamTime.getUTCFullYear(),
    vietnamTime.getUTCMonth(),
    vietnamTime.getUTCDate(),
    3,
  ) - VIETNAM_OFFSET_MS;
  if (next <= nowMs) next += ONE_DAY_MS;
  return next - nowMs;
}

export function startBackups(opts: BackupOptions): { stop(): void; runNow(): boolean } {
  const log = opts.log ?? console.error;
  const clock = opts.now ?? currentTime;
  const backupsDir = join(opts.dataDir, "backups");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  function runNow(): boolean {
    const outputPath = join(backupsDir, `toggle-${vnDate(clock())}.sqlite`);
    if (existsSync(outputPath)) return false;

    try {
      mkdirSync(backupsDir, { recursive: true });
      if (existsSync(outputPath)) return false;
      opts.db.run(`VACUUM INTO ${sqliteString(outputPath)}`);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`BACKUP_FAILED ${message}`);
      return false;
    }
  }

  function schedule(): void {
    timer = setTimeout(() => {
      timer = undefined;
      if (stopped) return;
      runNow();
      schedule();
    }, msUntilNext0300(clock()));
  }

  runNow();
  schedule();

  return {
    stop() {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
    runNow,
  };
}
