import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// Best-practice rules are deliberately absent: they are advisory and would make
// the gate churn. The four tags below are the rule set the design fixes.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const BLOCKING_IMPACTS = ['serious', 'critical'];

type Cookies = Awaited<ReturnType<ReturnType<Page['context']>['cookies']>>;

let sessionCookies: Cookies = [];
let workItemUid = '';
let runUid = '';

test.describe.configure({ mode: 'serial' });

// Log in once per run so the audited pages render real, seeded content. The
// `request` fixture shares the web server's origin, so its session cookie is
// valid for the page contexts below.
test.beforeAll(async ({ request }) => {
  const login = await request.post('/api/app/login', {
    data: { email: 'ada@acme.dev', password: 'factory' },
  });
  expect(login.ok(), `demo login failed with ${login.status()}`).toBe(true);
  sessionCookies = (await request.storageState()).cookies;

  const list = await request.get('/api/app/work-items?limit=200&factory=demo-payments');
  expect(list.ok()).toBe(true);
  const payload = (await list.json()) as { workItems?: { uid?: string; title?: string }[] };
  const seeded = (payload.workItems ?? []).find(
    (item) => item.title === 'Add idempotency keys to refunds' && item.uid,
  );
  expect(seeded?.uid, 'the seeded work item was not found').toBeTruthy();
  workItemUid = seeded?.uid ?? '';

  const detail = await request.get(`/api/app/work-items/${workItemUid}`);
  expect(detail.ok()).toBe(true);
  const runs = ((await detail.json()) as { runs?: { uid?: string }[] }).runs ?? [];
  runUid = runs[0]?.uid ?? '';
  expect(runUid, 'the seeded work item has no run to audit').toBeTruthy();
});

test.beforeEach(async ({ page }) => {
  if (sessionCookies.length > 0) await page.context().addCookies(sessionCookies);
});

async function audit(page: Page, name: string) {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const blocking = results.violations
    .filter((violation) => BLOCKING_IMPACTS.includes(violation.impact ?? ''))
    .map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      nodes: violation.nodes.map((node) => ({
        target: node.target.join(' '),
        html: node.html,
      })),
    }));

  expect(blocking, `${name} has serious or critical axe violations`).toEqual([]);
}

test('login page has no serious or critical violations', async ({ browser }) => {
  // The login page is audited signed out, so it needs its own context.
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await context.newPage();

  try {
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Sign in to Factory' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Ada/ })).toBeVisible();
    await audit(page, 'login');
  } finally {
    await context.close();
  }
});

test('home page has no serious or critical violations', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Waiting on you' })).toBeVisible();
  await expect(
    page.getByText('Add idempotency keys to refunds', { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Factories' })).toBeVisible();
  await audit(page, 'home');
});

test('work item page has no serious or critical violations', async ({ page }) => {
  await page.goto(`/work-items/${workItemUid}`);
  await expect(page.getByRole('heading', { name: 'Add idempotency keys to refunds' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Conversation' })).toBeVisible();
  await expect(page.getByText('Progress', { exact: true })).toBeVisible();
  await audit(page, 'work item');
});

test('run page has no serious or critical violations', async ({ page }) => {
  await page.goto(`/runs/${runUid}`);
  await expect(page.getByRole('heading', { name: 'Add idempotency keys to refunds' })).toBeVisible();
  await expect(page.getByTestId('run-harness')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Run timeline' })).toBeVisible();
  await audit(page, 'run');
});

test('dashboard page has no serious or critical violations', async ({ page }) => {
  await page.goto('/factories/demo-payments');
  await expect(page.getByTestId('metric-total-runs')).toHaveText(/^[1-9]\d*$/);
  await expect(page.getByRole('heading', { name: 'Measurement' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recent work' })).toBeVisible();
  await expect(
    page.getByText('Add idempotency keys to refunds', { exact: true }).first(),
  ).toBeVisible();
  await audit(page, 'dashboard');
});
