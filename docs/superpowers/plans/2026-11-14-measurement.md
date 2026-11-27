# Warp Software Factory — Phase 5 Measurement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (or superpowers:executing-plans) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Phase 5 measurement layer: dashboard metrics and charts computed from real rows, scorers that grade runs automatically and on demand, benchmark suites that compare configurations across repeated trials, self-improvement proposals that turn repeated scorer failures into a pull request, and the seed history that makes all of it legible on first run.

**Architecture:** Phase 5 adds a sixth migration with eight tables — `scorers`, `scorer_results`, `benchmarks`, `benchmark_tasks`, `benchmark_runs`, `benchmark_trials`, `self_improvement_proposals`, and `metrics_daily` — and builds on the Phase 3 run/PR records and the Phase 4 outbox. Two rules shape the whole phase. First, **headline metrics are always recomputed from `runs`, `pull_requests`, and `scorer_results` for the requested range**; `metrics_daily` is a materialized cache for charts, never the source of truth (spec §7.1). Second, **benchmark trials reuse the existing run pipeline** — a trial is a real run created through `enqueueRun` (`src/core/runs.ts`) and executed by the existing worker, tagged with `metadata.benchmarkRunId` and `metadata.trialId`. Scoring does *not* create a run: the demo judge is a pure function over artifacts, so a verdict is computed in-process and stored in `scorer_results`. `RUN_SOURCES` has no scorer value and this plan does not add one; a live LLM judge in Phase 6 is the point where scoring becomes a run.

**Tech Stack:** Node 24, TypeScript (strict), Fastify 5, better-sqlite3, Drizzle ORM, Zod, React 19, Vite, Tailwind v4, TanStack Query, React Router, Radix primitives, Lucide, Vitest, Playwright. No new runtime dependencies: charts are inline SVG built from the existing design tokens, and the demo judge is deterministic arithmetic. A charting library would be the largest dependency in the project for one page.

**Spec:** `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` (§18.1–§18.4 are the four specifications this plan is accountable to; §7.1 for the tables, §13.2 for the endpoint list, §16.2 for the routes, §19.5 for seed history, §22 for phase boundaries).

## Scope

This plan implements **Phase 5 (Measurement)** from spec §22. Phase 5 owns:

- Migration `0006` and Drizzle models for `scorers`, `scorer_results`, `benchmarks`, `benchmark_tasks`, `benchmark_runs`, `benchmark_trials`, `self_improvement_proposals`, and `metrics_daily`.
- **Dashboard metrics (§18.1)**: total runs with breakdowns by agent type, status, source, model, and harness; PRs opened; PRs merged; autonomy; PR cycle time (median kickoff→PR, PR→first review, first review→merge, headline kickoff→merge); cost per PR; the ten most expensive PRs; the run breakdown; scorer cards; and the three newest self-improvement PRs, independent of range.
- **The cost model**: per-model input/output token rates, per-minute compute, and a per-run platform fee, all configurable, all labelled estimates. Run cost includes child runs and splits evenly across the PRs a run produced.
- **Scorers (§18.2)**: CRUD, automatic sampling after terminal runs at `sampling_rate`, on-demand dispatch that replaces the prior result for that `(scorer, run)`, the deterministic demo judge over artifacts, results with classification/score/passing/reasoning, and per-scorer metrics.
- **Benchmarks (§18.3)**: suites bound to one agent, tasks with prompt and correctness criteria, a launch that takes 2+ configurations plus scorers and repetitions, sequential trials that are real runs, results with overall recommendation / most efficient / lowest cost, a comparison chart, per-task scorer grids, expandable trials, and cancel that stops pending trials and marks the run cancelled.
- **Self-improvement (§18.4)**: opt-in per scorer, grouping of repeated failures by scorer/agent/pattern, the demo analyzer proposing a specific change, and a proposal that becomes a real branch/commit/PR through the existing PR path. Nothing is adopted automatically; the UI lists open/merged/closed proposals.
- **UI**: `/factories/:uid` dashboard (metrics, charts, run breakdown, top PRs, scorer cards, self-improvement), `/factories/:uid/scorers`, `/factories/:uid/benchmarks`, `/factories/:uid/self-improvement`, plus scorer results on the run page.
- **Seed (§19.5)**: 90 days of runs/PRs/costs/merges, a mix of autonomous and human-pushed PRs across sizes, scorer results for ~20 runs with reasoning, one benchmark suite with two completed runs across three configurations, one open self-improvement PR, a `by-task` router, and one local verification run with screenshots attached to its PR.

Phase 5 explicitly does **not** own:

- Live judge models. The demo judge is deterministic; an LLM judge arrives with the live harnesses in Phase 6. `scorers.model` is stored and displayed, and a dispatch against an unconfigured model must report `unavailable` rather than silently falling back.
- The developer surface: `/api/v1/*`, OpenAPI, machine API keys, MCP server tools, SDKs (Phase 6). Phase 5 builds `/api/app/*` routes only. The §13.2 `scorer_dispatch` and benchmark endpoints listed under `/api/v1` are Phase 6 aliases over the same core.
- Live harnesses (`openai`, `anthropic`, `claude-code`, `codex`). Benchmark trials run on the demo harness; a configuration naming a live harness records `unavailable` and the trial fails with that reason rather than pretending to score a run that never happened.
- Real provider API calls. A self-improvement proposal opens a PR through the existing local Git path, exactly as Phase 3 does; pushing to a real remote is Phase 6.
- Responsive/accessibility polish, screenshots, feature matrix, REA report (Phase 7). Phase 5 ships a working dashboard, not the final design pass.

## Global Constraints

- Node.js 24, TypeScript strict mode, ESM, one `tsconfig.json`. Keep `noUncheckedIndexedAccess` and `noImplicitOverride`. Every indexed access returns `T | undefined`.
- All API failures use `{ "error": { "code", "message", "details" } }` via `AppError`.
- Every mutation writes an `audit_log` row in the **same transaction** as the mutation.
- **OPEN DECISION — needs owner sign-off before Task 4 and Task 5 are implemented.** `AGENTS.md`
  states unconditionally that "every mutation writes an `audit_log` row in the same transaction".
  Two Phase 5 writes are derived projections rather than user actions — the `metrics_daily`
  cache rebuild/upsert and automatic `scorer_results` sampling — and auditing them would write one
  row per scheduler tick, which is noise that buries real mutations. This plan **does not silently
  exempt them**. It requires one of two explicit choices, recorded in `AGENTS.md` first:
  (a) audit them like anything else and accept the volume, or (b) amend `AGENTS.md` to carve out
  derived projections and name exactly which writes qualify. Until that decision is recorded,
  implementers should audit everything. Every *user-initiated* mutation (scorer CRUD, on-demand
  dispatch, benchmark launch and cancel, proposal creation) is audited either way.
