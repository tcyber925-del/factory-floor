import { expect, test, type Page } from '@playwright/test';

const FACTORY = 'demo-payments';

async function loginAs(page: Page, name: RegExp) {
  await page.goto('/login');
  await page.getByRole('button', { name }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function apiJson<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(path);
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as T;
}

interface MetricsResponse {
  metrics: {
    totalRuns: number;
    prsOpened: number;
    prsMerged: number;
    autonomy: { ratio: number | null };
    costPerPr: number | null;
  };
}

interface BenchmarkListResponse {
  benchmarks: { uid: string }[];
}

function formatCents(cents: number | null): string {
  return cents === null ? 'No data' : `$${(cents / 100).toFixed(2)}`;
}

function formatPercent(value: number | null): string {
  return value === null ? 'No data' : `${Math.round(value * 100)}%`;
}

test('dashboard headline tiles show the metrics endpoint values', async ({ page }) => {
  await loginAs(page, /Ada Lovelace/);
  const payload = await apiJson<MetricsResponse>(page, `/api/app/factories/${FACTORY}/metrics`);
  expect(payload.metrics.totalRuns).toBeGreaterThan(0);

  await page.goto(`/factories/${FACTORY}`);

  await expect(page.getByRole('heading', { name: 'Measurement' })).toBeVisible();
  await expect(page.getByTestId('metric-total-runs')).toHaveText(
    String(payload.metrics.totalRuns),
  );
  await expect(page.getByTestId('metric-prs-opened')).toHaveText(
    String(payload.metrics.prsOpened),
  );
  await expect(page.getByTestId('metric-prs-merged')).toHaveText(
    String(payload.metrics.prsMerged),
  );
  await expect(page.getByTestId('metric-autonomy')).toHaveText(
    formatPercent(payload.metrics.autonomy.ratio),
  );
  await expect(page.getByTestId('metric-cost-per-pr')).toHaveText(
    formatCents(payload.metrics.costPerPr),
  );

  for (const dimension of ['byStatus', 'byAgentType', 'bySource', 'byModel', 'byHarness']) {
    await expect(page.getByTestId(`run-breakdown-${dimension}`)).toBeVisible();
  }
  await expect(page.getByTestId('cycle-time-note')).toContainText('do not sum');
  await expect(page.getByTestId('dashboard-scorers')).toContainText('Implementation quality');
});

test('autonomy and cost render No data for a range with no merged PRs', async ({ page }) => {
  await loginAs(page, /Ada Lovelace/);
  await page.goto(`/factories/${FACTORY}?from=2000-01-01&to=2000-01-02`);

  await expect(page.getByTestId('metric-total-runs')).toHaveText('0');
  await expect(page.getByTestId('metric-autonomy')).toHaveText('No data');
  await expect(page.getByTestId('metric-autonomy')).not.toHaveText('0%');
  await expect(page.getByTestId('metric-cost-per-pr')).toHaveText('No data');
});

test('scorers list and detail show stored results', async ({ page }) => {
  await loginAs(page, /Ada Lovelace/);
  await page.goto(`/factories/${FACTORY}/scorers`);

  await expect(page.getByRole('heading', { name: 'Scorers', level: 1 })).toBeVisible();
  await expect(page.getByTestId('scorer-list')).toContainText('Review thoroughness');

  await page.getByRole('link', { name: 'Implementation quality' }).click();
  await expect(
    page.getByRole('heading', { name: 'Implementation quality', level: 1 }),
  ).toBeVisible();
  await expect(page.getByTestId('scorer-total')).toHaveText(/\d+/);
  await expect(page.getByTestId('scorer-results')).toBeVisible();
  await expect(page.getByTestId('scorer-results').getByText('Passing').first()).toBeVisible();
});

test('benchmark results render and a launch adds a run', async ({ page }) => {
  await loginAs(page, /Ada Lovelace/);
  await page.goto(`/factories/${FACTORY}/benchmarks`);
  await page.getByRole('link', { name: 'Implementer harness comparison' }).click();

  await expect(
    page.getByRole('heading', { name: 'Implementer harness comparison', level: 1 }),
  ).toBeVisible();
  await expect(page.getByTestId('benchmark-recommendation')).not.toHaveText('No data');
  await expect(page.getByTestId('benchmark-comparison')).toBeVisible();
  await expect(page.getByTestId('benchmark-task-grid')).toBeVisible();

  const runs = page.getByTestId('benchmark-runs').getByRole('listitem');
  await expect(runs.first()).toBeVisible();
  const before = await runs.count();

  await page.getByLabel('Implementation quality').check();
  await page.getByRole('button', { name: 'Launch benchmark' }).click();
  await expect(page.getByText('Benchmark launched')).toBeVisible();
  await expect(runs).toHaveCount(before + 1);
  await expect(page.getByTestId('benchmark-results')).toBeVisible();
});

test('self-improvement page lists proposals and failure groups', async ({ page }) => {
  await loginAs(page, /Ada Lovelace/);
  await page.goto(`/factories/${FACTORY}/self-improvement`);

  await expect(page.getByRole('heading', { name: 'Self-improvement', level: 1 })).toBeVisible();
  await expect(page.getByTestId('proposal-list')).toContainText(
    'Add an explicit file-and-line requirement',
  );
  await expect(page.getByTestId('failure-groups')).toBeVisible();

  await page.getByRole('tab', { name: /Merged/ }).click();
  await expect(page.getByTestId('proposal-list-empty')).toContainText('No merged proposals');
});

test('a scorer can be created, edited, and deleted from the UI', async ({ page }) => {
  await loginAs(page, /Ada Lovelace/);
  await page.goto(`/factories/${FACTORY}/scorers`);

  await page.getByRole('button', { name: 'New scorer' }).click();
  const createDialog = page.getByRole('dialog');
  await createDialog.getByLabel('Name', { exact: true }).fill('E2E quality gate');
  await createDialog.getByLabel('Description', { exact: true }).fill('Created by the measurement end-to-end test.');
  await createDialog.getByRole('button', { name: 'Create scorer' }).click();
  await expect(page.getByText('Scorer created')).toBeVisible();
  await expect(page.getByTestId('scorer-list')).toContainText('E2E quality gate');

  await page.getByRole('link', { name: 'E2E quality gate' }).click();
  await expect(page.getByRole('heading', { name: 'E2E quality gate', level: 1 })).toBeVisible();
  await expect(page.getByText('No results yet.').first()).toBeVisible();

  await page.getByRole('button', { name: 'Edit' }).click();
  const editDialog = page.getByRole('dialog');
  await editDialog.getByLabel('Name', { exact: true }).fill('E2E quality gate v2');
  await editDialog.getByRole('button', { name: 'Save scorer' }).click();
  await expect(page.getByText('Scorer saved')).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'E2E quality gate v2', level: 1 }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete scorer' }).click();
  await expect(page.getByText('Scorer deleted')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/factories/${FACTORY}/scorers$`));
  await expect(page.getByTestId('scorer-list')).not.toContainText('E2E quality gate v2');
});

test('a viewer can read measurement pages but sees no create controls', async ({ page }) => {
  await loginAs(page, /Vic Owen/);

  await page.goto(`/factories/${FACTORY}`);
  await expect(page.getByTestId('metric-total-runs')).toBeVisible();

  await page.goto(`/factories/${FACTORY}/scorers`);
  await expect(page.getByTestId('scorer-list')).toBeVisible();
  await expect(page.getByRole('button', { name: 'New scorer' })).toHaveCount(0);

  await page.getByRole('link', { name: 'Implementation quality' }).click();
  await expect(page.getByTestId('scorer-results')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0);

  const benchmarks = await apiJson<BenchmarkListResponse>(
    page,
    `/api/app/factories/${FACTORY}/benchmarks`,
  );
  const benchmarkUid = benchmarks.benchmarks[0]?.uid;
  expect(benchmarkUid).toBeTruthy();
  await page.goto(`/factories/${FACTORY}/benchmarks/${benchmarkUid}`);
  await expect(page.getByTestId('benchmark-results')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Launch benchmark' })).toHaveCount(0);

  await page.goto(`/factories/${FACTORY}/self-improvement`);
  await expect(page.getByTestId('proposal-list')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create proposal' })).toHaveCount(0);
});
