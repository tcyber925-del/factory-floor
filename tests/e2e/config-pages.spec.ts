import { expect, test } from '@playwright/test';

async function loginAda(page: import('@playwright/test').Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: /Ada Lovelace/ }).click();
  // The login POST sets the session cookie; wait for the client-side redirect
  // before navigating again or the next request races ahead of the cookie.
  await page.waitForURL(/\/$/);
}

test('an editor creates an agent and edits its prompt', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const name = `release-captain-${suffix}`;
  // The demo database persists between runs, so the display name carries the
  // suffix too; otherwise a second run matches two "Release captain" links.
  const displayName = `Release captain ${suffix}`;
  await loginAda(page);
  await page.goto('/factories/demo-payments/agents');

  await expect(page.getByRole('heading', { name: 'Agents', level: 1 })).toBeVisible();
  await expect(page.getByText('foreman', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Add agent' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByLabel('Display name').fill(displayName);
  await dialog.getByLabel('Agent type').selectOption('CUSTOM');
  await dialog.getByLabel('Description').fill('Cuts releases.');
  await dialog.getByLabel('Instructions').fill('Prepare the release notes and tag the build.');
  await page.getByRole('button', { name: 'Create agent' }).click();

  await expect(page.getByRole('link', { name: new RegExp(displayName) })).toBeVisible();
  await page.getByRole('link', { name: new RegExp(displayName) }).click();
  await page.getByLabel('Instructions').fill('Prepare the release notes, tag the build, and attach the changelog.');
  await page.getByRole('button', { name: 'Save agent' }).click();
  await expect(page.getByText('Agent updated')).toBeVisible();
});

test('saving an inherited agent leaves model and harness unset', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const name = `inherited-${suffix}`;
  await loginAda(page);

  // The create form always sends a model, so seed the inherited agent through
  // the API, which accepts both sides null.
  const created = await page.request.post('/api/app/factories/demo-payments/agents', {
    data: {
      name,
      displayName: `Inherited ${suffix}`,
      agentType: 'CUSTOM',
      instructions: 'Follow the factory defaults.',
    },
  });
  expect(created.status()).toBe(201);

  await page.goto(`/factories/demo-payments/agents/${name}`);
  await expect(page.getByLabel('Inherit defaults')).toBeChecked();
  await page.getByRole('button', { name: 'Save agent' }).click();
  await expect(page.getByText('Agent updated')).toBeVisible();

  const listed = await page.request.get('/api/app/factories/demo-payments/agents');
  const { agents } = (await listed.json()) as {
    agents: { name: string; model: string | null; harness: string | null }[];
  };
  const saved = agents.find((entry) => entry.name === name);
  expect(saved?.model).toBeNull();
  expect(saved?.harness).toBeNull();
});

test('an editor creates a router, runner, environment, and skill', async ({ page }) => {
  const suffix = Date.now().toString(36);
  await loginAda(page);

  await page.goto('/factories/demo-payments/routers');
  await page.getByRole('button', { name: 'Add router' }).click();
  const routerDialog = page.getByRole('dialog');
  await routerDialog.getByLabel('Name').fill(`ops-${suffix}`);
  await routerDialog.getByLabel('Type').selectOption('COMPLEXITY');
  await routerDialog.getByLabel('Default model').fill('gpt-5');
  await routerDialog.getByLabel('Easy model').fill('gpt-5-mini');
  await routerDialog.getByLabel('Medium model').fill('gpt-5');
  await routerDialog.getByLabel('Hard model').fill('claude-4.5-sonnet');
  await page.getByRole('button', { name: 'Create router' }).click();
  await expect(page.getByText(`ops-${suffix}`)).toBeVisible();

  await page.goto('/factories/demo-payments/runners');
  await page.getByRole('button', { name: 'Add runner' }).click();
  const runnerDialog = page.getByRole('dialog');
  await runnerDialog.getByLabel('Name').fill(`linux-large-${suffix}`);
  await runnerDialog.getByLabel('Operating system').selectOption('linux');
  await runnerDialog.getByLabel('Architecture').selectOption('x86_64');
  await runnerDialog.getByLabel('vCPUs').fill('8');
  await runnerDialog.getByLabel('Memory (GB)').fill('16');
  await runnerDialog.getByLabel('Docker image').fill('ubuntu:24.04');
  await runnerDialog.getByLabel('Setup commands').fill('npm ci\nnpm test');
  await page.getByRole('button', { name: 'Create runner' }).click();
  const runnerCard = page.getByRole('article', { name: `linux-large-${suffix}` });
  await expect(runnerCard).toBeVisible();
  await expect(runnerCard.getByText('Available locally', { exact: false })).toBeVisible();

  await page.goto('/factories/demo-payments/environments');
  await page.getByRole('button', { name: 'Add environment' }).click();
  const envDialog = page.getByRole('dialog');
  await envDialog.getByLabel('Name').fill(`staging-${suffix}`);
  await envDialog.getByLabel('Image').fill('node:24-bookworm');
  await envDialog.getByLabel('Setup commands').fill('npm ci');
  await page.getByRole('button', { name: 'Create environment' }).click();
  await expect(page.getByText(`staging-${suffix}`)).toBeVisible();

  await page.goto('/factories/demo-payments/skills');
  await page.getByRole('button', { name: 'Add skill' }).click();
  const skillDialog = page.getByRole('dialog');
  await skillDialog.getByLabel('Name').fill(`release-notes-${suffix}`);
  await skillDialog.getByLabel('Description').fill('How to write release notes.');
  await skillDialog.getByLabel('Content').fill('# Release notes\n\nGroup changes by user impact.');
  await page.getByRole('button', { name: 'Create skill' }).click();
  await expect(page.getByText(`release-notes-${suffix}`)).toBeVisible();
});

test('a viewer cannot add or edit configuration', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: /Vic Owen/ }).click();
  await page.waitForURL(/\/$/);
  const surfaces: Array<[string, string]> = [
    ['agents', 'Add agent'],
    ['routers', 'Add router'],
    ['runners', 'Add runner'],
    ['environments', 'Add environment'],
    ['skills', 'Add skill'],
  ];
  for (const [section, addButton] of surfaces) {
    await page.goto(`/factories/demo-payments/${section}`);
    await expect(page.getByRole('button', { name: addButton })).toHaveCount(0);
  }
});
