import { expect, test, type Locator, type Page } from '@playwright/test';
import { CORE_PAGE_NAMES, corePages, discoverSeeded, type Seeded } from './support';

// The Phase 7 responsive gate. Widths are set with `page.setViewportSize`, not
// by comparing screenshots. `playwright.responsive.config.ts` starts both
// servers against the throwaway `data/e2e` database.
const WIDTHS = [390, 834, 1440];

type Cookies = Awaited<ReturnType<ReturnType<Page['context']>['cookies']>>;

let seeded: Seeded = { workItemUid: '', runUid: '' };
let sessionCookies: Cookies = [];

test.beforeAll(async ({ request }) => {
  const login = await request.post('/api/app/login', {
    data: { email: 'ada@acme.dev', password: 'factory' },
  });
  expect(login.ok(), `demo login failed with ${login.status()}`).toBe(true);
  sessionCookies = (await request.storageState()).cookies;
  seeded = await discoverSeeded(request);
});

test.beforeEach(async ({ page }) => {
  if (sessionCookies.length > 0) await page.context().addCookies(sessionCookies);
});

async function horizontalMetrics(page: Page) {
  return page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
  }));
}

async function linkHrefs(scope: Locator): Promise<string[]> {
  return scope
    .locator('a')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
}

for (const width of WIDTHS) {
  test.describe(`${width} px`, () => {
    for (const name of CORE_PAGE_NAMES) {
      test(`${name} does not scroll horizontally`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        const core = corePages(seeded).find((entry) => entry.name === name);
        if (!core) throw new Error(`unknown core page: ${name}`);

        // The login page must be measured signed out.
        if (name === 'login') await page.context().clearCookies();

        await page.goto(core.path);
        await core.ready(page);

        const metrics = await horizontalMetrics(page);
        expect(metrics.clientWidth, 'the viewport width is the requested width').toBe(width);
        expect(metrics.scrollWidth, 'the document does not scroll horizontally').toBeLessThanOrEqual(
          metrics.clientWidth,
        );
        expect(metrics.bodyScrollWidth, 'the body does not scroll horizontally').toBeLessThanOrEqual(
          metrics.clientWidth,
        );
      });
    }
  });
}

test('at 390 px the header opens a drawer with the sidebar destinations', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Waiting on you' })).toBeVisible();

  const sidebar = page.locator('aside').first();
  await expect(sidebar, 'the sidebar is hidden at 390 px').toBeHidden();

  await page.getByRole('button', { name: 'Open navigation' }).click();
  const drawer = page.getByTestId('nav-drawer');
  await expect(drawer).toBeVisible();

  const drawerHrefs = await linkHrefs(drawer);
  expect(drawerHrefs.length, 'the drawer has destinations').toBeGreaterThan(0);
  expect(drawerHrefs, 'the drawer has the same destinations as the sidebar').toEqual(
    await linkHrefs(sidebar),
  );

  await drawer.getByRole('link', { name: /Payments/ }).click();
  await expect(page).toHaveURL(/\/factories\/demo-payments$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Payments' })).toBeVisible();
});

test('at 390 px the primary action is icon-only', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/');

  const action = page.getByRole('button', { name: 'New work item' });
  await expect(action).toBeVisible();
  await expect(action.locator('svg')).toBeVisible();
  expect(await action.evaluate((element) => (element as HTMLElement).innerText.trim())).toBe('');

  await page.setViewportSize({ width: 1440, height: 900 });
  expect(await action.evaluate((element) => (element as HTMLElement).innerText.trim())).toBe(
    'New work item',
  );
});

test('the sidebar is visible at 1440 px and hidden at 390 px', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.locator('aside').first(), 'the sidebar is visible at 1440 px').toBeVisible();

  await page.setViewportSize({ width: 390, height: 900 });
  await expect(page.locator('aside').first(), 'the sidebar is hidden at 390 px').toBeHidden();
});
