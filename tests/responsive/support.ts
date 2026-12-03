import { expect, type Page, type APIRequestContext } from '@playwright/test';

export const CORE_PAGE_NAMES = ['login', 'home', 'work item', 'run', 'dashboard'] as const;

export type CorePageName = (typeof CORE_PAGE_NAMES)[number];

export interface CorePage {
  name: CorePageName;
  path: string;
  /** Content that must be visible before a measurement or assertion is trusted. */
  ready: (page: Page) => Promise<void>;
}

export interface Seeded {
  workItemUid: string;
  runUid: string;
}

const SEEDED_TITLE = 'Add idempotency keys to refunds';

/** Resolve the seeded work item and run uids; they change with each seed. */
export async function discoverSeeded(request: APIRequestContext): Promise<Seeded> {
  const list = await request.get('/api/app/work-items?limit=200&factory=demo-payments');
  expect(list.ok()).toBe(true);
  const payload = (await list.json()) as { workItems?: { uid?: string; title?: string }[] };
  const workItem = (payload.workItems ?? []).find(
    (item) => item.title === SEEDED_TITLE && item.uid,
  );
  expect(workItem?.uid, 'the seeded work item was not found').toBeTruthy();

  const detail = await request.get(`/api/app/work-items/${workItem?.uid}`);
  expect(detail.ok()).toBe(true);
  const runs = ((await detail.json()) as { runs?: { uid?: string }[] }).runs ?? [];
  expect(runs[0]?.uid, 'the seeded work item has no run').toBeTruthy();

  return { workItemUid: workItem?.uid ?? '', runUid: runs[0]?.uid ?? '' };
}

export function corePages(seeded: Seeded): CorePage[] {
  return [
    {
      name: 'login',
      path: '/login',
      ready: async (page) => {
        await expect(page.getByRole('heading', { name: 'Sign in to Factory' })).toBeVisible();
        await expect(page.getByRole('button', { name: /Ada/ })).toBeVisible();
      },
    },
    {
      name: 'home',
      path: '/',
      ready: async (page) => {
        await expect(page.getByRole('heading', { name: 'Waiting on you' })).toBeVisible();
        await expect(page.getByText(SEEDED_TITLE, { exact: true }).first()).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Factories' })).toBeVisible();
      },
    },
    {
      name: 'work item',
      path: `/work-items/${seeded.workItemUid}`,
      ready: async (page) => {
        await expect(page.getByRole('heading', { name: SEEDED_TITLE })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Conversation' })).toBeVisible();
        await expect(page.getByText('Progress', { exact: true })).toBeVisible();
      },
    },
    {
      name: 'run',
      path: `/runs/${seeded.runUid}`,
      ready: async (page) => {
        await expect(page.getByRole('heading', { name: SEEDED_TITLE })).toBeVisible();
        await expect(page.getByTestId('run-harness')).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Run timeline' })).toBeVisible();
      },
    },
    {
      name: 'dashboard',
      path: '/factories/demo-payments',
      ready: async (page) => {
        await expect(page.getByTestId('metric-total-runs')).toHaveText(/^[1-9]\d*$/);
        await expect(page.getByRole('heading', { name: 'Measurement' })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Recent work' })).toBeVisible();
      },
    },
  ];
}
