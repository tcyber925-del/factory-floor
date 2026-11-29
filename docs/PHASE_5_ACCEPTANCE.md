# Phase 5 Acceptance — Measurement

Phase 5 makes the factory measurable. It records what runs cost, what they produced, and how well
they did, and puts those numbers on the factory dashboard. This record states what shipped, how it
is verified, and what is deliberately absent.

Landed on `main` as nine feature PRs and one fix PR, each merged with a merge commit (all ten
have two parents):

| PR | Scope | Merge commit |
|---|---|---|
| #31 | Measurement schema | `5d91482` |
| #32 | Integer-cents cost model | `e1ff965` |
| #33 | Headline metrics (§18.1) | `4930e4c` |
| #34 | Metrics cache and dashboard endpoint | `dce82f3` |
| #36 | Scorers, demo judge, dispatch (§18.2) | `3405d25` |
| #39 | Benchmarks and trials (§18.3) | `1435892` |
| #40 | Self-improvement proposals | `760de30` |
| #41 | Seeded measurement history | `6650301` |
| #42 | Fix: keep benchmark trials out of self-improvement | `5177fae` |
| #43 | Measurement dashboard | `89efd66` |

Plan: `docs/superpowers/plans/2026-11-14-measurement.md`.
Spec: `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` (§18.1–§18.4,
§7.1, §13.2, §16.2, §19.5, §22).

## Scope delivered

**Schema and IDs.** Migration `0006_measurement.sql` adds `scorers`, `scorer_results`,
`benchmarks`, `benchmark_tasks`, `benchmark_runs`, `benchmark_trials`,
`self_improvement_proposals`, and `metrics_daily`. Migration `0007` replaces the proposal group
index with a partial unique index, so a resolved group can produce a new proposal later. Scorers,
benchmarks, proposals, and daily metrics carry a factory id; tasks, runs, trials, and scorer
results are scoped through their parent rows. IDs use the `sc_`, `scr_`, `bm_`, `bmt_`, `bmr_`,
`bmtl_`, `sip_`, and `md_` prefixes; Drizzle models sit in `src/db/schema.ts`.

**Headline metrics (§18.1).** `computeMetrics` reads runs (with their work-item IDs), pull
requests, scorer results, and proposals. It returns total runs with the five breakdowns §18.1
names (agent type, status, source, model, harness); PRs opened by `created_at` and merged by
`merged_at`; autonomy as autonomous/merged with `null` when nothing merged; four cycle-time
medians (kickoff→PR, PR→first review, first review→merge, kickoff→merge) where kickoff is the
work item's earliest run `queued_at`; the median cost per opened PR; the ten most expensive PRs;
recent scorer cards; and the three newest self-improvement proposals regardless of the requested
range. Benchmark trials are real runs that exist to measure the factory, so one predicate,
`isBenchmarkRun`, removes them and the PRs their runs produced from every headline query.

**Cost attribution.** `attributeSubtreeCosts` in `metrics.ts` walks root runs, sums the stored
`cost_cents` of each root's whole subtree, and splits that amount evenly across every PR produced
anywhere in the subtree. The integer remainder goes to the lowest-numbered PR so the shares sum
exactly to the total. Child runs are never attributed separately.

**The cache.** `metrics_daily` is written by `upsertDailyMetricsForDays` from a run-finished
listener registered in `src/server/app.ts`. The metrics route never reads the cache for a headline
number: it calls `computeMetrics` on every request. It uses a cached day only when the day exists
and its `updated_at` is at least that day's freshness floor, computed from run and PR activity
timestamps; missing or stale days are computed in one pass without cache or audit writes. A
listener exception is logged and swallowed, so it cannot fail a run that succeeded.

**Scorers and the demo judge.** Scorers support CRUD, a label set with a passing score, an agent
filter, a sampling rate, an optional judge model, and a self-improvement opt-in. Creation and
update enforce the vendored scorer schema: 1–20 labels, unique label values, at least one label at
or above the passing score and one below it. Sampling is deterministic — a stable hash of
`(scorer_id, run_id)` against the integer percentage — so `0` never samples and `100` always does.
Sampling and dispatch share a unique index, so sampling twice leaves one result and an on-demand
dispatch replaces the sampled value. Terminal runs only, and disabled scorers never sample.
Automatic sampling returns early for benchmark trials, so only the scorers selected for a
benchmark grade its trials; an on-demand dispatch on a trial run is allowed for a selected
scorer, and no follow-up work-item run is dispatched from a trial. The judge is deterministic: the
same `(scorer, run, artifacts)` input produces the same verdict twice. It is not side-effect-free
— it may read an artifact file from disk when the artifact row has no inline content — but it
never writes. It reads artifact kinds and content (test outcome, review findings naming a file
and line, diff scope) and maps the result onto the scorer's labels. Results and per-scorer
metrics are exposed through the API and shown on the run page.