- All timestamps are ISO 8601 UTC strings. Internal IDs are prefixed ULIDs (`sc_`, `scr_`, `bm_`, `bmt_`, `bmr_`, `bmtl_`, `sip_`, `md_`); **every** `uid` column (`scorers`, `benchmarks`, `benchmark_runs`, `self_improvement_proposals`)
is `uuid()` v4, not a prefixed ULID, matching the existing convention. `src/core/ids.ts` already declares `scorer` (`sc_`) and `benchmark` (`bm_`); extend it rather than redefining.
- **Headline metrics are recomputed, never read from the cache.** `metrics_daily` is written by a rebuild job and read only by charts. A test must assert that a metric endpoint returns correct numbers when `metrics_daily` is empty, and again after a run is added without a cache rebuild.
- **Median, not mean, for cycle time and cost.** §18.1 says median for both. An even-sized set takes the mean of the two middle values; document that in the function and test it, because "median" implemented as `sorted[n/2]` is wrong for even counts.
- **Opened and merged counts use different sources.** §18.1 is explicit that a range's merged count can exceed its opened count, because merged counts PRs merged *in* the range while opened counts PRs opened *in* it. Do not "fix" this by intersecting the two sets.
- **Stage medians do not sum.** §18.1 says so directly. Never assert `kickoff→PR + PR→review + review→merge === kickoff→merge`; a test that does will fail on real data and the metric is still right.
- **Autonomy is a PR ratio, not a run ratio**: merged PRs with `human_push_count = 0` over merged PRs, both restricted to the range. An empty denominator yields `null`, not `0`, so the UI can show "no data" instead of "0%".
- **Cost is integer cents everywhere.** No floats in the database or the API. Rates are stored as integer cents-per-million-tokens or cents-per-minute **per model**. Apply each run's own model rates to its own tokens, accumulate exact integer numerators, add one platform fee **per run row**, and round exactly once at the end (Task 2 step 3 spells out the order).
- **Subtree cost is attributed by root runs only.** Each root run's whole subtree cost is split across every PR in that subtree, so each PR is attributed once; child runs are never attributed separately, or their cost counts twice.
- **A benchmark trial is a real run.** It goes through `enqueueRun` and the existing worker, carries `metadata.benchmarkRunId` and `metadata.trialId`, and appears in the normal run list. Do not build a second execution path.
- **Scoring never mutates the run.** A scorer result is a separate row. `runs.status` is not touched by scoring, including a failing score.
- **Scoring is idempotent per `(scorer_id, run_id)`.** On-demand dispatch replaces the prior result (delete-then-insert in one transaction, or upsert on a unique index). Automatic sampling must not create duplicates when the same terminal run is observed twice.
- **The demo judge is a pure function** over `(scorer, run, artifacts)` with no database, clock, or randomness. Seeded variation comes from the artifact content, not from `Math.random()`.
- **Benchmark trials are excluded from the dashboard and from self-improvement.** A trial is a real
  run that can open a real PR, so without a filter the dashboard's total runs, PR counts, cost per
  PR, and self-improvement's failure grouping would all be contaminated by synthetic work that
  exists to measure the factory rather than to be delivered by it. Every §18.1 query and the
  failure-grouping query therefore exclude runs whose `metadata` contains `benchmarkRunId`, and the
  corresponding PRs (join through `pull_requests.run_id`). Expose the exclusion as one shared
  predicate, `isBenchmarkRun`, so it cannot be forgotten in one query and applied in another. Test
  it: a benchmark trial must not change any headline metric, and a failing trial must not create a
  self-improvement proposal.
- **No metric may be computed in the SPA.** Every number on the dashboard comes from an endpoint that ran the query, so the API and the UI cannot disagree and the numbers are testable without a browser.
- RBAC on every route; factory role beats team role; no role means no access. A viewer sees the dashboard and scorers read-only and cannot create, dispatch, or launch.
- No Warp assets, fonts, icons, prompts, or copy. Lucide icons and original labels.
- Do not break Phase 1–4 behavior or tests. The Phase 4 E2E suite is 33 tests; it must stay green.
- `data/` is gitignored. Tests use `:memory:` or a temp directory and a temp `dataDir`; never the real `data/factory.db`.

## Review Focus

Reviewers should check these hardest; each is a place this phase can be subtly wrong:

- **Median on even-sized inputs.** The single most likely bug in the phase. `[1,2,3,4]` is `2.5`, not `3`. Cycle time, cost per PR, and every stage median use it.
- **Opened vs merged denominators.** §18.1 deliberately lets merged exceed opened. A reviewer who "fixes" this breaks a stated requirement.
- **Autonomy null vs zero.** `0/0` is `null`. Rendering `0%` claims the factory merged work with human pushes when it merged nothing.
- **Cost attribution to PRs.** A run with children contributes its whole subtree, split evenly across its PRs. A parent run with no PR contributes nothing to per-PR cost but still counts in total run cost. Both halves need a test.
- **Cache staleness.** A stale `metrics_daily` must never change a headline number. If a test passes with the cache deleted and fails with a stale row present, the endpoint is reading the cache.
- **Scorer idempotency.** Sampling twice on one terminal run must leave one result. Dispatch after sampling must leave one result, with the newer value.
- **Benchmark trials bypass automatic sampling.** A trial's runs carry `metadata.benchmarkRunId`, and `maybeSample` returns early for those — the benchmark run's own `scorer_ids` decide the scoring. A scorer not selected for that benchmark must not leave a row that changes the trial's mean. The unique index prevents duplicate *rows*, not extra *scorers*, so assert that a terminal trial run yields exactly the selected scorer results and nothing else.
- **Trial cancellation.** Cancel must stop *pending* trials and mark the run `CANCELLED`, while leaving already-finished trials and their scores intact.
- **Proposal safety.** A self-improvement proposal is a PR a human reviews. It must never write to `main`, and must never be applied automatically.

---

## File Structure

New and changed files, grouped by responsibility:

