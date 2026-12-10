import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { now as currentTime, localDate, msUntilWallClock, serverTimeZone } from "./time";

type BackupOptions = {
  db: Database;
  dataDir: string;
  log?: (line: string) => void;
  now?: () => number;
};

function sqliteString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** Time until the next 03:00 on the server's wall clock (its TZ). */
export function msUntilNext0300(nowMs: number): number {
  return msUntilWallClock(nowMs, 3 * 60, serverTimeZone());
}

export function startBackups(opts: BackupOptions): { stop(): void; runNow(): boolean } {
  const log = opts.log ?? console.error;
  const clock = opts.now ?? currentTime;
  const backupsDir = join(opts.dataDir, "backups");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  function runNow(): boolean {
    const outputPath = join(backupsDir, `toggle-${localDate(clock(), serverTimeZone())}.sqlite`);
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
