# Phase 7 Acceptance — Polish and Proof

> Historical note: this record describes the state when Phase 7 shipped. The README section it
> cites as "Phase 7: Proof" was later replaced by the README's Docs map; the links themselves
> remain in `README.md`.

Phase 7 adds no features. It makes the claims checkable: eight committed screenshots, a feature
matrix with a code location on every row, a bounded REA re-capture, an axe gate over five core
pages, a responsive pass driven by a written audit, and a seed whose history answers the window the
dashboard actually asks for. This record states what shipped, how each claim was measured, and what
is deliberately not done.

Landed on `main` as eight PRs, each merged with a merge commit:

| PR | Scope | Merge commit |
|---|---|---|
| #92 | Design: Phase 7 polish and proof | `e079f3e` |
| #93 | Plan: proof artifacts | `6589e4c` |
| #97 | Task 1: feature matrix | `e678669` |
| #98 | Task 2: eight committed screenshots | `a4dcdd9` |
| #99 | Task 3: bounded REA re-capture | `0cdd0a7` |
| #102 | Task 4: axe accessibility gate | `766f93d` |
| #103 | Task 5: responsive pass | `b96879c` |
| #106 | Task 6: seed window repair | `91de26e` |

Design: `docs/superpowers/specs/2026-12-02-phase-7-polish-and-proof-design.md`.
Plan: `docs/superpowers/plans/2026-12-02-phase-7-wave-1-proof-artifacts.md`.
Spec sections: §7.1–§7.7 (decisions), §8 (constraints), §10 (acceptance criteria), §24 (master
checklist), §25 (matrix source), §26 (out of scope).

## Scope delivered

| Wave | Delivered | Evidence |
|---|---|---|
| Proof artifacts | `docs/FEATURE_MATRIX.md`, `docs/evidence/screenshots/` (8 PNGs), `docs/REA_ANALYSIS.md`, `docs/evidence/rea/` (11 files) | PRs #97, #98, #99 |
| Accessibility | `playwright.a11y.config.ts`, `tests/a11y/a11y.spec.ts`, `docs/ACCESSIBILITY_AUDIT.md` | PR #102 |
| Responsive | `playwright.responsive.config.ts`, `tests/responsive/`, `docs/RESPONSIVE_AUDIT.md` | PR #103 |
| Data honesty | seed history staggered into the default metrics window, per-factory coverage test | PR #106 |
| Record | this document, README links | PR #107 |

**No runtime dependency was added.** `@axe-core/playwright` (^4.14.1) is a dev dependency and is the
only addition. The eight PNGs are the only non-text files added to the repository in this phase.

## Design §24 checklist, line by line

Every line of the master design's checklist
(`docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` §24), with the evidence
that supports it. "Green" means the command was run for this record on `91de26e` unless the cell
names a different revision.

