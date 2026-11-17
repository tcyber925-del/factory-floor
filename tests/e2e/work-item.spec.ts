import { expect, test } from '@playwright/test';

const REVIEW_ITEM = 'a1b2c3d4-0001-4000-8000-000000000001';

async function loginAda(page: import('@playwright/test').Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: /Ada Lovelace/ }).click();
  // The login POST sets the session cookie; wait for the client-side redirect
  // before navigating again or the next request races ahead of the cookie.
  await page.waitForURL(/\/$/);
}

test('the work item shows its stage, checkpoint, and conversation', async ({ page }) => {
  await loginAda(page);
  await page.goto(`/work-items/${REVIEW_ITEM}`);

  await expect(page.getByRole('heading', { name: 'Add idempotency keys to refunds', level: 1 })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Stage timeline' })).toBeVisible();
  await expect(page.getByText('PR review', { exact: false })).toBeVisible();
  await expect(
    page.getByText('Triage is done and the implementation is ready for review. The pull request is open.'),
  ).toBeVisible();
  await expect(page.getByText('Waiting on human', { exact: true })).toBeVisible();
});

test('a reply is stored and survives a reload', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const reply = `Please add a regression test for partial refunds (${suffix}).`;
  await loginAda(page);
  await page.goto(`/work-items/${REVIEW_ITEM}`);

  await page.getByLabel('Reply').fill(reply);
  await page.getByRole('button', { name: 'Send reply' }).click();
  await expect(page.getByText(reply)).toBeVisible();

  await page.reload();
  await expect(page.getByText(reply)).toBeVisible();
});

test('a second tab receives the reply over SSE', async ({ page, context }) => {
  const suffix = Date.now().toString(36);
  const reply = `Live update from the second tab (${suffix}).`;
  await loginAda(page);
  await page.goto(`/work-items/${REVIEW_ITEM}`);
  const second = await context.newPage();
  await second.goto(`/work-items/${REVIEW_ITEM}`);

  await second.getByLabel('Reply').fill(reply);
  await second.getByRole('button', { name: 'Send reply' }).click();
  await expect(page.getByText(reply)).toBeVisible({ timeout: 10_000 });
});

test('a viewer can read but cannot reply', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: /Vic Owen/ }).click();
  await page.waitForURL(/\/$/);
  await page.goto(`/work-items/${REVIEW_ITEM}`);

  await expect(page.getByRole('heading', { name: 'Add idempotency keys to refunds', level: 1 })).toBeVisible();
  await expect(page.getByText('Viewers can read but not reply.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send reply' })).toHaveCount(0);
});