**Benchmarks.** A suite is bound to an implementing agent and carries tasks. Launch requires at
least two configurations that differ by harness, distinct labels, 1–20 repetitions, and 1–8
concurrency. Each trial is a real work item, created with `createWorkItem` and advanced to
`IMPLEMENT`, plus a real run enqueued through `enqueueRun`, so the run passes through the normal
queue and lifecycle; the work item's `source_ref` marks it as a benchmark trial, and
`nextDispatchFor` refuses to follow it up. Trials run sequentially by default; an unavailable
harness fails the trial with `harness unavailable: <name>` and creates no run. Cancelling a run
leaves finished trials alone and marks the rest cancelled. Results rank configurations by
effective score (mean score × coverage), report the most efficient
(score per cent), the lowest-cost configuration with a passing trial, and a per-task grid.

**Self-improvement.** The feature is opt-in per scorer. Failing, non-benchmark runs are grouped by
scorer, agent, and failure pattern; a group is eligible at the factory's `failedRunThreshold`
(default 3). Creating a proposal writes a suggestion document to a local branch, commits it, and
opens a PR row through `openLocalPr`. The document says it is a suggestion and is not applied. A
partial unique index allows one open proposal per group. Nothing edits a definition or merges a
PR automatically.

**Screens.** The factory overview gains a Measurement group: a from/to range picker, headline
tiles, run-breakdown and cycle-time panels, the most expensive PRs, scorer cards, and the newest
self-improvement PRs. Scorers have list and detail pages, benchmarks have a list and a detail page
with launch and results, and self-improvement has its own page. The run page shows that run's
scorer results. Navigation links all of it. A viewer sees every measurement screen read-only.

**Seed.** The demo seed writes measurement history for days 90 to 1 plus a day-0 run, a `by-task`
router, and one local verification run with a `SCREENSHOT` artifact on its PR. Seeded scorers have
a sampling rate of `0`, so seeding cannot trigger sampling.

## Deviations from the plan

Recorded because the plan's stated shape and the delivered behaviour differ. Each is deliberate
unless stated otherwise.

- **A second migration, `0007`, was needed.** Plan Task 1 specifies one migration, `0006`. The
  original unique index on `(factory_id, group_key)` would have allowed only one proposal per
  failure group for the lifetime of the factory, even after the first was merged or closed.
  `0007` drops it and creates a partial unique index limited to `status = 'OPEN'`.
- **The cost model is implemented and tested but not wired into the metrics path.**
  `src/core/cost.ts` contains the planned integer-cents arithmetic — per-model token rates,
  compute minutes, one platform fee per run row, a single final rounding — and 18 unit tests
  exercise it. No runtime module imports it. `computeMetrics` attributes each run's stored
  `cost_cents` instead. Consequence: changing `DEFAULT_COST_SETTINGS` changes no number a user
  sees, and cost is only as good as what the harness recorded.
- **A scorer's `model` is stored and displayed but never used to dispatch.** Plan Scope says a
  dispatch against an unconfigured model must report `unavailable` rather than silently falling
  back. `dispatchScorer` always runs the deterministic demo judge, `scorer.model` is never read,
  and no `unavailable` response exists for a scorer model. The `unavailable` messages that do
  exist belong to benchmark-trial dispatch, not to models.
- **Run-finished listeners fire before the work-item side effects, not after.** Plan Task 5's
  “How the hook works” item 2 says after `transitionWorkItem`, so a listener observes the settled
  work item. `finishRun` emits after the transaction commits and the lifecycle events are
  published, but before the stage advance, with a comment that a side-effect failure must not
  suppress the hook. A test asserts the listener still runs when the side effect throws. Scorers
  and the metrics cache read the run, not the item's stage, so the ordering is safe for them.
- **Seeded benchmark configurations are display-only.** The seed writes three configurations that
  all use harness `demo`, varying only model and runner, to give the grid three columns, and omits
  `label`. `launchBenchmark` requires configurations to differ by harness and to carry distinct
  labels, so re-launching the seeded set returns `400`. Because a missing label defaults to the
  harness, all three seeded columns also render the label `demo`.
- **Seeded benchmark trials carry a score but no scorer result.** `trialPassing` therefore returns
  `null` for every seeded trial: the seeded results show a recommendation and an efficiency
  ranking, but `lowestCost` and `passRate` are `null` ("not measured"). The seed comment explains
  that benchmark trials are excluded from dashboard scorer cards; the side effect is that a
  seeded benchmark cannot demonstrate the pass-rate or lowest-cost paths. Both are covered by
  unit and API tests with scored trials.