| # | Checklist line | Status | Evidence |
|---|---|---|---|
| 1 | Clean install and dev start work | Done | `npm ci` then `npm run dev:api` boots; `GET /api/health` returns `{"status":"ok","db":"ok","worker":"idle","scheduler":"idle"}`. Production path also verified: `npm run build` → `npm start` → health `ok`, SPA `/` 200. CI job `Deterministic checks` runs `npm ci` from a clean checkout. Covered by `tests/api/health.test.ts`. |
| 2 | Seed creates users, factories, repos, work items, runs, metrics, scorers, benchmarks | Done | `tests/unit/seed.test.ts` — 12 tests including "is idempotent and creates the demo team, users, factories, and memberships", "seeds ninety days of runs with mixed statuses and one run per day in the last thirty", "scores about twenty runs with non-empty reasoning", "seeds one benchmark suite with two completed runs and three configurations"; `tests/unit/seed-domain.test.ts` for repos, work items and definition files. |
| 3 | Full lifecycle works end-to-end in the UI and via API/MCP | Done | UI: `tests/e2e/run-lifecycle.spec.ts`, `tests/e2e/work-item.spec.ts`, `tests/e2e/gates.spec.ts` (40 E2E tests green). API: `tests/api/work-items.test.ts`, `tests/api/runs.test.ts`. MCP: `tests/api/mcp-tools.test.ts` drives `send_task`, `get_task`, `complete_task` over JSON-RPC. |
| 4 | Human spec approval and merge gates are enforced server-side | Done | `tests/api/gates.test.ts`; `tests/unit/rbac.test.ts` "requires at least Factory user for merge and spec approval". Enforcement is server-side: `src/core/rbac.ts` (`assertCanMerge`, `assertCanApproveSpec`) called from
the work-item routes, with `src/core/orchestrator/gates.ts` owning the gate state. |
| 5 | Agents cannot merge or approve specs | Done | `tests/unit/rbac.test.ts` "never allows agents to merge or approve specs"; agent sessions cannot resolve a role that satisfies the gate. |
| 6 | Real local branches, commits, diffs, tests, and PR records exist | Done | `tests/unit/git-workspace.test.ts` (real `git init`/`commit` in a temp dir, worktree reuse), `tests/unit/repo-materialize.test.ts`, `tests/unit/pull-requests.test.ts`. Seeded PRs carry diffs and size bands (`tests/unit/seed.test.ts` "seeds PRs with autonomous, human-pushed, and every size band"). |
| 7 | All 20 MCP tools are implemented and tested | Done | `tests/api/mcp-tools.test.ts` asserts `tools/list` equals a 20-name list exactly. Tools span teams, factories, tasks, connections, tracker scopes, notification routes and definition validation. |
| 8 | Custom webhooks pass auth/dedupe/limit/filter tests | Done | `tests/unit/webhook-auth.test.ts` — bearer, URL token, twelve provider schemes (GitHub, Stripe, Vercel, Sentry, PagerDuty, Slack, Linear, GitLab, Teams, Jira, Azure DevOps, Standard Webhooks) and "verifies over the raw bytes, so a non-UTF-8 body still matches"; `tests/unit/webhook-delivery.test.ts` (dedupe, retention), `tests/unit/rate-limit.test.ts` (token bucket), `tests/unit/matcher.test.ts` and `tests/unit/normalizer-contract.test.ts` (filters), `tests/api/webhooks.test.ts`. |
| 9 | Definitions validate against official schemas; import/export round-trips | Done | `tests/unit/definitions-parse.test.ts`, `tests/unit/domain-schema.test.ts`, `tests/unit/intake-schema.test.ts`, `tests/api/definitions.test.ts`. Schemas are vendored under `schemas/warp/v1alpha1/`. |
| 10 | Model routers resolve to concrete models and reject invalid targets | Done | `tests/unit/definitions-parse.test.ts` "rejects a router target that names auto or another router" and "still rejects an auto or router-name target and an empty target"; `src/core/definitions/parse.ts` validates targets. Seeded `by-task` router: `tests/unit/seed.test.ts` "seeds an open proposal, a by-task router, and a verification run with screenshots". |
| 11 | Local verification requires captured evidence and records the tested commit | Done | `src/core/harness/demo/verify.ts` boots the app, captures screenshots and artifacts, and returns `BLOCKED` when Chromium is unavailable
rather than reporting a pass. Evidence artifacts are `SCREENSHOT`/`TEST_OUTPUT`/`LOG` rows in `artifacts` (CHECK-constrained, `src/db/migrations/0003_orchestrator.sql`). Seeded example: `tests/unit/seed.test.ts` "seeds an open proposal, a by-task router, and a verification run with screenshots". |
| 12 | Follow-up and interrupt semantics work without duplicating work items | Done | `tests/api/intake.test.ts` ("continues the existing work item for a follow-up comment on a linked issue"), `tests/unit/runs-queue.test.ts` and `tests/api/runs.test.ts` (interrupt/retry without duplicate work items), `tests/unit/worker.test.ts`. |
| 13 | Dashboard metrics match seeded data and recompute after new runs | Done | `tests/unit/metrics.test.ts`, `tests/unit/metrics-cache.test.ts` (invalidation on new runs), `tests/api/metrics-wiring.test.ts`, and `tests/unit/seed.test.ts` "gives every demo factory a series inside the default thirty-day window". |
| 14 | Scorers and benchmarks run and persist results | Done | `tests/unit/scorers.test.ts`, `tests/unit/scorer-judge.test.ts`, `tests/unit/benchmark-results.test.ts`, `tests/api/scorers.test.ts`, `tests/api/benchmarks.test.ts`. |
| 15 | Permissions are enforced and visible in the UI | Done | Enforced server-side: `tests/unit/rbac.test.ts` (precedence, null role, agent ban). Visible: `src/web/lib/permissions.ts` `atLeast()` gates controls in 26 components; `tests/e2e/gates.spec.ts` "a viewer sees no gate controls". |
| 16 | SSE updates work without refresh | Done | `tests/api/events.test.ts` — "streams a created work item and replays the buffer", "emits run.created, run.event, and run.updated in order", "replays buffered run events after Last-Event-ID", "only delivers events for factories the caller can see". |
| 17 | `npm run build`, `npm start`, unit/API/E2E tests pass | Done | Measured on `91de26e`: typecheck 0, lint 0, **1030 tests / 82 files**, build 0, **40 E2E**, **5 a11y**, **18 responsive**, Python **6**. Production smoke: build → `npm start` → health `ok`, SPA 200. |
| 18 | Feature matrix and REA report are complete | Done | `docs/FEATURE_MATRIX.md` — 13 feature groups plus an out-of-scope table, **76 rows** (48 Implemented, 13 Partial, 7 Simulated, 8 Out of scope), enforced by `tests/unit/feature-matrix.test.ts`. `docs/REA_ANALYSIS.md` with 11 evidence files under `docs/evidence/rea/`, enforced by `tests/unit/rea-report.test.ts`. |
| 19 | Screenshots captured for login, home, dashboard, agents, work item, runs, automations, benchmarks | Done | Eight PNGs in `docs/evidence/screenshots/`, full-page captures at a 1440×900 viewport (900–3344 px tall), regenerated by `npm run screenshots` (`playwright.screenshots.config.ts`, `tests/screenshots/capture.spec.ts`). |

