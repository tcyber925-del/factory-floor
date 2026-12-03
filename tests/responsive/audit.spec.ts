import { expect, test, type Page } from '@playwright/test';
import { CORE_PAGE_NAMES, corePages, discoverSeeded, type Seeded } from './support';

// Not part of the gate: this spec only reports the measurements behind
// `docs/RESPONSIVE_AUDIT.md`, so the document can be reproduced. Run it with
// `RESPONSIVE_AUDIT=1 npx playwright test --config=playwright.responsive.config.ts tests/responsive/audit.spec.ts`.
test.skip(!process.env.RESPONSIVE_AUDIT, 'set RESPONSIVE_AUDIT=1 to run the responsive audit');

const WIDTHS = [390, 834, 1440];

interface Measurement {
  path: string;
  width: number;
  clientWidth: number;
  scrollWidth: number;
  bodyScrollWidth: number;
  offenders: Array<{
    selector: string;
    width: number;
    right: number;
    clippedBy: string | null;
  }>;
}

type Cookies = Awaited<ReturnType<ReturnType<Page['context']>['cookies']>>;

let seeded: Seeded = { workItemUid: '', runUid: '' };
let sessionCookies: Cookies = [];

function measure(page: Page, path: string, width: number): Promise<Measurement> {
  return page.evaluate(
    ({ path, width }) => {
      const doc = document.documentElement;
      const clientWidth = doc.clientWidth;
      const selector = (el: Element): string => {
        const parts: string[] = [];
        let node: Element | null = el;
        while (node && node !== document.body && parts.length < 4) {
          let part = node.tagName.toLowerCase();
          if (node.id) part += `#${node.id}`;
          const classes = Array.from(node.classList).slice(0, 2).join('.');
          if (classes) part += `.${classes}`;
          parts.unshift(part);
          node = node.parentElement;
        }
        return parts.join(' > ');
      };
      const clipper = (el: Element): Element | null => {
        let node: Element | null = el.parentElement;
        while (node) {
          const overflowX = getComputedStyle(node).overflowX;
          if (
            overflowX === 'auto' ||
            overflowX === 'scroll' ||
            overflowX === 'hidden' ||
            overflowX === 'clip'
          ) {
            return node;
          }
          node = node.parentElement;
        }
        return null;
      };

      const offenders: Measurement['offenders'] = [];
      for (const el of document.querySelectorAll('body *')) {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (rect.right <= clientWidth + 0.5) continue;
        const clipped = clipper(el);
        offenders.push({
          selector: selector(el),
          width: Math.round(rect.width * 10) / 10,
          right: Math.round(rect.right * 10) / 10,
          clippedBy: clipped ? selector(clipped) : null,
        });
      }
      offenders.sort(
        (a, b) => Number(a.clippedBy !== null) - Number(b.clippedBy !== null) || b.right - a.right,
      );

      return {
        path,
        width,
        clientWidth,
        scrollWidth: doc.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        offenders: offenders.slice(0, 12),
      };
    },
    { path, width },
  );
}

test.beforeAll(async ({ request }) => {
  const login = await request.post('/api/app/login', {
    data: { email: 'ada@acme.dev', password: 'factory' },
  });
  expect(login.ok(), `demo login failed with ${login.status()}`).toBe(true);
  sessionCookies = (await request.storageState()).cookies;
  seeded = await discoverSeeded(request);
});

for (const width of WIDTHS) {
  test.describe(`${width} px`, () => {
    for (const name of CORE_PAGE_NAMES) {
      test(`audit ${name}`, async ({ browser, baseURL }) => {
        const core = corePages(seeded).find((page) => page.name === name);
        if (!core) throw new Error(`unknown core page: ${name}`);
        const context = await browser.newContext({ baseURL, viewport: { width, height: 900 } });
        if (core.name !== 'login' && sessionCookies.length > 0) {
          await context.addCookies(sessionCookies);
        }
        const page = await context.newPage();
        try {
          await page.goto(core.path);
          await core.ready(page);
          const result = await measure(page, core.path, width);
          console.log(`RESPONSIVE ${core.name} ${width} ${JSON.stringify(result)}`);
          expect(result.clientWidth).toBe(width);
        } finally {
          await context.close();
        }
      });
    }
  });
}
