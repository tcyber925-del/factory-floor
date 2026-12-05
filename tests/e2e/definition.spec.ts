import { expect, test } from '@playwright/test';

async function loginLin(page: import('@playwright/test').Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: /Lin Chen/ }).click();
  await page.waitForURL(/\/$/);
}

test('an editor applies a valid definition change', async ({ page }) => {
  const marker = `Reviewed by the definition test ${Date.now()}`;
  await loginLin(page);
  await page.goto('/factories/demo-payments/definition');

  await page.getByRole('button', { name: 'factory.yaml' }).click();
  await page.getByLabel('Plain text').check();
  const original = await page.getByLabel('File content').inputValue();
  expect(original).toContain('description:');
  await page.getByLabel('File content').fill(original.replace(/^description:.*$/m, `description: ${marker}`));
  await page.getByRole('button', { name: 'Apply definition' }).click();
  await expect(page.getByText('Definition applied')).toBeVisible();

  await page.goto('/factories/demo-payments');
  await expect(page.getByText(marker)).toBeVisible();
});

test('an invalid tree is rejected without mutating the factory', async ({ page }) => {
  await loginLin(page);
  await page.goto('/factories/demo-payments/definition');

  await page.getByRole('button', { name: 'agents/foreman/agent.md' }).click();
  await page.getByLabel('Plain text').check();
  const before = await page.getByLabel('File content').inputValue();
  await page.getByLabel('File content').fill('---\nagentType: [unclosed\n---\n');
  await page.getByRole('button', { name: 'Apply definition' }).click();

  await expect(page.getByRole('alert')).toContainText('The definition tree is invalid');
  await expect(page.getByRole('alert')).toContainText('agents/foreman/agent.md');
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(page.getByLabel('File content')).toHaveValue(before);
});

test('the rich editor names its textbox', async ({ page }) => {
  await loginLin(page);
  await page.goto('/factories/demo-payments/definition');

  // The CodeMirror contenteditable is the element axe reports as an unnamed
  // input field; the wrapper drops aria-label, so the name must be applied to
  // the editor's own content attributes.
  await expect(page.getByRole('textbox', { name: /^Edit \S/ })).toBeVisible();
});
