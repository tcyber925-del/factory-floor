import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// The base config points `testDir` at `tests/e2e`, so `npm run test:e2e` never
// sees these captures. Screenshots reuse its two `webServer` entries, which is
// why this is a Playwright config rather than a standalone script.
//
// `reuseExistingServer` must stay false: the base config reuses a running
// server locally, so a developer with `npm run dev` up would have the captures
// read their `data/factory.db` instead of the isolated `data/e2e` database.
const webServer = Array.isArray(base.webServer)
  ? base.webServer.map((server) => ({ ...server, reuseExistingServer: false }))
  : base.webServer && { ...base.webServer, reuseExistingServer: false };

export default defineConfig({
  ...base,
  testDir: 'tests/screenshots',
  outputDir: 'test-results/screenshots',
  reporter: [['list']],
  webServer,
});
