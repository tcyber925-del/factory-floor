import { expect, test } from '@playwright/test';

async function signInAsAda(page: import('@playwright/test').Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: /Ada Lovelace/ }).click();
  await expect(page).toHaveURL(/\/$/);
}

test('the factory overview shows the intake group', async ({ page }) => {
  await signInAsAda(page);
  await page.getByRole('link', { name: /Factory Admin Payments/ }).click();

  await expect(page.getByRole('heading', { name: 'Intake' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Automations' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Webhooks' })).toBeVisible();
});

test('an editor can create an automation and land on its detail page', async ({ page }) => {
  await signInAsAda(page);
  await page.goto('/factories/demo-payments/automations');

  await expect(page.getByRole('heading', { name: 'Automations', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: 'New automation' }).click();
  await page.getByLabel('Name').fill('E2E watching PRs');
  await page.getByLabel('Provider').selectOption('github');
  await page.getByLabel('Event').fill('pull_request.opened');
  await page.getByLabel('Prompt').fill('Review this pull request and report the risks.');
  await page.getByRole('button', { name: 'Create automation' }).click();

  await expect(page.getByText('Automation created')).toBeVisible();
  await page.getByRole('link', { name: 'E2E watching PRs' }).click();

  await expect(page.getByRole('heading', { name: 'E2E watching PRs', level: 1 })).toBeVisible();
  await expect(page.getByText('pull_request.opened')).toBeVisible();
  await expect(page.getByText('Review this pull request and report the risks.')).toBeVisible();
});

test('a schedule can be added with a next-run preview', async ({ page }) => {
  await signInAsAda(page);
  await page.goto('/factories/demo-payments/automations');

  await page.getByRole('button', { name: 'New automation' }).click();
  await page.getByLabel('Name').fill('E2E nightly triage');
  await page.getByLabel('Provider').selectOption('schedule');
  await page.getByLabel('Event').fill('tick');
  await page.getByLabel('Prompt').fill('Triage anything that has gone stale.');
  await page.getByRole('button', { name: 'Create automation' }).click();
  await page.getByRole('link', { name: 'E2E nightly triage' }).click();

  await page.getByLabel('Cron expression (UTC)').fill('0 9 * * *');
  await expect(page.getByText(/Next run:/)).toBeVisible();

  await page.getByRole('button', { name: 'Create schedule' }).click();
  await expect(page.getByText('Schedule saved')).toBeVisible();
  await expect(page.getByText('0 9 * * *')).toBeVisible();
});

test('the schedule preview rejects a malformed expression before the request', async ({ page }) => {
  await signInAsAda(page);
  await page.goto('/factories/demo-payments/automations');

  await page.getByRole('button', { name: 'New automation' }).click();
  await page.getByLabel('Name').fill('E2E bad cron');
  await page.getByLabel('Provider').selectOption('schedule');
  await page.getByLabel('Event').fill('tick');
  await page.getByLabel('Prompt').fill('Never runs.');
  await page.getByRole('button', { name: 'Create automation' }).click();
  await page.getByRole('link', { name: 'E2E bad cron' }).click();

  await page.getByLabel('Cron expression (UTC)').fill('not a cron');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText(/five fields/i);
});

test('a webhook is created with a token shown exactly once', async ({ page }) => {
  await signInAsAda(page);
  await page.goto('/factories/demo-payments/webhooks');

  await expect(page.getByRole('heading', { name: 'Webhooks', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: 'New webhook' }).click();
  await page.getByLabel('Name').fill('E2E build hook');
  await page.getByLabel('Authentication').selectOption('url_token');
  await page.getByRole('button', { name: 'Create webhook' }).click();

  await expect(page.getByRole('heading', { name: 'Copy the URL token now' })).toBeVisible();
  const token = await page.getByLabel('Webhook URL token').textContent();
  expect(token?.trim().length ?? 0).toBeGreaterThan(20);

  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('link', { name: 'E2E build hook' })).toBeVisible();

  await page.getByRole('link', { name: 'E2E build hook' }).click();
  await expect(page.getByLabel('Webhook URL token')).toHaveCount(0);
});

test('a viewer can read automations but sees no create control', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: /Vic Owen/ }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/factories/demo-payments/automations');

  await expect(page.getByRole('heading', { name: 'Automations', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New automation' })).toHaveCount(0);
});
