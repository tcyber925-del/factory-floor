# Responsive audit

This is the Phase 7 responsive record, written **before** the fix. It measures the five
core pages at 390, 834 and 1440 px so the changes are driven by numbers rather than by
guessing which tables overflow.

The five pages are the ones §7.3 and §7.4 name: `login` `/login`, `home` `/`, `work item`
`/work-items/:uid`, `run` `/runs/:uid`, and `dashboard` `/factories/:uid`.

## Method and command

```bash
RESPONSIVE_AUDIT=1 npx playwright test --config=playwright.responsive.config.ts tests/responsive/audit.spec.ts
```

`playwright.responsive.config.ts` points `testDir` at `tests/responsive`, reuses the E2E
config's two `webServer` entries with `reuseExistingServer: false`, and boots them against
the throwaway `data/e2e` database (the API entry runs `rm -rf data/e2e` first). A
developer's `data/factory.db` is never read.

`tests/responsive/audit.spec.ts` is skipped unless `RESPONSIVE_AUDIT=1`, so the gate
(`npm run test:responsive`) runs only `responsive.spec.ts`.

For each width the spec creates a browser context with
`viewport: { width, height: 900 }` and logs in with the seeded `ada@acme.dev` session
(the `login` page is measured signed out). It waits for named seeded content — the seeded
work item title, `Waiting on you`, `Conversation`, `Run timeline`, a non-zero
`metric-total-runs` — before measuring, so a loading skeleton is never measured.

The measurement is one `page.evaluate` that reads:

- `document.documentElement.scrollWidth` and `clientWidth`;
- `document.body.scrollWidth`;
- every `body *` element whose `getBoundingClientRect().right` is more than 0.5 px past
  `clientWidth`, with a short selector, its rendered width and right edge, and the nearest
  ancestor whose computed `overflow-x` is not `visible` (`clippedBy`).

An offender with `clippedBy: null` is what makes the document scroll. An offender with a
`clippedBy` value is inside a deliberate horizontal scroll region and does not widen the
document.

Each measurement prints as:

```
RESPONSIVE <page> <width> {"path":...,"clientWidth":N,"scrollWidth":N,"offenders":[...]}
```

## Result before the fix

Measured 2026-12-03 against a fresh demo seed. `scrollWidth` is the document's; the
threshold is `scrollWidth <= clientWidth`.

| Page | Route | 390 client / scroll | 834 client / scroll | 1440 client / scroll |
|---|---|---|---|---|
| login | `/login` | 390 / 390 | 834 / 834 | 1440 / 1440 |
| home | `/` | 390 / **507** | 834 / 834 | 1440 / 1440 |
| work item | `/work-items/:uid` | 390 / 390 | 834 / 834 | 1440 / 1440 |
| run | `/runs/:uid` | 390 / 390 | 834 / 834 | 1440 / 1440 |
| dashboard | `/factories/demo-payments` | 390 / **507** | 834 / 834 | 1440 / 1440 |

Two pages scroll horizontally at 390 px. Neither `login`, `work item` nor `run` does, so
the defect is not page-specific: it follows the `WorkItemRow` component that `home` and
`dashboard` both render.

## What overflows at 390 px

`home` and `dashboard` report the same offender list, because both render `WorkItemRow`
in a `grid gap-3`.

| Element (selector from the audit) | Rendered width | Right edge | Clipped by |
|---|---|---|---|
| `main > section.mt-8 > div.mt-3.grid > a.flex.items-start` (three rows) | 482.6 px | 506.6 px | none |
| `section.mt-8 > div.mt-3.grid > a.flex.items-start > span.mono.inline-flex` (status pill) | 72.2–128.3 px | 489.6 px | none |
| `section.mt-8 > div.mt-3.grid > a.flex.items-start > div.min-w-0` | 360.4 px | 401.4 px | none |
| `div.mt-3.grid > a.flex.items-start > div.min-w-0 > p.truncate.font-medium` | 360.4 px | 401.4 px | none |

`document.body.scrollWidth` is also 507 px, so the overflow is real content, not a
measurement artifact.

The cause is structural. `WorkItemRow` is an `<a>` that is a grid item. A grid item's
automatic minimum size is `min-content`, and nothing on the anchor resets it. The row's
right-hand `StatusPill` ("Waiting on human", "Complete") does not shrink, and the left
column's long title contributes its `min-content` width even though it is marked
`truncate`. The anchor therefore grows to about 483 px, the grid column grows with it, and
the page scrolls. The truncation on the title never engages because its parent is not
allowed to be narrower than the title.

`overflow-x: hidden` is not used anywhere on these pages, and the fix must not add it: the
row has to fit, not hide.

## What does not overflow

At 834 and 1440 px every document width equals its client width. The only elements past
the right edge there are the `FactoryNav` links (right edge up to 1775 px at 1440). They
sit inside `nav.flex.gap-1.overflow-x-auto`, which is a deliberate horizontal scroll
region for the sixteen factory tabs; it does not widen the document and is not changed by
this pass.

The header at 390 px does not overflow the document. It does, however, spend about 125 px
on the "New work item" text while the page title shrinks to make room. The fix makes that
action icon-only below the `sm` breakpoint, so the title keeps readable width and the
action stays reachable.

## After the fix

The fix adds `min-w-0` to the `WorkItemRow` anchor and `shrink-0` to `StatusPill`, so the
row's left column can shrink and the title truncates instead of widening the grid column.
The header's primary action becomes icon-only below the `sm` breakpoint, with an
`aria-label` that keeps its name; desktop keeps the visible text.

Re-running the audit command gives:

| Page | 390 client / scroll | 834 client / scroll | 1440 client / scroll |
|---|---|---|---|
| login | 390 / 390 | 834 / 834 | 1440 / 1440 |
| home | 390 / 390 | 834 / 834 | 1440 / 1440 |
| work item | 390 / 390 | 834 / 834 | 1440 / 1440 |
| run | 390 / 390 | 834 / 834 | 1440 / 1440 |
| dashboard | 390 / 390 | 834 / 834 | 1440 / 1440 |

The only elements still past the right edge are the `FactoryNav` links, all with a
`clippedBy` ancestor (`overflow-x-auto`), so no document scrolls.

`npm run test:responsive` is the gate. It asserts `scrollWidth <= clientWidth` on all five
pages at all three widths, that the header button opens a drawer containing the same
destinations as the sidebar, that a drawer click navigates, and that the sidebar is visible
at 1440 px and hidden at 390 px. Widths are set with `page.setViewportSize`.