```
src/core/
  ids.ts                               # (exists) add scr_/bmt_/bmr_/bmtl_/sip_/md_ prefixes
  metrics.ts                           # §18.1 computation from runs/pull_requests/scorer_results
  metrics-cache.ts                     # metrics_daily rebuild + incremental update
  cost.ts                              # cost model: token rates, compute minutes, platform fee
  scorers.ts                           # scorer CRUD, sampling policy, dispatch
  scorer-judge.ts                      # deterministic demo judge over artifacts
  benchmarks.ts                        # suites, tasks, launch, trial orchestration, cancel
  benchmark-results.ts                 # recommendation / efficient / cheapest, grids
  self-improvement.ts                  # failure grouping, proposal creation via PR path
  seed.ts                              # (exists) add 90 days of history, scorers, benchmarks

src/db/
  schema.ts                            # Phase 5 tables appended
  migrations/0006_measurement.sql

src/server/
  app.ts                               # register measurement routes
  routes/
    metrics.ts                         # dashboard metrics + cache rebuild
    scorers.ts                         # scorer CRUD, results, metrics, dispatch
    benchmarks.ts                      # suites, tasks, runs, trials, cancel, results
    self-improvement.ts                # proposals list + create

src/shared/
  types.ts                             # (exists) add Scorer/Benchmark/Proposal/Metrics DTOs

src/web/
  lib/api.ts                           # (exists) add measurement client calls
  lib/queries.ts                       # (exists) add measurement query keys + invalidations
  components/
    MetricCards.tsx                    # headline tiles with null-aware rendering
    RunBreakdownChart.tsx              # stacked bars by status/agent/source/model
    CycleTimeChart.tsx                 # median stage bars, explicitly not summed
    TopPrsTable.tsx                    # ten most expensive PRs
    ScorerCard.tsx                     # classification distribution
    ScorerEditor.tsx                   # labels, passing score, sampling, model, self-improvement
    BenchmarkLaunch.tsx                # configurations + scorers + repetitions
    BenchmarkResults.tsx               # recommendation, comparison chart, task grids
    TrialRow.tsx                       # expandable trial
    ProposalList.tsx                   # open/merged/closed proposals
  routes/
    Factory.tsx                        # (exists) becomes the dashboard
    FactoryScorers.tsx                 # /factories/:uid/scorers
    FactoryScorer.tsx                  # /factories/:uid/scorers/:scorerName
    FactoryBenchmarks.tsx              # /factories/:uid/benchmarks
    FactoryBenchmark.tsx               # /factories/:uid/benchmarks/:benchmarkUid
    FactorySelfImprovement.tsx         # /factories/:uid/self-improvement
    Run.tsx                            # (exists) add scorer results
  App.tsx                              # (exists) register the measurement routes

tests/unit/
  metrics.test.ts                      # every §18.1 metric, including empty and even-sized inputs
  metrics-cache.test.ts                # cache never changes a headline number
  cost.test.ts                         # token/compute/fee arithmetic, integer cents, rounding
  scorer-judge.test.ts                 # deterministic judge, artifact-driven
  scorers.test.ts                      # sampling, idempotency, dispatch replacement
  benchmark-results.test.ts            # recommendation, efficiency, cheapest, ties
  self-improvement.test.ts             # grouping and proposal creation
tests/api/
  metrics.test.ts
  scorers.test.ts
  benchmarks.test.ts
  self-improvement.test.ts
tests/e2e/
  measurement.spec.ts
```

---

## Task 1: Measurement migration, Drizzle models, and ID prefixes

**Files:**
- Create: `src/db/migrations/0006_measurement.sql`
- Modify: `src/db/schema.ts`, `src/core/ids.ts`, `src/shared/types.ts`
- Test: `tests/unit/measurement-schema.test.ts`

**Interfaces:**
- Consumes: the migration runner (`migrate`), `factories`, `agents`, `runs`, `pull_requests`, `factory_files`.
- Produces: eight tables and their Drizzle models; `scr_`/`bmt_`/`bmr_`/`bmtl_`/`sip_`/`md_` prefixes;
  DTO enums for **benchmark status, trial status, and proposal status** — but **not** for
  `classification`, which is `string` validated against the owning scorer's label set (see below).

- [ ] **Step 1: Write the failing migration test**

Create `tests/unit/measurement-schema.test.ts` asserting:
- The eight tables exist after `migrate(sqlite)`.
- `scorer_results.score` is a real in `0..1` and rejects `1.01`; `scorer_results.classification` has
  **no database enum** — it is validated in the application against the owning scorer's label set.
  The vendored `schemas/warp/v1alpha1/scorer.schema.json` defines `labels[].score` and
  `passingScore` as `0..1` and treats classifications as per-scorer label values, so a fixed
  database enum would reject valid definition-backed scorers.
- `benchmark_runs.status` rejects a value outside `('QUEUED','RUNNING','SUCCEEDED','FAILED','CANCELLED')`.
- `benchmark_trials.status` rejects a value outside `('PENDING','RUNNING','SUCCEEDED','FAILED','CANCELLED')`.
- `self_improvement_proposals.status` rejects a value outside `('OPEN','MERGED','CLOSED')`.
- `metrics_daily` has a unique index on `(factory_id, date)`.
- `scorer_results` has a unique index on `(scorer_id, run_id)` — this is what makes dispatch idempotent.
- A `0005`-era database upgrades to `0006` without data loss, using the existing upgrade test's pattern.

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run tests/unit/measurement-schema.test.ts --reporter=dot`
Expected: FAIL — no such tables.

- [ ] **Step 3: Write the migration**

Create `src/db/migrations/0006_measurement.sql` following `0004_intake.sql`'s conventions (text PKs, `uid` unique, ISO text timestamps, integer cents, `check` constraints on enums, FKs with `on delete cascade` for children of a factory and `set null` for a `run_id`). Copy column lists from spec §7.1 exactly; do not add columns the spec does not list except where noted:

- `scorers`: id, uid, factory_id, name, description, agent_names JSON, labels JSON, passing_score, sampling_rate, model, self_improvement, instructions, enabled, source_path.
- `scorer_results`: id, scorer_id, run_id, classification, score, passing, reasoning, created_at.
- `benchmarks`: id, uid, factory_id, name, description, agent_id, source_path.
- `benchmark_tasks`: id, benchmark_id, name, prompt, correctness_criteria, source_run_id.
- `benchmark_runs`: id, uid, benchmark_id, status, configurations JSON, scorer_ids JSON, repetitions, total_cost_cents, started_at, finished_at, **concurrency** (integer, default 1).
  The added `concurrency` column is a deliberate deviation from §7.1: §18.3 says trials run
  "sequentially or with limited concurrency", and Task 6's orchestration needs a stored cap.
- `benchmark_trials`: id, benchmark_run_id, task_id, configuration JSON, run_id, status, score, cost_cents, **error**.
  The added `error` column is a deliberate deviation from §7.1: a live-harness configuration must
  record *why* it failed (`unavailable`) even when no run row was ever created, and §7.1 has nowhere
  to put that reason.
- `self_improvement_proposals`: id, uid, factory_id, status, summary, analysis_model, run_id, pull_request_id, created_at, **group_key**.
  The added `group_key` (deterministic `scorer_id:agent_id:pattern`, hashed) carries a **unique index
  on `(factory_id, group_key)`** — that constraint, not application logic, is what stops a second
  proposal for the same failure group when grouping re-runs.
- `metrics_daily`: id, factory_id, date, runs, run_breakdown JSON, prs_opened, prs_merged, autonomy_merged, autonomy_total, median_cycle_minutes, median_cost_cents, updated_at.

Note the deviation: spec §7.1 gives `benchmarks` a `source_path` and `benchmark_tasks` a `source_run_id`, and both are nullable. Keep them nullable; definition-backed suites arrive with the WARP-mode work, not here.

- [ ] **Step 4: Add the Drizzle models and prefixes**

Append models to `src/db/schema.ts` mirroring the migration exactly. Extend `src/core/ids.ts` with `scorerResult: prefixed('scr_')`, `benchmarkTask: prefixed('bmt_')`, `benchmarkRun: prefixed('bmr_')`, `benchmarkTrial: prefixed('bmtl_')`, `selfImprovementProposal: prefixed('sip_')`, `metricsDaily: prefixed('md_')`. Add DTO enums to `src/shared/types.ts`.

- [ ] **Step 5: Run the test and the full suite**

Run: `npx vitest run tests/unit/measurement-schema.test.ts --reporter=dot` → PASS.
Run: `npx vitest run --reporter=dot` → the existing 627 still pass.
Run: `npx tsc --noEmit` → clean.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(measurement): migration 0006, models, and id prefixes"
```

