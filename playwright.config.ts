import { defineConfig, devices } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SHARED_PORT } from './e2e/helpers/shared-server';

// The shared server's data dir is created here (config-load time) so both
// globalSetup (which runs `bun src/setup.ts` against it) and the webServer
// (which runs `bun src/server.ts` against it) agree on the same path.
// ponytail: one shared family for most specs; tests that would collide on
// it (marking a feed, clock control) spin their own isolated server via
// e2e/helpers/server.ts instead of adding per-suite sharding here.
export const SHARED_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'toggle-e2e-shared-'));
process.env.TOGGLE_E2E_DATA_DIR = SHARED_DATA_DIR;
// Setup and families started without a zone take the server's zone; every
// spawned server and setup inherits this, and the browser below matches it,
// so the specs' UTC+7 clock math (e2e/helpers/family-time.ts) holds on any host.
const FAMILY_TIME_ZONE = 'Asia/Ho_Chi_Minh';
process.env.TZ = FAMILY_TIME_ZONE;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list']],
  globalSetup: './e2e/global-setup.ts',
  use: {
    baseURL: `http://localhost:${SHARED_PORT}`,
    trace: 'on-first-retry',
    timezoneId: FAMILY_TIME_ZONE,
  },
  webServer: {
    command: 'bun src/server.ts',
    url: `http://localhost:${SHARED_PORT}`,
    reuseExistingServer: false,
    env: {
      PORT: String(SHARED_PORT),
      TOGGLE_TEST: '1',
      TOGGLE_DATA_DIR: SHARED_DATA_DIR,
      TZ: FAMILY_TIME_ZONE,
    },
    timeout: 20_000,
  },
  projects: [
    {
      // Only Chromium is cached locally, so phone emulation is a viewport +
      // UA spoof on Chromium rather than real WebKit. Product UA-sniffing
      // (BR-43, BR-58, BR-71) reads navigator.userAgent text, not the
      // engine, so this still exercises that logic. Individual specs
      // override userAgent via test.use() when a story needs iPhone vs
      // Android specifically.
      name: 'phone',
      testIgnore: ['**/laptop.spec.ts'],
      use: {
        browserName: 'chromium',
        // Default headless shell reports Notification.permission as "denied"
        // on a fresh page; the full Chromium build reports "default" like a
        // real phone, which the alerts-banner story depends on.
        channel: 'chromium',
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36',
      },
    },
    {
      // Only the laptop-browser story (spec 35) is laptop-specific; every
      // other criterion is a phone story in user-stories.md, so it alone
      // runs in this project — otherwise every criterion would double-run
      // under both projects.
      name: 'laptop',
      testMatch: ['**/laptop.spec.ts'],
      use: {
        ...devices['Desktop Chrome'],
        // Same reason as the phone project: the headless shell always
        // reports Notification.permission as "denied", so use the full
        // Chromium build to match real-browser behavior.
        channel: 'chromium',
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
});
