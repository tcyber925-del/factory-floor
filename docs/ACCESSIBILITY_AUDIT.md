# Accessibility audit

This is the Phase 7 accessibility record. It has two parts:

1. A **gate**: `@axe-core/playwright` audits the five core pages with the tags
   `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` and fails on any `serious` or `critical`
   violation. Best-practice rules are excluded on purpose; they are advisory.
2. An **audit** of every route in `src/web`. Routes outside the five core pages are
   measured and the remaining gaps are listed here; they are not part of the gate.

Both run against a throwaway `data/e2e` database that the config wipes before boot, so a
developer's `data/factory.db` is never touched.

## Commands

| What | Command |
|---|---|
| Gate (five core pages) | `npm run test:a11y` |
| Route-wide audit (numbers in this document) | `A11Y_AUDIT=1 npx playwright test --config=playwright.a11y.config.ts tests/a11y/audit-all.spec.ts` |

`npm run test:a11y` runs `playwright test --config=playwright.a11y.config.ts`. That config
sets `testDir: 'tests/a11y'`, so `npm run test:e2e` (which points at `tests/e2e`) still runs
its own suite and never sees these specs. The route-wide audit is skipped unless
`A11Y_AUDIT=1`, so the gate always runs exactly the five page tests.

The audit discovers the seeded factory, agents, automations, webhooks, scorers, benchmarks,
work item, and run through the API before it visits anything. The uids are random per seed,
so they are never hardcoded.

Each audited line prints as:

```
A11Y <route> {"critical":N,"serious":N,"moderate":N,"minor":N,"total":N,"ids":[...],"detail":[...]}
```

Counts are per axe **violation** (a rule that fired), not per affected node.

## Gate result

`npm run test:a11y` — 5 passed, 0 serious or critical violations on every page.

| Page | Route | Content waited for before the audit | serious | critical |
|---|---|---|---|---|
| Login | `/login` | `Sign in to Factory` heading and a demo account button | 0 | 0 |
| Home | `/` | seeded work item title, `Waiting on you`, `Factories` heading | 0 | 0 |
| Work item | `/work-items/:uid` | seeded title, `Conversation` and `Progress` headings | 0 | 0 |
| Run | `/runs/:uid` | seeded title, `run-harness` label, `Run timeline` heading | 0 | 0 |
| Dashboard | `/factories/demo-payments` | non-zero `metric-total-runs`, `Measurement` and `Recent work` headings, seeded item | 0 | 0 |

Each page is audited only after its seeded content is visible, so the suite cannot pass
against a loading skeleton or an error state.

## Route-wide result

Command: `A11Y_AUDIT=1 npx playwright test --config=playwright.a11y.config.ts tests/a11y/audit-all.spec.ts`.
Measured 2026-12-03 against a fresh demo seed. The concrete uid in the automations, webhooks,
scorers, benchmarks, work item, and run rows changes with each seed; the command discovers it.

