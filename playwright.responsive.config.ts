import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// The base config points `testDir` at `tests/e2e`, so `npm run test:e2e` never
// sees this suite. The five core pages reuse the base config's two `webServer`
// entries so the pass runs against the same isolated `data/e2e` database.
//
// `reuseExistingServer` must stay false: the base config reuses a running
// server locally, so a developer with `npm run dev` up would have the pass read
// their `data/factory.db` instead of the throwaway `data/e2e` database.
const webServer = Array.isArray(base.webServer)
  ? base.webServer.map((server) => ({ ...server, reuseExistingServer: false }))
  : base.webServer && { ...base.webServer, reuseExistingServer: false };

export default defineConfig({
  ...base,
  testDir: 'tests/responsive',
  outputDir: 'test-results/responsive',
  reporter: [['list']],
  webServer,
});
