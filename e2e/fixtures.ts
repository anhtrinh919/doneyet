import { test as base, expect } from '@playwright/test';
import { startIsolatedServer, type IsolatedServer } from './helpers/server';
import { PushInbox } from './helpers/push-inbox';

/**
 * `isolatedServer` — a private family + server for tests that would collide
 * with the rest of the suite on the shared server (marking a feed, since
 * only one mark can exist per (date, slot); controlling the clock).
 *
 * `pushInbox` — a fake push service for tests asserting on alert content.
 */
export const test = base.extend<{ isolatedServer: IsolatedServer; pushInbox: PushInbox }>({
  isolatedServer: async ({}, use) => {
    const server = await startIsolatedServer();
    await use(server);
    server.stop();
  },
  pushInbox: async ({}, use) => {
    const inbox = await PushInbox.start();
    await use(inbox);
    await inbox.close();
  },
});

export { expect };