| # | Route pattern | Concrete route audited | critical | serious | moderate | minor |
|---|---|---|---|---|---|---|
| 1 | `/login` | `/login` | 0 | 0 | 0 | 0 |
| 2 | `/` | `/` | 0 | 0 | 0 | 0 |
| 3 | `/factories/new` | `/factories/new` | 0 | 0 | 0 | 0 |
| 4 | `/factories/:uid` | `/factories/demo-payments` | 0 | 0 | 0 | 0 |
| 5 | `/factories/:uid/agents` | `/factories/demo-payments/agents` | 0 | 0 | 0 | 0 |
| 6 | `/factories/:uid/agents/:name` | `…/agents/foreman`, `implementer`, `reviewer`, `spec`, `triage`, `verifier` (6 routes) | 0 | 0 | 0 | 0 |
| 7 | `/factories/:uid/routers` | `/factories/demo-payments/routers` | 0 | 0 | 0 | 0 |
| 8 | `/factories/:uid/runners` | `/factories/demo-payments/runners` | 0 | 0 | 0 | 0 |
| 9 | `/factories/:uid/environments` | `/factories/demo-payments/environments` | 0 | 0 | 0 | 0 |
| 10 | `/factories/:uid/automations` | `/factories/demo-payments/automations` | 0 | 0 | 0 | 0 |
| 11 | `/factories/:uid/automations/:automationUid` | 2 seeded automations | 0 | 0 | 0 | 0 |
| 12 | `/factories/:uid/webhooks` | `/factories/demo-payments/webhooks` | 0 | 0 | 0 | 0 |
| 13 | `/factories/:uid/webhooks/:webhookUid` | 1 seeded webhook | 0 | 0 | 0 | 0 |
| 14 | `/factories/:uid/skills` | `/factories/demo-payments/skills` | 0 | 0 | 0 | 0 |
| 15 | `/factories/:uid/secrets` | `/factories/demo-payments/secrets` | 0 | 0 | 0 | 0 |
| 16 | `/factories/:uid/mcp` | `/factories/demo-payments/mcp` | 0 | 0 | 0 | 0 |
| 17 | `/factories/:uid/integrations` | `/factories/demo-payments/integrations` | 0 | 0 | 0 | 0 |
| 18 | `/factories/:uid/definition` | `/factories/demo-payments/definition` | 0 | 0 | 0 | 0 |
| 19 | `/factories/:uid/settings` | `/factories/demo-payments/settings` | 0 | 0 | 0 | 0 |
| 20 | `/factories/:uid/scorers` | `/factories/demo-payments/scorers` | 0 | 0 | 0 | 0 |
| 21 | `/factories/:uid/scorers/:scorerUid` | 2 seeded scorers | 0 | 0 | 0 | 0 |
| 22 | `/factories/:uid/benchmarks` | `/factories/demo-payments/benchmarks` | 0 | 0 | 0 | 0 |
| 23 | `/factories/:uid/benchmarks/:benchmarkUid` | 1 seeded benchmark | 0 | 0 | 0 | 0 |
| 24 | `/factories/:uid/self-improvement` | `/factories/demo-payments/self-improvement` | 0 | 0 | 0 | 0 |
| 25 | `/work-items/:uid` | `/work-items/<seeded uid>` | 0 | 0 | 0 | 0 |
| 26 | `/runs/:uid` | `/runs/<seeded uid>` | 0 | 0 | 0 | 0 |

The `*` catch-all redirect in `App.tsx` renders no page and is not audited.

Totals: 33 audited URLs, 0 violations (0 critical, 0 serious, 0 moderate, 0 minor).

## What was fixed

The gate found three defects. All are fixed in `src/web`; none are suppressed.

1. **Colour contrast on status pills** (`color-contrast`, serious). `StatusPill` renders
   `--danger` and `--success` on their tinted backgrounds. `#dc2626` on `#fef2f2` is 4.41:1
   and `#059669` on `#ecfdf5` is 3.58:1; both are below the 4.5:1 required for the 10 px
   label. The tokens are now `#b91c1c` (5.91:1) and `#047857` (5.21:1) in
   `src/web/styles/tokens.css`. This darkens every use of the two tokens, which can only
   raise contrast.
2. **Search button name mismatch** (`label-content-name-mismatch`, serious). The visible
   text is `Search ⌘K`, but `aria-label` was `Search`. The label now includes the visible
   text: `Search ⌘K`.
3. **Account menu name mismatch** (`label-content-name-mismatch`, serious). The trigger's
   visible text is the user name and role, but `aria-label` was `Account menu`. The label is
   now `Account menu for <name> <role>`, and an explicit space separates the two visible
   spans so the visible text is a contiguous substring of the accessible name.

## The one route-level violation, now fixed

**`/factories/:uid/definition` — `aria-input-field-name` (serious).** The CodeMirror
editor's content element (`.cm-content`, `role="textbox"`) had no accessible name:
`DefinitionEditor.tsx` passed `aria-label` to the `@uiw/react-codemirror` wrapper, which
does not forward it to the inner contenteditable element. The name is now applied through a
CodeMirror `EditorView.contentAttributes` extension, so it lands on the element that carries
the role.

`tests/e2e/definition.spec.ts` ("the rich editor names its textbox") asserts the textbox is
reachable by its `Edit <path>` name, so the fix is guarded by CI. Reverting the extension
makes that test fail.

Every route under the four WCAG tags now reports zero violations.

## Known limits of this audit

- Axe checks the DOM state it is given. The gate waits for named seeded content; the
  route-wide audit waits for `networkidle`. Interactive states (open dialogs, menus,
  validation errors, toasts) are not opened and therefore not audited.
- Only the four WCAG tags above are checked. Best-practice and experimental rules are
  excluded by design.
- The five core pages are audited at the default Playwright desktop viewport. Responsive
  behaviour at 834 px and 390 px is the separate Phase 7 responsive task, not this gate.
