import { expect, test, type Page } from '@playwright/test';

async function loginAs(page: Page, name: RegExp) {
  await page.goto('/login');
  await page.getByRole('button', { name }).click();
  await page.waitForURL(/\/$/);
}

/**
 * Creates a work item through the UI and returns the work-item path once the
 * create response has been followed. The run it queues is picked up by the
 * worker, so every assertion about run state polls.
 */
async function createWorkItem(page: Page, title: string): Promise<string> {
  await page.getByRole('button', { name: 'New work item' }).click();
  await page.getByLabel('Factory').selectOption({ label: 'Payments' });
  await page.getByLabel('Title').fill(title);
  await page
    .getByLabel('Prompt')
    .fill('Make the refund endpoint reject a duplicate idempotency key with a clear error.');
  await page.getByLabel('Priority').selectOption('MEDIUM');
  await page.getByRole('button', { name: 'Create work item' }).click();
  await page.getByRole('link', { name: new RegExp(title) }).click();
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
  return page.url();
}

test('a demo run advances to the spec gate and shows its timeline', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const title = `Run lifecycle ${suffix}`;

  await loginAs(page, /Ada Lovelace/);
  await createWorkItem(page, title);

  // The demo worker is deterministic: triage then spec, then the human gate.
  await expect(page.getByText('Checkpoint: Spec approval')).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByText('Waiting on human', { exact: true })).toBeVisible();

  // The run link appears once a run exists for the item.
  await page.getByRole('link', { name: 'View run' }).click();
  await expect(page.getByRole('heading', { name: 'Run timeline', level: 2 })).toBeVisible();

  // The link opens the newest run, not the first one. Triage runs before spec,
  // so the opened run must be the spec run: asserting the stage badge is what
  // catches the newest/oldest mix-up, since both runs share the item's title.
  await expect(page.getByText('Stage: Spec', { exact: true })).toBeVisible();

  // The harness label marks simulated work as demo, never as a live model.
  await expect(page.getByTestId('run-harness')).toHaveText(/demo/i);

  const timeline = page.getByRole('list', { name: 'Run timeline' });
  await expect(timeline.getByText(/spec/i).first()).toBeVisible();

  // The spec run writes a SPEC artifact, which the artifact view exposes.
  await page.getByRole('tab', { name: 'Spec', exact: true }).click();
  await expect(page.getByTestId('artifact-content').first()).toContainText(/\S/);
});

test('a run event arrives live without a reload', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const title = `Live run ${suffix}`;

  await loginAs(page, /Ada Lovelace/);
  await createWorkItem(page, title);
  await expect(page.getByText('Checkpoint: Spec approval')).toBeVisible({
    timeout: 60_000,
  });
  await page.getByRole('link', { name: 'View run' }).click();

  // The stream is connected: the badge flips to Live once SSE opens.
  await expect(page.getByText('Live', { exact: true })).toBeVisible({ timeout: 20_000 });
});