- **One audit row per projection rebuild, not per value.** `metrics_daily` upserts and automatic
  scorer sampling record one `audit_log` row describing the projection; user-initiated mutations
  audit normally. The decision and its carve-out are recorded in
  `docs/agents/domain-invariants.md`, and `tests/api/metrics-wiring.test.ts` asserts exactly one
  row per rebuild.

## Automated checks

All commands run from the repository root. Every number below was measured on 2026-11-29 against
`main` at `89efd66`; the E2E figure was measured on this branch, see ¹.

| Check | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0, 0 problems |
| Unit + API tests | `npm test` | 66 files, 838 tests passing |
| Production build | `npm run build` | exit 0; 2,636 modules; `dist/web/index.html` 0.39 kB, CSS 25.42 kB (gzip 6.01 kB), JS 1,576.61 kB (gzip 493.77 kB) |
| E2E | `npm run test:e2e`¹ | 40 tests passing |
| Production smoke | `PORT=3000 APP_URL=http://localhost:3000 npm start`, then `curl -fsS http://localhost:3000/api/health` | `{"status":"ok","db":"ok","worker":"idle","scheduler":"idle","demoMode":true,...}` |

¹ Measured with the system-Chromium override below; `npm run test:e2e` runs the same suite with
the bundled browser. The override is not committed. Recreate it as
`playwright.local.config.ts`, run `npx playwright test --config playwright.local.config.ts`, and
delete the file afterwards:

```ts
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'retain-on-failure',
    launchOptions: { executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'rm -rf data/e2e && npm run dev:api',
      url: 'http://127.0.0.1:3001/api/health',
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { DATABASE_URL: 'file:./data/e2e/factory.db' },
    },
    {
      command: 'npm run dev:web',
      url: 'http://localhost:5173/login',
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});
```

Phase 5's own coverage:

| Area | Test file | Tests |
|---|---|---|
| Measurement schema and ID prefixes | `tests/unit/measurement-schema.test.ts` | 12 |
| Headline metrics (§18.1) | `tests/unit/metrics.test.ts` | 17 |
| Metrics cache | `tests/unit/metrics-cache.test.ts` | 10 |
| Cost model (not wired; see deviations) | `tests/unit/cost.test.ts` | 18 |
| Deterministic judge | `tests/unit/scorer-judge.test.ts` | 13 |
| Sampling, dispatch, CRUD rules | `tests/unit/scorers.test.ts` | 26 |
| Benchmark result aggregation | `tests/unit/benchmark-results.test.ts` | 18 |
| Self-improvement grouping and proposals | `tests/unit/self-improvement.test.ts` | 25 |
| Metrics endpoint and RBAC | `tests/api/metrics.test.ts` | 15 |
| Cache listener wiring | `tests/api/metrics-wiring.test.ts` | 3 |
| Scorer routes | `tests/api/scorers.test.ts` | 11 |
| Benchmark routes | `tests/api/benchmarks.test.ts` | 25 |
| Self-improvement routes | `tests/api/self-improvement.test.ts` | 10 |
| Measurement UI | `tests/e2e/measurement.spec.ts` | 7 |

That is 139 unit tests, 64 API tests, and 7 E2E tests, 210 in total. The seed and lifecycle suites
were extended in Phase 5 and pass with 11 and 15 tests respectively; the 8-test schedule suite
predates Phase 5 apart from the PR #38 flaky-assertion fix. Those files also contain earlier-phase
tests, so they are not counted above.

The E2E suite also still covers the Phase 1–4 specs. `tests/e2e/measurement.spec.ts` checks the
dashboard headline tiles, the autonomy and cost no-data states, the scorers list and detail pages,
benchmark results and launch, self-improvement, and scorer CRUD.

If Playwright's bundled browser is unavailable on a host that has a system Chromium, point the
runner at it rather than skipping the suite. Recreate the config from the snippet in ¹ above, then:

```bash
npx playwright test --config playwright.local.config.ts
```

## Manual checks

Run `npm run dev` and open `http://localhost:5173`. Log in as `ada@acme.dev` / `factory` (admin),
`lin@acme.dev` / `factory` (editor), or `vic@acme.dev` / `factory` (viewer).

1. **See the dashboard.** Open Payments. The Measurement group shows total runs, PRs opened and
   merged, autonomy, cost per PR, and cycle time, then the run breakdown, cycle time, most
   expensive PRs, scorer cards, and self-improvement PRs. The default range is the last 30 days.
   Observed through the API for that range: 24 runs, 7 PRs opened, 5 merged, autonomy 4 of 5,
   median cost 6 cents, 7 most-expensive PRs, 2 scorer cards, and 1 open proposal.
