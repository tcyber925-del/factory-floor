import { expect, test } from '@playwright/test';

test('Ada can log in, see factories, and log out', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: /Ada Lovelace/ }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'Waiting on you' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Payments' })).toBeVisible();
  await expect(page.getByText('Local demo — data stays on this machine.')).toBeVisible();

  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test('Vic sees the viewer role', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: /Vic Owen/ }).click();

  await expect(page).toHaveURL(/\/$/);
  const header = page.getByRole('banner');
  await expect(header.getByText('Vic Owen')).toBeVisible();
  await expect(header.getByText('Viewer', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Payments' })).toBeVisible();
});

test('A signed-out visitor is sent to the login page', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in to Factory' })).toBeVisible();

  await page.goto('/factories/demo-payments');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in to Factory' })).toBeVisible();
});

test('A signed-out visitor cannot get back into the app after logging out', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: /Ada Lovelace/ }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);

  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in to Factory' })).toBeVisible();
});
