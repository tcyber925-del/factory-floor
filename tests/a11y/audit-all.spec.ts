import AxeBuilder from '@axe-core/playwright';
import { test, type Page } from '@playwright/test';

// Not part of the gate: this spec only reports axe counts for every route so
// `docs/ACCESSIBILITY_AUDIT.md` can be reproduced. Run it with
// `A11Y_AUDIT=1 npx playwright test --config=playwright.a11y.config.ts
// tests/a11y/audit-all.spec.ts`.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const IMPACTS = ['critical', 'serious', 'moderate', 'minor'] as const;

type Cookies = Awaited<ReturnType<ReturnType<Page['context']>['cookies']>>;

function uids(payload: unknown, key: string): string[] {
  if (typeof payload !== 'object' || payload === null) return [];
  const list = (payload as Record<string, unknown>)[key];
  if (!Array.isArray(list)) return [];
  return list
    .map((entry) =>
      typeof entry === 'object' && entry !== null && 'uid' in entry
        ? String((entry as { uid: unknown }).uid)
        : '',
    )
    .filter(Boolean);
}

test.describe('route audit', () => {
  test.skip(process.env.A11Y_AUDIT !== '1', 'set A11Y_AUDIT=1 to report every route');
  test.setTimeout(300_000);

  test('reports axe counts for every route', async ({ browser, request }) => {
    const login = await request.post('/api/app/login', {
      data: { email: 'ada@acme.dev', password: 'factory' },
    });
    if (!login.ok()) throw new Error(`demo login failed with ${login.status()}`);
    const cookies: Cookies = (await request.storageState()).cookies;

    const get = async (path: string) => (await request.get(path)).json();
    const factoryUid = 'demo-payments';
    const agents = await get(`/api/app/factories/${factoryUid}/agents`);
    const automations = await get(`/api/app/factories/${factoryUid}/automations`);
    const webhooks = await get(`/api/app/factories/${factoryUid}/webhooks`);
    const scorers = await get(`/api/app/factories/${factoryUid}/scorers`);
    const benchmarks = await get(`/api/app/factories/${factoryUid}/benchmarks`);
    const workItems = await get(`/api/app/work-items?limit=200&factory=${factoryUid}`);
    const workItemUid = uids(workItems, 'workItems')[0] ?? '';
    const detail = await get(`/api/app/work-items/${workItemUid}`);
    const runUid = uids(detail, 'runs')[0] ?? '';
    const agentNames = (
      (agents as { agents?: { name?: string }[] }).agents ?? []
    )
      .map((agent) => agent.name)
      .filter((name): name is string => Boolean(name));

    const routes = [
      '/login',
      '/',
      '/factories/new',
      `/factories/${factoryUid}`,
      `/factories/${factoryUid}/agents`,
      ...agentNames.map((name) => `/factories/${factoryUid}/agents/${name}`),
      `/factories/${factoryUid}/routers`,
      `/factories/${factoryUid}/runners`,
      `/factories/${factoryUid}/environments`,
      `/factories/${factoryUid}/automations`,
      ...uids(automations, 'automations').map(
        (uid) => `/factories/${factoryUid}/automations/${uid}`,
      ),
      `/factories/${factoryUid}/webhooks`,
      ...uids(webhooks, 'endpoints').map((uid) => `/factories/${factoryUid}/webhooks/${uid}`),
      `/factories/${factoryUid}/skills`,
      `/factories/${factoryUid}/secrets`,
      `/factories/${factoryUid}/mcp`,
      `/factories/${factoryUid}/integrations`,
      `/factories/${factoryUid}/definition`,
      `/factories/${factoryUid}/settings`,
      `/factories/${factoryUid}/scorers`,
      ...uids(scorers, 'scorers').map((uid) => `/factories/${factoryUid}/scorers/${uid}`),
      `/factories/${factoryUid}/benchmarks`,
      ...uids(benchmarks, 'benchmarks').map(
        (uid) => `/factories/${factoryUid}/benchmarks/${uid}`,
      ),
      `/factories/${factoryUid}/self-improvement`,
      `/work-items/${workItemUid}`,
      `/runs/${runUid}`,
    ];

    for (const route of routes) {
      const context = await browser.newContext({
        baseURL: test.info().project.use.baseURL,
        viewport: { width: 1440, height: 900 },
      });
      if (route !== '/login') await context.addCookies(cookies);
      const page = await context.newPage();
      try {
        await page.goto(route);
        await page.waitForLoadState('networkidle');
        const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
        const counts: Record<string, number> = Object.fromEntries(
          IMPACTS.map((impact) => [impact, 0]),
        );
        for (const violation of results.violations) {
          const impact = violation.impact ?? 'minor';
          counts[impact] = (counts[impact] ?? 0) + 1;
        }
        const ids = results.violations.map((violation) => violation.id).sort();
        const detail = results.violations.flatMap((violation) =>
          violation.nodes.map((node) => `${violation.id} ${node.target.join(' ')}`),
        );
        console.log(
          `A11Y ${route} ${JSON.stringify({ ...counts, total: results.violations.length, ids, detail })}`,
        );
      } finally {
        await context.close();
      }
    }
  });
});
