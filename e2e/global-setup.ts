import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { seedDogChore } from './helpers/server';

// Runs `bun run setup` (as `bun src/setup.ts`, same thing per the contract)
// once against the shared data dir that playwright.config.ts already
// created, then hands the printed family key to every worker through
// process.env — workers are spawned by this same process after globalSetup
// returns, so they inherit it.
export default async function globalSetup() {
  const dataDir = process.env.TOGGLE_E2E_DATA_DIR;
  if (!dataDir) {
    throw new Error('TOGGLE_E2E_DATA_DIR was not set by playwright.config.ts');
  }

  const env = { ...process.env, TOGGLE_TEST: '1', TOGGLE_DATA_DIR: dataDir };
  const result = spawnSync('bun', ['src/setup.ts', 'Smiths'], { env, encoding: 'utf8' });

  if (result.error) {
    throw new Error(`could not run "bun src/setup.ts": ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `"bun src/setup.ts" exited ${result.status}.\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
    );
  }

  const match = result.stdout.match(/https:\/\/doneyet\.me\/join\/(\S+)/);
  if (!match) {
    throw new Error(`setup did not print a family link. stdout was:\n${result.stdout}`);
  }

  process.env.TOGGLE_E2E_FAMILY_KEY = match[1];
  writeFileSync(path.join(dataDir, 'family-key.txt'), match[1]);

  seedDogChore(dataDir);
}