---

## Task 2: Cost model

**Files:**
- Create: `src/core/cost.ts`
- Test: `tests/unit/cost.test.ts`

**Interfaces:**
- Produces: `estimateRunCost(run, children, settings): { cents: number; breakdown: CostBreakdown }` and `costPerPr(runs, prs, settings): number | null`.

- [ ] **Step 1: Write the failing test**

`tests/unit/cost.test.ts` asserts:
- A run with 1,000,000 input and 500,000 output tokens at 300/1500 cents per million costs `300 + 750 = 1050` cents.
- Compute minutes round up to whole cents only at the end; a 0.4-cent result is `0`, a 0.6-cent result is `1`.
- A run's total includes its children's tokens and compute.
- A platform fee of 25 cents applies **once per run row** — a parent with two children pays 75
  cents of fees, not 25.
- A run with two PRs splits its cost evenly, and the two shares sum exactly to the total (no lost cent — assign the remainder to the first PR and test it).
- A run with no PR contributes to total cost but not to per-PR cost.
- An unknown model uses the default rate rather than throwing.

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run tests/unit/cost.test.ts --reporter=dot` → FAIL.

- [ ] **Step 3: Implement `cost.ts`**

Store rates as integer cents per million tokens and cents per minute. **Apply each run's own
model rates to its own tokens, accumulate exact numerators, and round exactly once at the end:**

1. For **each run in the subtree independently**, convert its own input and output tokens using
   *that run's own model* rates. Rates are per model, so tokens must never be summed across runs
   before a rate is applied — a child on a cheap model would otherwise be billed at the parent's
   rate. Keep the numerator unrounded (`tokens * ratePerMillion`, denominator `1_000_000`) and add
   it to a running numerator.
2. Convert each run's compute minutes the same way (numerator `minutes * ratePerMinute`,
   denominator `1`), again per run.
3. Add the platform fee **once per run row in the subtree** — a parent with two children pays three
   fees. The Step 1 test must assert exactly that.
4. **Bring everything to one common denominator before summing.** Token numerators are over
   `1_000_000`, compute numerators are over `1`, and the platform fee is already whole cents. Scale
   compute and fee numerators by `1_000_000` so every term is over `1_000_000`, sum, then round once:
   `Math.round(totalNumerator / 1_000_000)`. Mixing denominators and dividing by one of them is
   dimensionally wrong and would under-report compute cost by six orders of magnitude.

Rounding each component separately can differ from one final rounding by a cent, which is why the
order is specified. Add a test whose rates and token counts make per-component rounding and final
rounding disagree, and assert the final rounding wins. Add a second test with a parent and child on
**different models** whose result differs from billing both at either single rate — that is the
test that catches the summed-tokens bug.

**No double counting across PRs (#6).** The unit of attribution is the **root run**: for each run
with no `parent_run_id`, compute its whole subtree cost once, then split that amount evenly across
**every PR produced anywhere in that subtree** (the root's own PRs *and* its descendants' PRs), so
each PR is attributed exactly once. Child runs are never attributed independently — their cost is
already inside the root's total. A root with no PR anywhere in its subtree contributes to total run
cost but to no per-PR cost.

Implement as an explicit walk over root runs, never by iterating all runs. Test the case where both
a parent and a child have a PR: the child's PR receives a share of the parent's subtree, the sum
across all PRs equals the sum across all root subtrees, and no run is counted twice.

- [ ] **Step 4: Run the test** → PASS. Run `npx tsc --noEmit` → clean.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(measurement): integer-cents cost model with per-PR attribution"
```

---

## Task 3: Metrics computation (§18.1)

**Files:**
- Create: `src/core/metrics.ts`
- Test: `tests/unit/metrics.test.ts`

**Interfaces:**
- Produces: `computeMetrics(db, { factoryId, from, to }): FactoryMetrics`, plus the exported helpers `median(values)`, `autonomyRatio(merged)`, `cycleTime(prs)`, and `mostExpensivePrs(prs, limit)`.

- [ ] **Step 1: Write the failing test**

`tests/unit/metrics.test.ts` builds a small fixture (a factory, an agent, runs across statuses/sources/models/harnesses, PRs with varied `created_at`/`first_review_at`/`merged_at`/`human_push_count`) and asserts each §18.1 metric:

- Total runs and each of the **five** breakdowns §18.1 names: agent type, status, source, model,
  and harness. Harness is a first-class breakdown, not an afterthought: a factory can run the same
  model through `demo` and a live harness, and the dashboard must show that split.
- PRs opened counts by `created_at` in range; PRs merged counts by `merged_at` in range; a PR opened before the range and merged inside it appears in merged but not opened.
- Autonomy: 2 of 3 merged with `human_push_count = 0` is `0.666…`; zero merged is `null`, not `0`.
- Cycle time: three stages each get their own median, and the headline is kickoff→merge.
  **Kickoff is the work item's earliest run `queuedAt`** — `MIN(runs.queued_at)` over *all* runs of
  the PR's work item, not the PR's own run. The PR is produced by the IMPLEMENT or REVIEW run, so
  using that run's `queuedAt` would omit TRIAGE and SPEC and understate cycle time. Using the work
  item's first run is the moment work actually began. Not `startedAt` (excludes queue wait) and not
  the PR's `createdAt` (that is the stage's endpoint). Assert that a work item whose TRIAGE run was
  queued long before its IMPLEMENT run measures kickoff from the TRIAGE run's `queuedAt`.
- **A merged PR with `firstReviewAt: null` is skipped from the review-stage median** and excluded
  from `review→merge`, but still contributes to kickoff→PR and to the headline kickoff→merge, which
  never requires a review. `src/core/seed-runs.ts` writes such PRs, so this is not hypothetical.
  Assert the counts: with 3 merged PRs and 1 lacking a review, the review-stage median is over 2.
