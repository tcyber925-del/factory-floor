import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';

const OUTPUT_DIR = join(process.cwd(), 'docs/evidence/screenshots');
const MIN_BYTES = 20_000;
const VIEWPORT = { width: 1440, height: 900 };
// The seeded `wi_demo_1` row; the work item uid is deterministic, unlike a
// run uid, so it can be addressed directly.
const WORK_ITEM_UID = 'a1b2c3d4-0001-4000-8000-000000000001';

type Cookies = Awaited<ReturnType<ReturnType<Page['context']>['cookies']>>;

// The demo account is clicked once, in `capture login`, and the resulting
// session is replayed into each later context.
let sessionCookies: Cookies = [];

test.describe.configure({ mode: 'serial' });
test.use({ viewport: VIEWPORT });

test.beforeEach(async ({ page }) => {
  if (sessionCookies.length > 0) await page.context().addCookies(sessionCookies);
});

async function capture(page: Page, name: string) {
  await expect(page.getByText('Something went wrong')).toBeHidden();
  await expect(page.getByRole('alert')).toBeHidden();

  const path = join(OUTPUT_DIR, `${name}.png`);
  await page.screenshot({ path, fullPage: true });

  expect(existsSync(path), `${name}.png was written`).toBe(true);
  expect(statSync(path).size, `${name}.png is larger than ${MIN_BYTES} bytes`).toBeGreaterThan(
    MIN_BYTES,
  );
}

async function captureRoute(page: Page, name: string, route: string, ready: Locator) {
  await page.goto(route);
  await expect(ready).toBeVisible();
  await capture(page, name);
}

test('capture login', async ({ page }) => {
  mkdirSync(OUTPUT_DIR, { recursive: true });

  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in to Factory' })).toBeVisible();
  await capture(page, 'login');

  await page.getByRole('button', { name: /Ada Lovelace/ }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'Waiting on you' })).toBeVisible();
  sessionCookies = await page.context().cookies();
});

test('capture home', async ({ page }) => {
  await captureRoute(page, 'home', '/', page.getByRole('heading', { name: 'Waiting on you' }));
});

test('capture dashboard', async ({ page }) => {
  await captureRoute(
    page,
    'dashboard',
    '/factories/demo-payments',
    page.getByRole('heading', { name: 'Payments', level: 1 }),
  );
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
  const { runs } = (await detail.json()) as { runs: { uid: string }[] };
  const runUid = runs[0]?.uid;
  if (!runUid) throw new Error('the seeded work item has no run to capture');

  await captureRoute(
    page,
    'runs',
    `/runs/${runUid}`,
    page.getByRole('heading', { name: 'Run timeline' }),
  );
});

test('capture automations', async ({ page }) => {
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
