import { expect, test } from '@playwright/test';

async function loginAs(page: import('@playwright/test').Page, name: RegExp) {
  await page.goto('/login');
  await page.getByRole('button', { name }).click();
  await page.waitForURL(/\/$/);
}

test('an admin creates, reveals, rotates, and deletes a secret', async ({ page }) => {
  const suffix = Date.now().toString(36).toUpperCase();
  const name = `E2E_TOKEN_${suffix}`;
  await loginAs(page, /Ada Lovelace/);
  await page.goto('/factories/demo-payments/secrets');

  await expect(page.getByText('GITHUB_TOKEN', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add secret' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Value').fill('first-secret-value');
  await page.getByLabel('Description').fill('Created by the E2E test.');
  await page.getByRole('button', { name: 'Create secret' }).click();

  await expect(page.getByText(name, { exact: true })).toBeVisible();
  await expect(page.getByText('first-secret-value')).toHaveCount(0);
  await page.getByRole('button', { name: `Reveal ${name}` }).click();
  await expect(page.getByLabel(`Value for ${name}`)).toHaveText('first-secret-value');
  await page.getByRole('button', { name: `Hide ${name}` }).click();
  await expect(page.getByText('first-secret-value')).toHaveCount(0);

  await page.getByRole('button', { name: `Edit ${name}` }).click();
  await page.getByLabel('Value').fill('second-secret-value');
  await page.getByRole('button', { name: 'Save secret' }).click();
  await page.getByRole('button', { name: `Reveal ${name}` }).click();
  await expect(page.getByLabel(`Value for ${name}`)).toHaveText('second-secret-value');

  await page.getByRole('button', { name: `Delete ${name}` }).click();
  await page.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.getByText(name, { exact: true })).toHaveCount(0);
});

test('an editor creates an MCP server, attaches it to an agent, and connects a demo integration', async ({ page }) => {
  const suffix = Date.now().toString(36);
  await loginAs(page, /Lin Chen/);

  await page.goto('/factories/demo-payments/mcp');
  await page.getByRole('button', { name: 'Add MCP server' }).click();
  await page.getByLabel('Name').fill(`remote-${suffix}`);
  await page.getByLabel('Transport').selectOption('HTTP');
  await page.getByLabel('URL').fill('http://localhost:7777/mcp');
  await expect(page.getByText('Remote MCP servers can reach internal networks.')).toBeVisible();
  await page.getByRole('button', { name: 'Create MCP server' }).click();
  await expect(page.getByText(`remote-${suffix}`, { exact: true })).toBeVisible();

  await page.goto('/factories/demo-payments/agents/implementer');
  await page.getByRole('tab', { name: 'Tools' }).click();
  await page.getByLabel(`Attach remote-${suffix}`).check();
  await page.getByRole('button', { name: 'Save tools' }).click();
  await expect(page.getByText('Tools updated')).toBeVisible();

  await page.goto('/factories/demo-payments/integrations');
  await expect(page.getByRole('article', { name: 'Slack' })).toBeVisible();
  const teams = page.getByRole('article', { name: 'Teams' });
  if (await teams.count()) {
    await teams.getByRole('button', { name: 'Disconnect Teams' }).click();
    await page.getByRole('button', { name: 'Disconnect' }).click();
    await expect(teams).toHaveCount(0);
  }
  await page.getByRole('button', { name: 'Connect integration' }).click();
  const connectDialog = page.getByRole('dialog');
  await connectDialog.getByLabel('Provider').selectOption('TEAMS');
  await connectDialog.getByLabel('Account').fill('acme');
  await connectDialog.getByRole('button', { name: 'Connect' }).click();
  await expect(teams.getByText('Demo connection', { exact: false })).toBeVisible();
  await teams.getByRole('button', { name: 'Disconnect Teams' }).click();
  await page.getByRole('button', { name: 'Disconnect' }).click();
});

test('a viewer sees read-only secrets, MCP, and integrations', async ({ page }) => {
  await loginAs(page, /Vic Owen/);
  await page.goto('/factories/demo-payments/secrets');
  await expect(page.getByText('Secrets are available to editors and admins.', { exact: false })).toBeVisible();
  await page.goto('/factories/demo-payments/mcp');
  await expect(page.getByRole('button', { name: 'Add MCP server' })).toHaveCount(0);
  await page.goto('/factories/demo-payments/integrations');
  await expect(page.getByRole('button', { name: 'Connect integration' })).toHaveCount(0);
});