- **`median([1,2,3,4]) === 2.5`** and `median([1,2,3]) === 2`.
- Cost per PR is the median over PRs opened in range, with run cost including children.
- Most expensive PRs returns ten, descending, and fewer than ten when fewer exist.
- Scorer cards return the recent classification distribution per scorer.
- Self-improvement PRs returns three, newest first, **regardless of the requested range**.
- An empty factory returns zero counts, `null` medians, `null` autonomy, and empty arrays — never `NaN`.

- [ ] **Step 2: Run it and confirm it fails** → FAIL.

- [ ] **Step 3: Implement `metrics.ts`**

Write `median` once and use it everywhere. Query with Drizzle rather than raw SQL where practical; where a group-by is clearer in SQL, keep it in one place and test it. Do not compute anything in the SPA.

- [ ] **Step 4: Run the test** → PASS. `npx tsc --noEmit` → clean.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(measurement): §18.1 metrics with median and null-safe ratios"
```

---

## Task 4: Metrics cache and the dashboard endpoint

**Files:**
- Create: `src/core/metrics-cache.ts`, `src/server/routes/metrics.ts`
- Modify: `src/server/app.ts` (register the `onRunFinished` cache listener), `src/core/runs.ts`
  (add the `onRunFinished` listener list — introduced here, reused by Tasks 5 and 6)
- Test: `tests/unit/metrics-cache.test.ts`, `tests/api/metrics.test.ts`

**Interfaces:**
- Produces: `rebuildDailyMetrics(db, factoryId, days)`, `upsertDailyMetrics(db, factoryId, date)`, and `GET /api/app/factories/:uid/metrics?from=&to=`.

- [ ] **Step 1: Write the failing tests**

`tests/unit/metrics-cache.test.ts` asserts:
- A rebuild writes one `metrics_daily` row per day with runs.
- Rebuilding twice does not duplicate rows (unique index on factory+date).
- **A headline metric computed with a deliberately stale cache row equals the metric computed with the cache deleted.** This is the test that proves the cache is not the source of truth.

`tests/api/metrics.test.ts` asserts:
- `GET metrics` returns the full payload for a manager, `401` unauthenticated, `403` for a non-member, `404` for an unknown factory.
- A viewer can read metrics.
- Adding a run changes the response without a cache rebuild.

- [ ] **Step 2: Run them and confirm they fail** → FAIL.

- [ ] **Step 3: Implement the cache and the route**

`metrics_daily` is written by `rebuildDailyMetrics` and by `upsertDailyMetrics`, which runs from a
`onRunFinished` listener registered in `src/server/app.ts` — **not** from inside `finishRun`, for the
reasons Task 5 gives (no import cycle, no listener failure breaking run completion). The route calls
`computeMetrics` and never reads `metrics_daily` for a headline number; it may read the cache for
the chart series, and must fall back to computing when the cache is empty.

- [ ] **Step 4: Run the tests** → PASS. Run the full suite and `tsc` → clean.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(measurement): metrics cache and dashboard endpoint"
```

---

## Task 5: Scorers, the demo judge, and dispatch (§18.2)

**Files:**
- Create: `src/core/scorers.ts`, `src/core/scorer-judge.ts`, `src/server/routes/scorers.ts`
- Modify: `src/server/app.ts`, `src/core/runs.ts` (a post-commit hook, **not** a direct call)
- Test: `tests/unit/scorers.test.ts`, `tests/unit/scorer-judge.test.ts`, `tests/api/scorers.test.ts`

**Interfaces:**
- Consumes: `artifacts`, `runs`, `agents`, and a `runs.ts` completion hook.

**How the hook works (and why it is not a direct call).** `scorers.ts` needs to run when a run
finishes, but `runs.ts` must not import `scorers.ts`: `scorers.ts` imports `finishRun`'s siblings,
and a direct call would create an import cycle. It would also be unsafe — a judge exception inside
`finishRun` would throw out of the run-completion transaction and could roll back or fail a run that
actually succeeded. So:

1. `runs.ts` exports `onRunFinished(listener)` — a module-level listener list, registered at server
   boot in `src/server/app.ts`. Nothing in `runs.ts` imports anything from Phase 5.
2. `finishRun` **commits first, then invokes listeners at the very end of the function** — after
   the transaction *and* after its `transitionWorkItem` side effects (`src/core/runs.ts:513-560`),
   so a listener observes the settled work item, not a stale one. Each listener runs in a
   `try/catch` that logs and swallows; a listener failure must never fail a run.
3. `scorers.ts` registers its sampling listener; `metrics-cache.ts` registers its cache-update
   listener; `benchmarks.ts` registers its trial-advance listener. Order does not matter because
   each is independent and idempotent.
4. Test it directly: a listener that throws must leave the run `SUCCEEDED`, the transaction
   committed, and no exception reaching the caller.
- Produces: `judge(scorer, run, artifacts): ScorerVerdict`, `maybeSample(db, run)`, `dispatchScorer(db, scorerId, runId)`, and the scorer CRUD + results + metrics routes.

- [ ] **Step 1: Write the failing tests**

`tests/unit/scorer-judge.test.ts` asserts:
- The same `(scorer, run, artifacts)` input produces the same verdict twice — the judge is pure.
- A run with a test artifact that reports passing scores higher than one with no test artifact.
- The verdict maps onto the scorer's label set and its `passing_score`.
- An empty artifact set yields a low score with reasoning that says so, not a crash.

`tests/unit/scorers.test.ts` asserts:
- `maybeSample` creates one result for a terminal run whose agent is in `agent_names` and whose sampling rate selects it.
- **Calling `maybeSample` twice on the same run leaves one result.**
- `dispatchScorer` after `maybeSample` leaves one result, with the newer value.
- `sampling_rate` is an integer **percent, `0..100`**, matching the vendored schema's `samplingRate`
  (`0..100`, default 10, 0 disables). Selection is **deterministic, not `Math.random()`**: hash
  `(scorer_id, run_id)` with a stable function and select when `hash % 100 < sampling_rate`. Test
  that the same pair always selects or always does not, that `0` never selects, and that `100`
  always selects.
- Scorer creation enforces the vendored schema's invariants (`schemas/warp/v1alpha1/scorer.schema.json`):
  label values are unique, there are 1–20 labels, at least one label scores at or above
  `passing_score`, and at least one below it. Reject each violation with `400` and a distinct message.
- A disabled scorer never samples.
- A scorer whose `agent_names` excludes the run's agent never samples.
- Sampling a `RUNNING` run does nothing.

`tests/api/scorers.test.ts` asserts CRUD, RBAC (viewer read-only, `403` on create/dispatch), `404` on unknown scorer, and results pagination.

- [ ] **Step 2: Run them and confirm they fail** → FAIL.

- [ ] **Step 3: Implement the judge, the policy, and the routes**

The judge reads artifact kinds and content and scores deterministically: presence and outcome of `TEST_OUTPUT`, whether a `REVIEW` artifact's findings name a file and a line, and whether the diff is scoped. Seeded variety comes from artifact content. Use the unique index from Task 1 for idempotency rather than read-then-write.