2. **Change the range.** Set a `from`/`to` that contains no work and apply it. Tiles show zeroes,
   medians show "No data", and no value is `NaN`. Clear the range to return to the default.
3. **Manage a scorer.** Scorers → New scorer. A label set with duplicate values, or one with every
   label on the same side of the passing score, is rejected with a specific message. Save a valid
   scorer, edit its sampling rate, and delete it.
4. **Dispatch on a run.** Open a completed run and dispatch a scorer from the Scorer results
   panel. A result with classification, score, and reasoning appears. Dispatch again; the result
   is replaced rather than duplicated.
5. **Launch a benchmark.** Benchmarks → the implementer suite → Launch. Two configurations that
   differ only by model or runner are rejected before the request. Launch `demo` against
   `openai`: the demo trials succeed and the `openai` trials fail with
   `harness unavailable: openai` and no run row. Observed on the seeded database: `201`, four
   trials, two demo `SUCCEEDED`, two openai `FAILED`; the same-harness launch returned `400`
   with `model and runner are recorded, not executed; configurations must differ by harness`.
6. **Read the results.** The benchmark run page shows the recommendation, the most efficient
   configuration, the per-task grid, and per-configuration coverage and cost. On the seeded runs
   `lowestCost` is absent because no seeded trial has a passing scorer result (see deviations).
7. **Cancel a benchmark run.** Cancel a running run. Finished trials keep their status; pending
   and running trials become `CANCELLED`.
8. **Create a self-improvement proposal.** Self-improvement shows groups and the threshold
   (default 3). An eligible group can be turned into a proposal; the page links to the local PR,
   and the PR contains a suggestion document that says it is not applied.
9. **Confirm a viewer is read-only.** As Vic, open the measurement screens. Everything is visible;
   no create, edit, dispatch, launch, or cancel control is shown. A direct write through the API
   returns `403`.
10. **Inspect the seed.** A fresh demo database contains history for days 90 to 1 plus a day-0
    run, 113 runs, 22 PRs (17 merged), 31 scorer results over 20 runs, 2 completed benchmark runs
    with 6 trials each, 1 open proposal, and a `by-task` router.

## Known limits

- **Live harnesses and judges are Phase 6.** Scoring uses the deterministic demo judge; the demo
  harness executes the work. A scorer's `model` is stored and displayed but not used, so there is
  no live judge and no `unavailable` response for one.
- **Cost is recorded, not modelled at runtime.** The dashboard shows the stored `cost_cents` of
  each run, attributed across subtrees. The demo harness reports no cost, so only seeded history
  (and any harness that reports cost) produces non-zero numbers. `src/core/cost.ts` is not
  called by the metrics path.
- **Benchmark execution is demo-only.** `openai` and `anthropic` fail with `unavailable`;
  `claude-code` and `codex` fail until their CLIs are probed in Phase 6. A failed trial is visible
  and creates no run.
- **Seeded benchmark configurations cannot be relaunched and share a label.** See the deviations
  above; the seed is display data, not a launch fixture.
- **Seeded benchmark trials are unscored.** The seeded benchmark results show a recommendation and
  an efficiency ranking but no pass rate and no lowest-cost pick.
- **The cache has one writer.** `metrics_daily` is populated only by the run-finished listener;
  `rebuildDailyMetrics` is exported but no route, CLI, or scheduler calls it. On a freshly seeded
  database the table is empty and the first dashboard request computes every requested day
  (`seriesSource: "computed"`). That is correct, but it means the cache does not speed up a seed
  until runs finish.
- **The default range is 30 days and the maximum is 3,660.** A wider request is rejected with
  `400`; the series always has exactly one entry per requested day.
- **Cross-day cost can lag.** Cost attribution spans a run's whole subtree, so a day's cost can
  change when a later run in the same subtree finishes. The per-day freshness floor cannot see
  that dependency; the next rebuild or upsert corrects it. This is documented on the route.
- **Self-improvement produces suggestion documents, not applied changes.** The analyzer is the
  deterministic `demo-analyzer`; real model analysis and remote PRs are Phase 6. A proposal is a
  local branch, a commit, and a PR row.
- **No cross-factory rollups, no definition-backed benchmark suites, and no baseline comparison
  across runs.** Benchmarks compare configurations within one run only.
- **The build emits a chunk-size warning.** The SPA bundle is one 1.58 MB chunk (493.77 kB gzip),
  above Vite's 500 kB warning threshold. It is a warning, not a failure.
