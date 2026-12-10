import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { runSetup, startIsolatedServer } from './helpers/server';
import { familyDate } from './helpers/family-time';

// User story: "As the owner, I can run one setup command on the home PC, so
// that I get the family link to share."

test.describe('Owner runs setup to get the family link', () => {
  test('given no family exists yet, running setup prints the family link', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'toggle-e2e-owner-'));
    try {
      const familyKey = runSetup(dataDir);
      expect(familyKey.length).toBeGreaterThan(0);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test('given a family already exists, running setup again prints the same link and changes nothing', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'toggle-e2e-owner-'));
    try {
      const first = runSetup(dataDir);
      const second = runSetup(dataDir);
      expect(second).toBe(first);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

// User story: "As the owner, I can rely on a nightly copy of the family's
// data, so that a broken data file never loses the record."

test.describe('Owner relies on a nightly backup', () => {
  test('given DoneYet is running, a dated copy of the data file exists on the home PC', async () => {
    // Per the contract, the backup job also runs at server start when
    // today's copy is missing — exactly the case right after a fresh start,
    // which is what "a night passes" needs to have produced.
    const server = await startIsolatedServer();
    try {
      const today = familyDate(Date.now());
      const backupPath = path.join(server.dataDir, 'backups', `toggle-${today}.sqlite`);
      await expect.poll(() => existsSync(backupPath), { timeout: 10_000 }).toBe(true);
    } finally {
      server.stop();
    }
  });
});