- [ ] **Step 4: Run the tests** → PASS. Full suite + `tsc` → clean.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(measurement): scorers, deterministic demo judge, idempotent dispatch"
```

---

## Task 6: Benchmarks and trials (§18.3)

**Files:**
- Create: `src/core/benchmarks.ts`, `src/core/benchmark-results.ts`, `src/server/routes/benchmarks.ts`
- Modify: `src/server/app.ts` (register the trial-advance listener),
  `src/core/orchestrator/lifecycle.ts` (`NextDispatchInput.isBenchmark`, `nextDispatchFor` returns
  `null` for benchmark items), **`src/core/orchestrator/worker.ts`** (`dispatchNextRun` must read the
  `benchmark` label and pass `isBenchmark`, or the guard never fires), `src/db/schema.ts` +
  `0006_measurement.sql` (`benchmark_runs.concurrency`)
- Test: `tests/unit/benchmark-results.test.ts`, `tests/api/benchmarks.test.ts`

**Interfaces:**
- Consumes: `enqueueRun` and `finishRun` (`src/core/runs.ts`), the worker in
  `src/core/orchestrator/worker.ts`, `scorers`, `judge`.
- Produces: `launchBenchmark(db, { benchmarkId, configurations, scorerIds, repetitions })`, `cancelBenchmarkRun(db, id)`, `summarizeResults(db, benchmarkRunId)`, and the suite/task/run/trial routes.
- Modifies: `src/core/orchestrator/lifecycle.ts` (`isBenchmark` dispatch guard),
  `src/core/runs.ts` (the `onRunFinished` hook only — **`EnqueueRunInput` is unchanged**, see #6).

**Why this task must touch the run pipeline.** `EnqueueRunInput` requires `workItemId`, `agentId`,
and `stage`, and `enqueueRun` validates the agent type against the stage
(`AGENT_TYPES_FOR_STAGE`, `src/core/runs.ts:248-255`). A benchmark trial therefore cannot be
enqueued as this plan first described. The fixes below add the `onRunFinished` hook to `runs.ts` and
a dispatch guard to `lifecycle.ts`; `EnqueueRunInput` itself stays as it is (point 6). Resolve it
explicitly:

1. **Every trial gets a real work item, created at `TRIAGE` (the only stage `createWorkItem`
   writes — `src/core/work-items.ts:70-83`), labelled `benchmark`.** The item is then moved to
   `IMPLEMENT` by a legal `transitionWorkItem` call (`LEGAL_STAGE_EDGES.TRIAGE` includes
   `IMPLEMENT`, `src/core/work-items.ts:211-219`), and the trial's run runs at `IMPLEMENT`.
   The `isBenchmark` guard in point 2 is what stops the dispatch loop: without it, the finished
   item is still `ACTIVE`, and `dispatchNextRun` → `nextDispatchFor`
   (`src/core/orchestrator/lifecycle.ts:57-75`) queues a stray run for it after every finish
   (`worker.ts:465-480`).
2. **Trial work items are excluded from dispatch.** Even at `IMPLEMENT` a finished trial item is
   still `ACTIVE`, so `nextDispatchFor` would queue another `IMPLEMENT` run. Extend
   `NextDispatchInput` with `isBenchmark: boolean` and have `nextDispatchFor` return `null` when it
   is true. Detect it from the `benchmark` label on the work item. This is the primary guard and it
   holds regardless of ordering.
3. **Settle the item after the trial run finishes, using only legal edges.** `LEGAL_STAGE_EDGES`
   does **not** allow `IMPLEMENT → COMPLETE` (`IMPLEMENT: ['REVIEW','SPEC','CANCELLED']`), so a
   finished trial must not be marked `COMPLETE` from `IMPLEMENT` — that throws `409`. Instead:
   a successful trial moves `IMPLEMENT → REVIEW → COMPLETE` is **not** wanted either (it would
   enqueue a review run). The correct settlement is to transition to `CANCELLED` with a reason of
   `benchmark trial finished`, or — preferred — to leave the stage and set only
   `toStatus: 'COMPLETE'` on the existing `transitionWorkItem` API if it permits a status-only
   update. **Verify which the API allows before implementing; do not assume.** Either way the
   `isBenchmark` guard (point 2) is the correctness fix and settlement is cosmetic.
4. **Use `source_type='API'`.** `work_items.source_type` is a CHECK constraint limited to
   `('MANUAL','API','SCHEDULE','WEBHOOK','INTEGRATION')` (`src/db/migrations/0002_domain.sql:167`),
   so inventing `BENCHMARK` would fail at insert. The origin is already carried by
   `metadata.benchmarkRunId` on the run and by the `benchmark` label on the item.
5. **Validate the suite's agent can run `IMPLEMENT`.** A suite bound to a `REVIEW`, `SPEC`, or
   `FOREMAN` agent would pass launch and fail every trial. Reject at launch with `400` unless
   `AGENT_TYPES_FOR_STAGE.IMPLEMENT` includes the agent's type.
6. **`model` and `runner` are *not* added to `EnqueueRunInput`.** An earlier draft of this plan did
   that, and it was wrong twice over: the worker selects the harness only from `run.harness`
   (`worker.ts:302`), `HarnessContext` has no model or runner field (`src/core/harness/types.ts`),
   and `runs.model` / `runs.workerHost` are only mapped into DTOs — so a configuration varying by
   model or runner would execute *identically* to its siblings and the comparison would be a lie.
   `runner` is also a first-class entity (`agents.runnerId`, `runners`), not `workerHost`.
   Instead: a configuration's `harness` is the only dimension that changes execution today, so
   **launch accepts configurations that differ by harness and rejects one that differs only by
   model or runner** with `400` and the message "model and runner are recorded, not executed;
   configurations must differ by harness". When live harnesses land in Phase 6, `HarnessContext`
   gains the fields and this restriction is lifted. Record all three on the trial so the UI shows
   what was compared and what was actually varied.
7. **The configuration's harness must be available.** If it is not (a live harness), create no run:
   write the trial `FAILED` with `error='harness unavailable: <name>'` (the `error` column from
   Task 1) and leave `run_id` null.
8. **Trial progress is event-driven, not polled.** `launchBenchmark` enqueues the first trial and
   returns immediately; it does not block the request. Completion is detected by a hook in
   `finishRun` (the same post-commit hook Task 5 uses) that looks for `metadata.trialId` on the
   finished run, scores the trial, records the result, and enqueues the next `PENDING` trial.
   Sequential-by-default falls out of enqueueing one at a time; `benchmark_runs.concurrency`
   (Task 1 column) caps how many may be in flight when it is raised above 1.

- [ ] **Step 1: Write the failing tests**

`tests/unit/benchmark-results.test.ts` asserts:
- The recommendation picks the highest mean score, and among comparable coverage the cheaper one.
- Most efficient is highest score per cent, with a zero-cost configuration handled without dividing by zero.
- Lowest cost is the cheapest configuration that produced at least one passing trial.
- Ties break deterministically and the tie-break is documented in the test name.
- A benchmark with no completed trials returns `null` for all three rather than throwing.

`tests/api/benchmarks.test.ts` asserts:
- Launch rejects fewer than two configurations with `400`.
- Launch creates `tasks × configurations × repetitions` trials, all `PENDING`.
- Trials execute as real runs — assert `runs` rows exist with `metadata.benchmarkRunId` set.
- A configuration naming a live harness records `unavailable` and fails the trial with that reason,
  rather than producing a scored trial for a run that never executed.
- **Cancel marks pending trials `CANCELLED` and the run `CANCELLED`, while finished trials keep their score.**
- RBAC: a viewer cannot launch or cancel.

- [ ] **Step 2: Run them and confirm they fail** → FAIL.

- [ ] **Step 3: Implement suites, launch, trial orchestration, and results**

Trials run sequentially by default; `benchmark_runs.concurrency` defaults to 1, which is the safe
default for SQLite and what the tests assert. Each trial calls `enqueueRun` with the task prompt and
the configuration's **`harness`** only — `model` and `runner` are recorded on the trial row and in
`metadata` for display, never passed to `enqueueRun`, because it does not accept them and the worker
does not read them (point 6). Scoring happens in the `onRunFinished` listener, not here.

- [ ] **Step 4: Run the tests** → PASS. Full suite + `tsc` → clean.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(measurement): benchmark suites, trials as real runs, results summary"
```