## Phase 7 acceptance criteria (§10)

| # | Criterion | Measurement |
|---|---|---|
| 1 | Matrix covers §25's thirteen groups and every §26 out-of-scope item; each row has a status, a code location, and a limitation unless Implemented | 13 groups + out-of-scope table, 76 rows; `tests/unit/feature-matrix.test.ts` fails on a missing group, an unknown status, an empty limitation on a non-Implemented row, or a cited path that does not exist. |
| 2 | REA report records target, command, evidence file, findings and limitations for each capture, and every cited path exists | `docs/REA_ANALYSIS.md`, 11 files under `docs/evidence/rea/`; `tests/unit/rea-report.test.ts` checks the cited paths resolve. The report opens with its provenance: a fresh capture on 2026-12-02, not the lost Phase 0 run. |
| 3 | Eight PNGs exist and `npm run screenshots` recreates all eight | 8 files, 40 KB–315 KB, committed under `docs/evidence/screenshots/`; full-page captures at a 1440×900 viewport, so heights run 900–3344 px. Byte-identical output is not required: seeded timestamps differ between runs. |
| 4 | Zero serious or critical axe violations on the five core pages under `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` | `npm run test:a11y` → **5 passed**. Tags and the `serious|critical` threshold are in `tests/a11y/a11y.spec.ts`; best-practice rules are excluded on purpose. |
| 5 | No horizontal scrolling at 390 px on the five core pages, and navigation reachable there | `npm run test:responsive` → **18 passed**. Before the fix, `home` and `dashboard` scrolled to 507 px in a 390 px viewport; now every page reports `390 / 390`. |
| 6 | Every demo factory's default-window run count is within an order of magnitude of its siblings, asserted per factory | `tests/unit/seed.test.ts` "gives every demo factory a series inside the default thirty-day window": ≥5 active days per factory, non-zero totals, max/min < 10. Measured: payments 24, docs 15, web 16 (was 1). |
| 7 | README links the matrix, the screenshots and this document | `README.md` §"Phase 7: Proof". |
| 8 | Every §24 line ticked with evidence, or marked not-done with the reason | The table above. |
| 9 | Gate green on final `main` | `91de26e`: typecheck 0, lint 0, 1030 tests, build 0, 40 E2E, 5 a11y, 18 responsive, 6 Python. A later fix adds one E2E test for the definition editor's accessible name, so `main` carries 41. |

## Accessibility: the gate and the audit

`docs/ACCESSIBILITY_AUDIT.md` records both halves, and they are different things:

- **The gate** covers five pages — login, home, work item, run, dashboard — under four WCAG tags,
  failing on `serious` or `critical`. `npm run test:a11y` → 5 passed.
