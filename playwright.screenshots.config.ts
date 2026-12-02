import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// The base config points `testDir` at `tests/e2e`, so `npm run test:e2e` never
// sees these captures. Screenshots reuse its two `webServer` entries, which is
// why this is a Playwright config rather than a standalone script.
export default defineConfig({
  ...base,
  testDir: 'tests/screenshots',
  outputDir: 'test-results/screenshots',
  reporter: [['list']],
});