---

## Task 7: Self-improvement proposals (§18.4)

**Files:**
- Create: `src/core/self-improvement.ts`, `src/server/routes/self-improvement.ts`
- Modify: `src/server/app.ts`
- Test: `tests/unit/self-improvement.test.ts`, `tests/api/self-improvement.test.ts`

**Interfaces:**
- Consumes: `scorer_results`, `scorers`, `agents`, `enqueueRun`, and `openLocalPr`
  (`src/core/pull-requests.ts`).

**Why a work item is required.** `openLocalPr` takes a non-null `workItemId` and an optional
`runId`. A self-improvement proposal is factory-level and the demo analyzer creates no run, so
`createProposal` must **create a real work item** — stage `TRIAGE`, title naming the scorer and
pattern — and pass it to `openLocalPr`. Use `source_type='API'` for the same reason as Task 6:
the column is a five-value CHECK constraint, and the proposal is already identifiable by its
`self_improvement_proposals` row. That work item is what makes the
proposal visible, reviewable, and auditable like any other change.

**`openLocalPr` only records a PR row — it does not create a branch or a commit.** It also requires
a `repositoryId`. So proposal creation must do the full sequence explicitly, using the existing
helpers in `src/core/git.ts`:

1. Pick the target repository: the factory's **first repository in `repository_id` order** (the same
   one the demo seed marks primary). If the factory has no repository, fail with
   `400 repository_required` rather than creating a proposal that cannot become a PR.
2. `createSeededBranch(repoDir, branch, baseBranch, message)` — the signature is
   `(repoDir, branch, base, message)` (`src/core/git.ts:44-49`); a three-argument call would fail
   `tsc` — for `self-improvement/<scorer>-<short-hash>` off the factory's default branch, then
   `createWorktree` for the edit.
3. Write the proposed change — for the demo analyzer, an edit to the affected agent's prompt or the
   scorer's instructions file — and `commitAll(workspace, message)`.
4. `diffAgainstBase` for the PR body's stats, then `openLocalPr` with the real
   `workItemId`, `repositoryId`, `branch`, `baseBranch`, and diff.
5. Remove the worktree and record `pull_request_id` on the proposal row.

Never invent a second PR path, and never write to the default branch.
- Produces: `groupFailures(db, factoryId)`, `createProposal(db, group)`, and the proposal routes.

- [ ] **Step 1: Write the failing tests**

`tests/unit/self-improvement.test.ts` asserts:
- Failures group by `(scorer, agent, pattern)` and a group below the factory's `failedRunThreshold` produces no proposal.
- `factories.settings.selfImprovement` (`failedRunThreshold`, `reviewerType`, `reviewerEmails`) is
  read from the existing free-form `factories.settings` JSON column — no migration is needed, and
  a factory with no such key falls back to a documented default threshold.
- A group at or above the threshold produces exactly one proposal, and re-running the grouping does not create a second for the same group.
- A scorer with `self_improvement` disabled is never grouped.
- The proposal names a specific change — assert the summary is non-empty and references the scorer and the pattern, not a generic string.

`tests/api/self-improvement.test.ts` asserts listing by status, `404` for unknown factory, and that a viewer cannot create a proposal.

- [ ] **Step 2: Run them and confirm they fail** → FAIL.

- [ ] **Step 3: Implement grouping and proposal creation**

Read the threshold from `factories.settings.selfImprovement.failedRunThreshold`, defaulting to a
documented constant when the key is absent (spec §7.1 names the key; `factories.settings` is a
free-form JSON column, so nothing in the schema enforces it — validate on read).

The demo analyzer derives the pattern from the failing verdicts' reasoning and proposes a concrete prompt or criteria change. Proposal creation goes through the existing branch/commit/PR path, records `pull_request_id`, and **never** writes to `main` or applies anything automatically.

- [ ] **Step 4: Run the tests** → PASS. Full suite + `tsc` → clean.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(measurement): failure grouping and self-improvement proposals as PRs"
```

---

## Task 8: Seed history (§19.5)

**Files:**
- Modify: `src/core/seed.ts`
- Test: `tests/unit/seed.test.ts` (extend)

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Write the failing test**

Extend `tests/unit/seed.test.ts` to assert:
- 90 days of runs exist with a mix of statuses, and at least one run per day in the last 30.
- PRs include autonomous and human-pushed examples, and at least one of each size band.
- ~20 runs have scorer results with non-empty reasoning.
- One benchmark suite exists with two completed runs and three configurations. **Seeded trials are
  written directly** (rows in `benchmark_trials` with `run_id` pointing at seeded run rows), never
  by calling `launchBenchmark` — the seed must not enqueue real work or start the worker.
- One `OPEN` self-improvement proposal exists with a `pull_request_id`.
- A `by-task` router exists.
- **One local verification run exists with `SCREENSHOT` artifacts attached to its PR** (spec §19.5).
  Artifacts link to `run_id` / `work_item_id`, **not** to a PR
  (`src/db/migrations/0003_orchestrator.sql:51-64`), so the assertion is: the `VERIFY`-stage run
  exists, **the PR's run** (the run recorded on the PR's `run_id`) has at least one `SCREENSHOT`
  artifact, and that artifact's `run_id` matches the PR's run. This is the evidence trail §10.6
  describes.
- The seed is idempotent: running it twice does not duplicate.
- Dashboard metrics on the seeded factory are non-zero and internally consistent (autonomy
  between 0 and 1). The 90-day seed **must populate `first_review_at` on most merged PRs** — the
  existing `seed-runs.ts:547` writes `null` for every PR, which would make the review-stage median
  `null` — and the assertion is that the headline kickoff→merge median is non-null, not that every
  stage median is.

- [ ] **Step 2: Run it and confirm it fails** → FAIL.

- [ ] **Step 3: Extend the seed**

Generate dates relative to a fixed "today" derived from the seed's own anchor so the seed is reproducible. Do not use `Date.now()` in a way that makes the test flaky across midnight.

- [ ] **Step 4: Run the test** → PASS. Full suite + `tsc` → clean.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(measurement): 90 days of seeded history, scorers, benchmarks, proposal"
```