- **The audit** covered **33 URLs** across `src/web`. It found one violation — `aria-input-field-name`
  (serious) on `/factories/:uid/definition`, an editor surface outside the core loop — which was
  then fixed: the editor's accessible name is now applied through a CodeMirror
  `EditorView.contentAttributes` extension instead of the wrapper that dropped it. The audit now
  reports **0 violations** across all 33 URLs, and `tests/e2e/definition.spec.ts` guards the name
  from CI.

Three violations found while building the gate were fixed rather than suppressed: status-pill
colour contrast, the search button's name mismatch, and the account menu's name mismatch. The
five-page gate has no `test.skip` and no rule suppression, and neither spec uses `overflow-x:
hidden`; both were checked by reverting the fixes and confirming the suites fail. The route-wide
audit is the one spec that skips, and only when `A11Y_AUDIT=1` is unset.

## Responsive: the audit came first

`docs/RESPONSIVE_AUDIT.md` was written **before** the fix, at 390, 834 and 1440 px. It found two
pages scrolling horizontally at 390 px — `home` and `dashboard`, both at 507 px — and identified the
offender as `WorkItemRow`, which both pages render, rather than guessing per page. The fix
(`min-w-0` on the row body, `shrink-0` on the status pill, a compact header) is asserted by
`tests/responsive/responsive.spec.ts`: every core page now reports `client / scroll` equal at all
three widths. Reverting the row fix fails `home` and `dashboard` at 390 px.

One deliberate exception: the factory tab strip uses `overflow-x-auto`. That is a horizontally
scrollable control, not a page that overflows.

## The seed-window defect (§7.6)

The metrics route defaults to a trailing thirty days and the dashboard passes no range, so the
dashboard asks a question the seed was not answering. Measured on a fresh seed:

| Factory | Runs in the default window, before | After |
|---|---|---|
| `fac_demo_payments` | 24 | 24 |
| `fac_demo_docs` | 15 | 15 |
| `fac_demo_web` | **1** | **16** |

Each factory's 90-day total is unchanged by the move — payments 68, docs 16, web 16, before and
after — so the history was moved into the window, not invented. The earliest run is still 90 days
old. Measured by running the seed with `startDay: 25` and again with the previous `45`. The old test checked one factory's 90-day total, which is why
this passed; the new one asserts per-factory coverage inside the window the UI requests, and fails
on the previous seed with `fac_demo_web has runs on too few days`.

## Automated checks on `91de26e`

| Command | Result |
|---|---|
| `npm run typecheck` | 0 |
| `npm run lint` | 0 |
| `npm test` | **1030 passed, 82 files** |
| `npm run build` | 0 |
| `npm run test:e2e` | **40 passed** (41 once the definition editor's accessible name is guarded) |
| `npm run test:a11y` | **5 passed** |
| `npm run test:responsive` | **18 passed** |
| `python3 -m pytest sdk/python/tests -q` | **6 passed** |

CI (`.github/workflows/ci.yml`) runs `Deterministic checks` (typecheck, lint, test, build),
`End-to-end`, `Python SDK`, and — since the §8 gate was extended — `Accessibility`
(`npm run test:a11y`) and `Responsive` (`npm run test:responsive`).

## What is manual, and what is not covered

- **`npm run test:a11y` and `npm run test:responsive` run in CI**, so a regression in either turns
  the PR red. They were manual when this record was first written; the two jobs were added
  afterwards. What stays manual is the *measurement* work: the route-wide audit and
  `npm run screenshots`.
- **`npm run screenshots` is manual** and deliberately excluded from `test:e2e`; otherwise every CI
  run would rewrite eight binaries.
- **The route-wide a11y audit is env-gated** (`A11Y_AUDIT=1`) and is a measurement, not a gate.
- **Live harnesses, live judges and outbound provider calls remain unavailable**, as recorded in
  Phase 4 and the feature matrix. The matrix marks them Simulated or Out of scope rather than
  claiming they work.

## Known limits

- The accessibility gate covers five pages, not the application. The 33-URL audit is a snapshot and
  is clean as of this record, but it is not run in CI, so new routes are not audited automatically.
  The one violation it found is now guarded by an e2e assertion.
- The matrix has 13 Partial rows and 7 Simulated rows. Those limitations are stated per row and are
  the honest shape of the clone, not a defect list to be emptied.
- The REA capture is bounded to public documentation pages. It is evidence of documented behaviour,
  not of Warp's implementation.
- Screenshots are desktop-only full-page captures at a 1440 px viewport; the responsive suite covers
  the other widths numerically, without images.
