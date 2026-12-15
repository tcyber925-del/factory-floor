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

test('live mode shows an email and password form instead of demo accounts', async ({ page }) => {
  await page.route('**/api/app/config', (route) =>
    route.fulfill({ json: { demoMode: false } }),
  );
  await page.goto('/login');

  await expect(page.getByLabel('Email')).toBeVisible();
  await expect(page.getByLabel('Password')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText('Local demo — data stays on this machine.')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Ada Lovelace/ })).toHaveCount(0);

  await page.getByLabel('Email').fill('ada@acme.dev');
  await page.getByLabel('Password').fill('factory');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goto('/');
  await expect(page.getByText('Local demo — data stays on this machine.')).toHaveCount(0);
});

test('shows a retryable error when the sign-in mode cannot be loaded', async ({ page }) => {
  let attempts = 0;
  await page.route('**/api/app/config', (route) => {
    attempts += 1;
    return attempts === 1
      ? route.fulfill({ status: 500, json: { error: { code: 'internal_error', message: 'boom' } } })
      : route.fulfill({ json: { demoMode: true } });
  });
  await page.goto('/login');

  await expect(page.getByText('Could not load sign-in options.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  await expect(page.getByLabel('Email')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Ada Lovelace/ })).toHaveCount(0);

  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('button', { name: /Ada Lovelace/ })).toBeVisible();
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
