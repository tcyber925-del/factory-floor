import { expect, test, type Page } from '@playwright/test';

const API = 'http://127.0.0.1:3001';

async function loginAs(page: Page, name: RegExp) {
  // /login redirects a signed-in visitor, so switching users needs a clean jar.
  await page.context().clearCookies();
  await page.goto('/login');
  await page.getByRole('button', { name }).click();
  await page.waitForURL(/\/$/);
}

async function createWorkItemAtGate(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: 'New work item' }).click();
  await page.getByLabel('Factory').selectOption({ label: 'Payments' });
  await page.getByLabel('Title').fill(title);
  await page
    .getByLabel('Prompt')
    .fill('Reject a duplicate idempotency key on the refund endpoint with a clear error.');
  await page.getByLabel('Priority').selectOption('MEDIUM');
  await page.getByRole('button', { name: 'Create work item' }).click();
  await page.getByRole('link', { name: new RegExp(title) }).click();
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
  await expect(page.getByText('Checkpoint: Spec approval')).toBeVisible({
    timeout: 60_000,
  });
}

test('approving the spec advances the item and opens a pull request', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const title = `Approve spec ${suffix}`;

  await loginAs(page, /Ada Lovelace/);
  await createWorkItemAtGate(page, title);

  await page.getByRole('button', { name: 'Approve spec' }).click();
  await expect(page.getByText('Implement', { exact: false }).first()).toBeVisible({
    timeout: 60_000,
  });

  // The demo implementer opens a PR, which the gate action bar then offers to merge.
  await expect(page.getByRole('button', { name: 'Merge pull request' })).toBeVisible({
    timeout: 90_000,
  });
});

test('a viewer sees no gate controls', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const title = `Viewer gate ${suffix}`;

  await loginAs(page, /Ada Lovelace/);
  await createWorkItemAtGate(page, title);
  const url = page.url();

  await loginAs(page, /Vic Owen/);
  await page.goto(url);
  await expect(page.getByText('Checkpoint: Spec approval')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve spec' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Request changes' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Merge pull request' })).toHaveCount(0);
});

test('the gate endpoints require a session, not just a request', async ({ request }) => {
  // Agent prohibition itself is proved in tests/api/gates.test.ts with a real
  // agent API key (the demo seed issues none). What the browser can prove is
  // that an unauthenticated call never reaches a gate handler.
  const attempt = await request.post(`${API}/api/app/work-items/anything/merge`, { data: {} });
  expect(attempt.status()).toBe(401);
  const approve = await request.post(`${API}/api/app/work-items/anything/approve-spec`, {
    data: {},
  });
  expect(approve.status()).toBe(401);
});
