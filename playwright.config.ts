import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  retries: 0,
  workers: 1,
  // The default CI reporter (`dot`) writes no report directory, which would
  // make the workflow's artifact upload a no-op.
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: 'http://localhost:5173', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  // The API and the web server are started as two entries so the API is up
  // before the browser makes its first request: the web server answers long
  // before the API has finished booting, and the proxy would reject the calls.
  webServer: [
    {
      // The suite asserts that seeded items appear in "Recent work", which is
      // the top five by `updatedAt`. Every spec that creates a work item stamps
      // it with `now`, so rows left behind by an earlier run outrank the seeded
      // ones. A dedicated database, wiped before the API boots, keeps runs
      // independent and leaves the developer's `data/factory.db` alone.
      command: 'rm -rf data/e2e && npm run dev:api',
      url: 'http://127.0.0.1:3001/api/health',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { DATABASE_URL: 'file:./data/e2e/factory.db' },
    },
    {
      command: 'npm run dev:web',
      url: 'http://localhost:5173/login',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});