---

## Task 9: Dashboard and measurement UI

**Files:**
- Create: the components and routes listed in File Structure
- Modify: `src/web/App.tsx`, `src/web/routes/Factory.tsx`, `src/web/routes/Run.tsx`, `src/web/lib/api.ts`, `src/web/lib/queries.ts`
- Test: `tests/e2e/measurement.spec.ts`

**Interfaces:**
- Consumes: the metrics, scorers, benchmarks, and self-improvement endpoints.

- [ ] **Step 1: Write the failing E2E test**

`tests/e2e/measurement.spec.ts` asserts:
- The dashboard shows headline tiles with real numbers from the seed.
- **Autonomy renders as "no data" rather than "0%" when the denominator is zero** — seed a factory with no merged PRs and check.
- The run breakdown chart renders and its legend names status/agent/source/model.
- The scorers page lists scorers and opening one shows its results.
- Launching a benchmark is reachable and the results page shows a recommendation.
- The self-improvement page lists the seeded open proposal.
- A viewer sees the dashboard but no create/launch controls.

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx playwright install chromium` first if the cache is cold, then `npm run test:e2e`.
Expected: FAIL — routes do not exist.

- [ ] **Step 3: Build the UI**

Charts are inline SVG over design tokens. Every number comes from an endpoint. Null-aware rendering throughout: `null` shows an em-dash or "no data", never `0`. Register the **five new routes** in `App.tsx` — `/factories/:uid/scorers`,
`/factories/:uid/scorers/:scorerName`, `/factories/:uid/benchmarks`,
`/factories/:uid/benchmarks/:benchmarkUid`, `/factories/:uid/self-improvement` — plus the dashboard
change on the existing `/factories/:uid` (already registered; no new route for it). Follow the
existing param convention (`:automationUid`, `:webhookUid`), so no route repeats `:uid`.

- [ ] **Step 4: Run the full gate**

```bash
npx vitest run --reporter=dot
npx tsc --noEmit
npx eslint .
npm run build
npm run test:e2e
```
Expected: all pass, and the Phase 4 E2E suite (33 tests) still passes.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(measurement): dashboard, scorers, benchmarks, and self-improvement UI"
```

---

## Task 10: Phase 5 acceptance record

**Files:**
- Create: `docs/PHASE_5_ACCEPTANCE.md`
- Test: none (documentation), but every number in it must be measured, not remembered.

- [ ] **Step 1: Run every check and record the observed result**

Run each command from the repository root and paste the real output, including counts:
`npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `npm run test:e2e`, and the production smoke (`PORT=3000 APP_URL=http://localhost:3000 npm start` then `curl -fsS http://localhost:3000/api/health`).

- [ ] **Step 2: Write the record**

Follow `docs/PHASE_4_ACCEPTANCE.md`'s structure: header with how it landed, Scope delivered, Deviations from the plan, Automated checks (a table of command → observed result), Manual checks, Known limits. Every per-file test count must come from `npx vitest run <file> --reporter=dot`, not from this plan.

- [ ] **Step 3: Verify each claim against the code**

For every "known limit" and every "deliberately absent" statement, open the file that decides it and confirm. Phase 4's record drifted in four places because this step was skipped; do not repeat it.

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "docs(phase-5): acceptance record"
```

---

## Acceptance Criteria

Phase 5 is done when all of these hold:

- [ ] `scorers`, `scorer_results`, `benchmarks`, `benchmark_tasks`, `benchmark_runs`, `benchmark_trials`, `self_improvement_proposals`, and `metrics_daily` exist in migration `0006` with the spec §7.1 columns.
- [ ] Every §18.1 metric is computed from `runs`, `pull_requests`, and `scorer_results` and is correct on empty, even-sized, and no-merged-PR inputs, including all **five** breakdowns (agent type, status, source, model, harness).
- [ ] Benchmark trial runs and their PRs are excluded from every headline metric and from self-improvement grouping, and a test proves a trial changes neither.
- [ ] Cost applies each run's own model rates to its own tokens, adds one fee per run row, rounds once, and attributes subtree cost by root runs only with no double counting.
- [ ] A benchmark trial work item never triggers a follow-on run (`nextDispatchFor` returns `null` for it), and launch rejects a configuration that differs only by model or runner.
- [ ] The `onRunFinished` hook is post-commit and error-isolated: a throwing listener leaves the run `SUCCEEDED`.
- [ ] A stale `metrics_daily` row cannot change a headline number.
- [ ] Scorers sample automatically at the configured rate, dispatch on demand, and are idempotent per `(scorer, run)`.
- [ ] The demo judge is deterministic and artifact-driven.
- [ ] A benchmark launch creates real runs, runs its trials, and summarises recommendation / most efficient / lowest cost.
- [ ] Cancelling a benchmark run stops pending trials and preserves finished ones.
- [ ] A self-improvement proposal is a real PR, created only above the threshold, never applied automatically.
- [ ] The seed produces 90 days of history, scorer results, a benchmark suite with two completed runs, one open proposal, a `by-task` router, and one local verification run with screenshots on its PR.
- [ ] The dashboard, scorers, benchmarks, and self-improvement pages work, and a viewer is read-only.
- [ ] `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, and `npm run test:e2e` all pass, with the Phase 1–4 suites still green.
- [ ] The audit question for derived writes is resolved in `AGENTS.md` before Tasks 4 and 5 land, or those writes are audited.
- [ ] `docs/PHASE_5_ACCEPTANCE.md` records measured results.

## Deliberately Absent

These are out of scope by spec, not by omission. Do not add them without a spec change:

- Live judge models and live harnesses (Phase 6).
- `/api/v1/*`, OpenAPI, machine API keys, MCP tools, SDKs (Phase 6).
- Real remote pushes for proposal PRs (Phase 6).
- Definition-backed benchmark suites (`benchmarks/<name>/suite.yaml` as source of truth) — the WARP-mode definitions work, not Phase 5.
- Responsive/accessibility polish, screenshots, feature matrix, REA report (Phase 7).
- Cross-factory or team-level metric aggregation. Every metric is scoped to one factory.
