import { expect, test } from '@playwright/test';

async function login(page: import('@playwright/test').Page, name: RegExp) {
  await page.goto('/login');
  await page.getByRole('button', { name }).click();
  // The login POST sets the session cookie; wait for the client-side redirect
  // before navigating again or the next request races ahead of the cookie.
  await page.waitForURL(/\/$/);
}

test('an editor creates a factory with the wizard and edits its settings', async ({ page }) => {
  const suffix = Date.now().toString(36);
  await login(page, /Lin Chen/);
  await page.goto('/factories/new');

  await page.getByLabel('Owner').fill('acme');
  await page.getByLabel('Repository').fill(`wizard-${suffix}`);
  await page.getByRole('button', { name: 'Continue' }).click();

  await page.getByLabel('Factory name').fill(`Wizard ${suffix}`);
  await page.getByLabel('Description').fill('A factory created by the end-to-end test.');
  await page.getByRole('button', { name: 'Continue' }).click();

  await page.getByLabel('Triage').check();
  await page.getByLabel('Review').check();
  await page.getByRole('button', { name: 'Create factory' }).click();

  await expect(page).toHaveURL(/\/factories\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: `Wizard ${suffix}`, level: 1 })).toBeVisible();
  const uid = new URL(page.url()).pathname.split('/').pop()!;

  await page.goto(`/factories/${uid}/settings`);
  await page.getByLabel('Description').fill('Updated by the settings test.');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Factory updated')).toBeVisible();

  await page.getByRole('button', { name: 'Add repository' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Owner').fill('acme');
  await dialog.getByLabel('Repository').fill('settings-extra');
  await page.getByRole('button', { name: 'Save repository' }).click();
  await expect(page.getByText('settings-extra')).toBeVisible();

  await page.getByRole('button', { name: 'Delete factory' }).click();
  await page.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page).toHaveURL(/\/$/);
});

test('an admin grants a factory role from settings', async ({ page }) => {
  const suffix = Date.now().toString(36);
  await login(page, /Ada Lovelace/);
  await page.goto('/factories/new');
  await page.getByLabel('Owner').fill('acme');
  await page.getByLabel('Repository').fill(`access-${suffix}`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Factory name').fill(`Access ${suffix}`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Create factory' }).click();
  await expect(page).toHaveURL(/\/factories\/[0-9a-f-]{36}$/);
  const uid = new URL(page.url()).pathname.split('/').pop()!;

  await page.goto(`/factories/${uid}/settings`);
  await page.getByRole('combobox', { name: 'Role for Vic Owen' }).selectOption('EDITOR');
  await page.getByRole('button', { name: 'Update role for Vic Owen' }).click();
  await expect(page.getByText('Access updated')).toBeVisible();

  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Switch to Vic Owen' }).click();
  await page.goto(`/factories/${uid}/settings`);
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeVisible();
});

test('a viewer sees settings read-only', async ({ page }) => {
  await login(page, /Vic Owen/);
  await page.goto('/factories/demo-payments/settings');
  await expect(page.getByText('Read only', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
});
