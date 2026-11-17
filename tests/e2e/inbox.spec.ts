import { expect, test } from '@playwright/test';

test('the inbox groups seeded work and creates a new item', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const title = `Clarify the quickstart ${suffix}`;
  await page.goto('/login');
  await page.getByRole('button', { name: /Ada Lovelace/ }).click();

  await expect(page.getByRole('heading', { name: 'Waiting on you' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Add idempotency keys to refunds/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Blocked', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'New work item' }).click();
  await page.getByLabel('Factory').selectOption({ label: 'Docs' });
  await page.getByLabel('Title').fill(title);
  await page
    .getByLabel('Prompt')
    .fill('Rewrite the quickstart so a new user can run the app in five minutes.');
  await page.getByLabel('Priority').selectOption('MEDIUM');
  await page.getByRole('button', { name: 'Create work item' }).click();

  await expect(page.getByRole('link', { name: new RegExp(title) })).toBeVisible();
});

test('the factory dashboard shows configuration and recent work', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: /Ada Lovelace/ }).click();
  await page
    .getByRole('navigation', { name: 'Factories' })
    .getByRole('link', { name: 'Payments' })
    .click();

  await expect(page.getByRole('heading', { name: 'Payments', level: 1 })).toBeVisible();
  await expect(page.getByText('Open work items')).toBeVisible();
  await expect(page.getByText('Definition health')).toBeVisible();
  await expect(page.getByRole('link', { name: /Fix timezone bug in invoice PDF/ })).toBeVisible();
});

test('the command palette searches factories and work items', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: /Ada Lovelace/ }).click();
  // Wait for the shell to mount so its global ⌘K listener is attached before
  // the keypress, otherwise the shortcut is dropped.
  await expect(page.getByRole('heading', { name: 'Waiting on you' })).toBeVisible();
  await page.keyboard.press('Control+K');
  await page.getByRole('combobox', { name: 'Search' }).fill('invoice');
  await expect(page.getByRole('option', { name: /Fix timezone bug in invoice PDF/ })).toBeVisible();
  await page.getByRole('option', { name: /Fix timezone bug in invoice PDF/ }).click();
  await expect(page).toHaveURL(/\/work-items\/a1b2c3d4-0002-4000-8000-000000000002$/);
});
