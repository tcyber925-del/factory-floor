import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';

const OUTPUT_DIR = join(process.cwd(), 'docs/evidence/screenshots');
const MIN_BYTES = 20_000;
const VIEWPORT = { width: 1440, height: 900 };
// The seeded `wi_demo_1` row; the work item uid is deterministic, unlike a
// run uid, so it can be addressed directly.
const WORK_ITEM_UID = 'a1b2c3d4-0001-4000-8000-000000000001';

// Inline query failures are plain <p> elements, so `role="alert"` alone misses
// them. Keep this list aligned with the route error copy.
const ERROR_COPY =
  /Something went wrong|Could not load|Failed to load|(?:Run|Work item|Factory|Agent) not found/i;

type Cookies = Awaited<ReturnType<ReturnType<Page['context']>['cookies']>>;

let sessionCookies: Cookies = [];

test.describe.configure({ mode: 'serial' });
test.use({ viewport: VIEWPORT });

// Log in once per run, including a filtered run such as
// `-g 'capture dashboard'`. The `request` fixture shares the web server's
// origin, so its session cookie is valid for the page contexts below.
test.beforeAll(async ({ request }) => {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const response = await request.post('/api/app/login', {
    data: { email: 'ada@acme.dev', password: 'factory' },
  });
  expect(response.ok(), `demo login failed with ${response.status()}`).toBe(true);
  sessionCookies = (await request.storageState()).cookies;
});

test.beforeEach(async ({ page }) => {
  if (sessionCookies.length > 0) await page.context().addCookies(sessionCookies);
});

async function capture(page: Page, name: string) {
  // Count assertions avoid strict-mode failures when a page renders more than
  // one matching node, and still fail cleanly when any error copy is visible.
  await expect(page.getByText(ERROR_COPY)).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);

  const path = join(OUTPUT_DIR, `${name}.png`);
  await page.screenshot({ path, fullPage: true });

  expect(existsSync(path), `${name}.png was written`).toBe(true);
  expect(statSync(path).size, `${name}.png is larger than ${MIN_BYTES} bytes`).toBeGreaterThan(
    MIN_BYTES,
  );
}

async function captureRoute(page: Page, name: string, route: string, ready: Locator | Locator[]) {
  await page.goto(route);
  for (const locator of Array.isArray(ready) ? ready : [ready]) {
    await expect(locator).toBeVisible();
  }
  await capture(page, name);
}

function firstRunUid(payload: unknown): string {
  if (typeof payload !== 'object' || payload === null || !('runs' in payload)) {
    throw new Error('work-item response has no runs array');
  }
  const runs = payload.runs;
  if (!Array.isArray(runs) || runs.length === 0) {
    throw new Error('the seeded work item has no run to capture');
  }
  const run = runs[0];
  if (typeof run !== 'object' || run === null || !('uid' in run) || typeof run.uid !== 'string') {
    throw new Error('the seeded run has no uid');
  }
  return run.uid;
}

test('capture login', async ({ browser }) => {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: VIEWPORT,
  });
  const page = await context.newPage();

  try {
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Sign in to Factory' })).toBeVisible();
    await capture(page, 'login');
  } finally {
    await context.close();
  }
});

test('capture home', async ({ page }) => {
  const factories = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Factories' }) });

  await captureRoute(page, 'home', '/', [
    page.getByText('Add idempotency keys to refunds', { exact: true }).first(),
    page.getByText('Spec Review', { exact: true }).first(),
    factories.getByText('Ship payments changes with reviewed pull requests.', { exact: true }),
  ]);
});

test('capture dashboard', async ({ page }) => {
  const stats = page
    .locator('section')
    .filter({ has: page.getByText('Open work items', { exact: true }) });
  const recent = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Recent work' }) });

  await page.goto('/factories/demo-payments');
  await expect(page.getByTestId('metric-total-runs')).toHaveText(/^[1-9]\d*$/);
  await expect(stats.getByText(/^[1-9]\d*$/)).toHaveCount(4);
  await expect(page.getByRole('link', { name: 'Open definition' })).toBeVisible();
  await expect(recent.getByText('Add idempotency keys to refunds', { exact: true })).toBeVisible();
  await expect(page.getByText('labeled-issue', { exact: true })).toBeVisible();
  await expect(page.getByText('sentry-alerts', { exact: true })).toBeVisible();
  await capture(page, 'dashboard');
});

test('capture agents', async ({ page }) => {
  await captureRoute(
    page,
    'agents',
    '/factories/demo-payments/agents',
    page.getByText('foreman', { exact: true }),
  );
});

test('capture work item', async ({ page }) => {
  await captureRoute(
    page,
    'work-item',
    `/work-items/${WORK_ITEM_UID}`,
    page.getByRole('heading', { name: 'Add idempotency keys to refunds', level: 1 }),
  );
});

test('capture runs', async ({ page }) => {
  const detail = await page.request.get(`/api/app/work-items/${WORK_ITEM_UID}`);
  expect(detail.ok()).toBe(true);
  const runUid = firstRunUid(await detail.json());

  await captureRoute(
    page,
    'runs',
    `/runs/${runUid}`,
    page.getByRole('heading', { name: 'Add idempotency keys to refunds', level: 1 }),
  );
});

test('capture automations', async ({ page }) => {
  // `automations.png` shows the tab row twice: `AppShell` and `FactoryAutomations`
  // both render `FactoryNav`. That is a pre-existing UI defect, not fixed here.
  await captureRoute(
    page,
    'automations',
    '/factories/demo-payments/automations',
    page.getByText('labeled-issue', { exact: true }),
  );
});

test('capture benchmarks', async ({ page }) => {
  await captureRoute(
    page,
    'benchmarks',
    '/factories/demo-payments/benchmarks',
    page.getByText('Implementer harness comparison', { exact: true }),
  );
});
