# Cloud Development Handoff — Factory Floor

> **Historical record.** This is a historical cloud handoff captured at HEAD `9ad43f0` (Phases 1–6).
> It is kept for its per-phase verification history and is not maintained. For current status, see
> [`docs/agents/status.md`](docs/agents/status.md).

> Auto-generated handoff for cloud agents continuing work on this repository.
> Repository: https://github.com/tcyber925-del/factory-floor (public, MIT)
> Default branch: `main` · HEAD: `9ad43f0` (historical handoff reference, not current)

## 1. Project summary
- **Name:** `factory-floor` v0.1.0. The GitHub repository is **public** under MIT.
  `package.json` keeps `"private": true` on purpose — that flag stops an accidental
  `npm publish` and is unrelated to GitHub visibility. Do not "fix" it when going public.
- **Purpose:** Local-first reconstruction of "Warp Factories" (not affiliated with Warp; no copied assets). Fastify 5 + SQLite + React 19/Vite SPA.
- **Runtime:** Node.js ≥ 24 (declared in `package.json` `engines`).
- **Status (at this handoff):** Phases 1–6 were merged to `main` and CI-green. See §12b and §12c.
  Later phases and live mode are recorded in `docs/agents/status.md`; branch all new work from
  `main`.

## 2. Repository layout
```
.
├── src/                 # server, core, shared, web
│   ├── db/migrations/    # 0001_foundation … 0011_v1_inbox_user_created_idx
│   └── web/             # React SPA (routes, components, lib)
├── tests/               # unit, api, e2e
├── docs/                # acceptance, specs, plans
├── schemas/             # vendored v1alpha1 factory-file JSON Schemas
├── fixtures/            # definition fixtures (payments, docs, web)
├── .env.example         # placeholder env template
├── package.json / package-lock.json
├── README.md
└── HANDOFF.md           # this file
```

## 3. Branches
- `main` — default; contains Phases 1–6. HEAD `9ad43f0`. Green CI.
- `feat/phase-1-foundation` — Phase 1 baseline at `4afa2a9`. Clean reproducible Phase 1 reference.
- `feat/phase-2-domain`, `feat/phase-3-orchestrator-core`, `feat/phase-3-orchestrator` — merged
  (PR #1, #3, #4 respectively). Kept on origin as history; do not branch from them.
- `feat/phase-4-intake`, `feat/phase-4-intake-core`, `feat/phase-4-intake-surface` — Phase 4.
  **All merged to `main`** (PR #10 core squash `7881ae6`; PR #11 stacked into its base; PR #13
  landed the surface half as merge `ea40f67`). Do not branch from any of them — `main` already has
  all of Phase 4. Note the shapes differ: `feat/phase-4-intake-core` *is* an ancestor of `main`,
  while `feat/phase-4-intake` and `feat/phase-4-intake-surface` are **not** (their commits were
  squash- and merge-committed), so a branch cut from either would diverge from `main`.
- Phase 5 work is merged to `main` (see §12b). Phase 6 (developer surface) is merged too (§12c);
  branch new work from `main`. Do not branch from the merged `issue/*` branches.

## 4. Migration status (GitHub)
- Remote `origin` → `https://github.com/tcyber925-del/factory-floor.git` (HTTPS, auth via `gh`).
  GitHub redirects the old `warp-software-factory` URLs, so existing clones keep working.
- Visibility: public. License: MIT (`LICENSE`).
- **CI is configured** (`.github/workflows/ci.yml`): deterministic checks (typecheck, lint, the
  unit/API suite via `npm test`, build) plus a Playwright E2E job, on every `push` to `main` and
  every PR. The workflow does not pin a test count, so it does not go stale; the current local
  figure is in §6.
- **An advisory AI review is configured** (`.github/workflows/opencode-review.yaml`): runs on PRs,
  posts findings as a comment. It is advisory only — CI is the gate. It can time out (90 min) or
  fail on infrastructure; neither blocks a merge.
- **Re-run a review on demand by commenting `/opencode`** on the PR. This also works for a merged
  PR while its branch still exists, which is the only way to review a push whose original run was
  cancelled. A `guard` job checks that the commenter has write access and that the PR is not from
  a fork before allocating a runner.
  - Residual risk to verify in Settings → Actions → General: the review token holds
    `pull-requests: write`, so "agents never approve" depends on **"Allow GitHub Actions to create
    and approve pull requests"** staying **off**.
- No secrets, `.env`, `data/`, `node_modules/`, or `dist/` are tracked (all gitignored).

## 5. Setup in a cloud workspace
```bash
git clone https://github.com/tcyber925-del/factory-floor.git
cd factory-floor
cp .env.example .env          # demo mode needs no credentials
npm install                   # requires Node >= 24 + native build toolchain
npm run dev                   # Vite (5173) + API (3001)
```
- Open http://localhost:5173/login — demo password `factory`.
- Production: `npm run build && PORT=3000 APP_URL=http://localhost:3000 npm start`.
- E2E: `npm run setup:browsers && npm run test:e2e`.

## 6. Validation commands
| Command | Purpose |
|---|---|
| `npm run typecheck` | TypeScript (`tsc --noEmit`) |
| `npm run lint` | ESLint |
| `npm test` | Unit + API tests (Vitest) |
| `npm run build` | Build SPA + typecheck |
| `npm run test:e2e` | Playwright E2E |

Last verified for Phase 6 (2026-12-01, record branch based on `main` at `9ad43f0`): typecheck
exit 0, lint exit 0, tests **984/984 across 79 files**, build exit 0, E2E **40/40**
(system-Chromium override), Python SDK `pytest` **4 passed**, CLI `--help` exit 0, and production
smoke ✅ (`/api/health` returns `db: ok`, `worker: idle`, `scheduler: idle`; `/api/openapi.json`
starts `{"openapi":"3.1.0"`; `/api/docs` 200).

Last verified for Phase 5 (2026-11-30, `main` @ `aed8565`): typecheck exit 0, lint exit 0,
tests **838/838 across 66 files**, build exit 0, E2E **40/40** (system-Chromium override), and
production smoke ✅ (`/api/health` returns `db: ok`, `worker: idle`, `scheduler: idle`).

Last verified locally (2026-11-14, branch `feat/phase-2-domain` @ `74b9a4b`): typecheck ✅, lint ✅,
tests 117/117 ✅, build ✅, E2E 22/22 ✅, production smoke ✅.

Last verified for Phase 3 (branch `feat/phase-3-orchestrator` @ `5d9ed5f` plus the Task 11 doc
commit): typecheck ✅, lint ✅, tests 223/223 across 33 files ✅, build ✅, E2E 27/27 ✅,
production smoke ✅ (`/api/health` returns `worker: idle`, demo harness available, live
harnesses unavailable), and a manual end-to-end run reached `COMPLETE` with a merged PR.

Last verified for Phase 4 (branch `feat/phase-4-intake` @ `226a931`): typecheck ✅, lint ✅
0 problems, tests **503/503 across 50 files** ✅, build ✅, E2E **33/33** ✅, production smoke ✅
(`/api/health` returns `db: ok`, `worker: idle`, `scheduler: idle`). E2E needed the system-Chromium
workaround below, because this host has no Playwright browser bundle.

Phase 4-era snapshot (2026-11-14, `main` @ `9321247`): typecheck ✅, lint ✅ (0 problems), tests
**627/627 across 53 files** ✅, build ✅. GitHub Actions `CI` for `9321247` reported **success**.
E2E was not re-run on this host during that check (no Playwright browser bundle); the 33/33 figure
above is the Phase 4 branch record, not a re-measurement of `main`.

E2E on a host without Playwright's bundled Chromium but with a system Chromium: pass
`launchOptions.executablePath` (`/usr/bin/chromium`) rather than skipping the suite. The config
file must live **inside the repo** — a config in `/tmp` resolves `webServer.command` against
`/tmp`, so `npm run dev:api` fails with exit 254 and Playwright reports only "was not able to
start".

## 7. Environment & secrets
- `.env.example` lists all variables (APP_URL, PORT, HOST, DATABASE_URL, SESSION_SECRET, FACTORY_SECRET_KEY, DEMO_MODE, TRUST_PROXY, ALLOW_AGENT_COMMANDS, HARNESS_DEMO_SPEED, KEEP_WORKSPACES, OPENAI_*, ANTHROPIC_*, GITHUB_*, SLACK_*, LINEAR_*, JIRA_*, GITLAB_*, AZURE_DEVOPS_*, TEAMS_*).
- Demo mode generates `data/demo-session-secret` and `data/demo-factory-secret` on first start; no external credentials required.
- Non-demo mode requires `SESSION_SECRET` and `FACTORY_SECRET_KEY`.
- **Never commit real secrets.** Configure them in the cloud secret manager / local `.env` only.

## 8. Data & persistence
- SQLite at `data/factory.db` (gitignored). Reset demo: `rm -rf data && npm run dev`.
- `data/` and generated secrets must not be copied between machines; they regenerate.

## 9. Known cloud constraints
- `better-sqlite3` needs a native build toolchain (Python, make, g++) on the host; prebuilds cover common platforms.
- Playwright needs `npm run setup:browsers` (Chromium download).
- SQLite is file-based; production/cloud needs a persistent volume or a managed DB migration.
- No GPU/model-weight requirements for Phase 1; Phase 2+ may add external services.
- Node 24 required; older Node versions will fail.

## 10. Phase 1 acceptance
- Recorded in `docs/PHASE_1_ACCEPTANCE.md` (verified commit `5e782d2`).
- Automated checks all PASS. Manual checklist items (role views, logout, API key revocation, 429 retry-after, CSRF origin, `npm start`) remain to be confirmed by a human.

## 11. Phase 2 acceptance (complete, merged)
- Recorded in `docs/PHASE_2_ACCEPTANCE.md`.
- Merged as PR #1 (squash, `58fc7fc`). Automated checks all PASS.
- Manual checklist items (9, listed in the acceptance doc) remain to be confirmed by a human.

## 11a. Phase 3 acceptance (complete, merged)
- Recorded in `docs/PHASE_3_ACCEPTANCE.md`.
- Merged as **PR #3** (core, squash `b02c520`) then **PR #4** (surface, squash `c7f864a`).
- Automated checks all PASS: typecheck, lint, 268 unit/API tests, build, 27 E2E, production smoke.
- The eight findings from the `7157b82` advisory review are closed.
- Manual checklist (8 items, listed in the acceptance doc): items 1–2 were observed end to end;
  **items 3–8 remain for a human to confirm in the UI.**
- Note for future merges: PR #3 and #4 were stacked. Squash-merging the base rewrites history, so
  the stacked PR cannot simply be retargeted — its own commits must be replayed onto the new
  `main`. That was done here as a single commit with the identical final tree, verified by
  comparing `git rev-parse HEAD^{tree}`.
- Note on `main`'s CI: the squash of PR #3 alone left `main` red once, because core's
  `demo-harness.test.ts` gave the C2 verify test a 30s budget while the code's worst case is
  15s app boot + 15s navigation + 15s selector = 45s. PR #4 raises it to 60s and fixes it.
  Treat a red `main` after a stacked merge as a signal to check the *base* PR, not just the tip.

## 12. Phase 4 acceptance (complete, merged)
- Recorded in `docs/PHASE_4_ACCEPTANCE.md`. Plan: `docs/superpowers/plans/2026-11-24-intake.md`
  (all 54 checkboxes ticked and verified against code or a command).
- **State: merged to `main`.** PR #10 (`feat/phase-4-intake-core`, squash `7881ae6`) carried the
  core half; PR #11 had been merged into its stacked base rather than `main`; PR #13 landed the
  surface half as merge `ea40f67`. The Phase 4 work was originally implemented and verified on
  `feat/phase-4-intake` @ `226a931`, and that branch is still on origin as history — but `main` is
  now the source of truth and contains all of it.
- Phase 4 added `0004_intake.sql` and `0005_webhook_source.sql`; the tree now runs
  `0001`–`0011` (see §12b and §12c).
- Delivered: the `automations`, `automation_schedules`, `webhook_endpoints`,
  `webhook_deliveries`, and `outbox_messages` tables; the pure §11.3 matcher; the §11.4
  `cron-parser` scheduler with an atomic per-tick claim; §11.5 custom webhook ingress with a
  token-bucket rate limit and a delivery log; provider routes with follow-up continuation; the
  outbox; automations and webhooks as definition-tree documents; the automation and webhook
  admin UI; and a seeded delivery history. One new dependency: `cron-parser`.
- Highest-risk piece was the §11.3 matcher, as predicted: four ANDed filter operators (`in`,
  `not_in`, `exists`, `contains`), where "missing key fails `in` but passes `not_in`" and "a value
  in both `in` and `not_in` is rejected" are the counter-intuitive cases. 26 tests cover it; the
  module touches no database, clock, network, or randomness.
- Invariants established here, now in `AGENTS.md`: automations, schedules, and webhooks with
  `source = DEFINITION` are read-only through the API (update and delete return `409`, as does any
  schedule mutation on such an automation); and webhook credentials are verified over the raw
  bytes before the body is parsed, so a rejected body becomes a delivery outcome rather than a
  `400` first.
- Five deliberate deviations from the plan as written are listed in the acceptance doc under
  "Deviations from the plan". The two worth knowing before touching this code: the auth order
  (verify, then parse) is load-bearing and was a bug fix, not a style choice; and
  `SLACK_SIGNATURE` / `NONE` are declared in `WebhookAuthMode` but are not settable, because
  Slack deliveries arrive on the provider route which verifies its own scheme.
- Constraints carried forward: do not break Phase 1–3 tests; one active stage-advancing run per
  work item; `transitionWorkItem` is still the only writer of `stage`/`status`/`checkpoint`;
  approvals and merges are human gates enforced server-side.
- Phase 4 known limits: intake starts runs that only the **demo harness** can execute, because
  live harnesses stay unavailable until live mode (post-spec). Real outbound provider calls (a real
  Slack reply, a real GitHub PR through a provider API) are also live mode (post-spec); Phase 4
  writes the outbox row and records the attempt. `openai` and `anthropic` report `unavailable`
  without credentials, and `claude-code` and `codex` report `unknown` until their CLIs are probed.

## 12b. Phase 5 acceptance (complete, merged)
- Recorded in `docs/PHASE_5_ACCEPTANCE.md`. Plan: `docs/superpowers/plans/2026-11-14-measurement.md`.
- **State: merged to `main`.** Ten measurement PRs: #31, #32, #33, #34, #36, #39, #40, #41,
  #42, #43. The acceptance record itself merged as PR #44 (`aed8565`).
- When Phase 5 merged, `main`'s `src/db/migrations/` ran `0001`–`0007`; `0006_measurement.sql` adds
  the eight measurement tables and `0007_self_improvement_open_proposal.sql` narrows the proposal
  group index to open proposals. Phase 6 adds only indexes (`0008`–`0011`, §12c).
- Delivered: §18.1 headline metrics and the `metrics_daily` cache; §18.2 scorers with a
  deterministic demo judge, deterministic sampling, and on-demand dispatch; §18.3 benchmark suites,
  trials, and results; self-improvement proposals written as local suggestion documents and PR
  rows; the Measurement dashboard and the scorer, benchmark, and self-improvement screens; and
  seeded history for days 90 to 1 plus a day-0 run.
- Invariants established here: benchmark trials are excluded from headline metrics, scorer cards,
  and self-improvement groups through one `isBenchmarkRun` predicate; the `metrics_daily` rebuild
  and automatic scorer sampling record one audit row each (the derived-projection carve-out);
  sampling is deterministic and skips benchmark trials, while on-demand dispatch on a trial is
  allowed only for a scorer selected for that benchmark; and a viewer can read every measurement
  screen but cannot mutate.
- Deviations worth knowing before touching this code are listed in the acceptance record. The
  three that bite: `src/core/cost.ts` is implemented and tested but not imported by the metrics
  path, which uses stored `runs.cost_cents`; a scorer's `model` is stored and displayed but never
  used to dispatch; and the seeded benchmark configurations are display-only (all harness `demo`
  with the label omitted, which renders as `demo`) and their trials have no scorer results.
- Measured gates on `main` @ `aed8565`: typecheck exit 0, lint exit 0, 838 tests in 66 files,
  build exit 0, 40 E2E tests (system-Chromium override; see `docs/PHASE_5_ACCEPTANCE.md`).
- Phase 5 known limits: scoring and benchmark execution are demo-only until live mode
  (post-spec); the `metrics_daily` cache has one writer (the run-finished listener), so a fresh
  seed computes its first dashboard request; and there are no cross-factory rollups or baseline
  comparisons across benchmark runs.

## 12c. Phase 6 acceptance (complete, merged)
- Recorded in `docs/PHASE_6_ACCEPTANCE.md`. Plan:
  `docs/superpowers/plans/2026-11-30-developer-surface.md`.
- **State: merged to `main`.** Sixteen PRs: #46 (plan), #49 (plan amendment), #48 (v1 envelope and
  factories), #55 (v1 tasks), #56 (v1 agent runs), #58 (v1 schedules), #57 (v1 measurement and
  inbox), #59 (inbox paging and cost-row follow-up), #63 (MCP transport), #64 (review debt #62),
  #65 (review debt A), #69 (OpenAPI and Scalar), #68 (the other twelve MCP tools), #72 (TypeScript
  SDK), #73 (CLI), #75 (Python SDK). The acceptance record itself is the Phase 6 record PR.
- No new tables. Migrations `0008`–`0011` add paging indexes for pull requests, work items, runs,
  and attention items; `src/db/migrations/` runs `0001`–`0011`.
- Delivered: 37 paths / 44 operations on `/api/v1` with the `{ data, next_cursor }` envelope and
  the shared auth/error path; `GET /api/openapi.json` and the offline Scalar page at `/api/docs`;
  all 20 §14.2 MCP tools over stateless Streamable HTTP and stdio; the `factory` CLI's seven
  verbs; and the TypeScript and Python SDKs with typed errors.
- Invariants established here: a v1 run-creation route calls `dispatchNextRun`, never
  `enqueueRun`, so the spec-approval gate cannot be bypassed; a malformed cursor is
  `400 invalid_request` and an invisible factory is `404 resource_not_found`; MCP tools authorize
  through the same `requireFactoryAccess` helpers as the app; and `get_task(start_working)` only
  returns commands, never writing to the caller's repository.
- Deviations worth knowing: the OpenAPI document is hand-written in `src/server/openapi.ts`
  instead of generated with `@fastify/swagger` (guarded by a set-equality drift test against
  `app.printRoutes()`); MCP tools are in-process database adapters rather than HTTP clients; and
  the CLI's `import`/`export` use `/api/app/factories/{uid}/definition*` because no v1 definition
  route exists, so only three of the seven verbs are v1 clients.
- Three divergences from the design text are documented in the OpenAPI operations and asserted by
  tests: `DELETE` on a task is an idempotent no-op for a terminal task and a `409` for an active
  one (cancel at `/tasks/{taskUid}/cancel`); the run list omits `prompt` (it is on the run detail
  route); and the timeline and environment list use the `{ data, next_cursor }` envelope, with
  environments ordered by `id` because the table has no `created_at`.
- Measured gates on the record branch, based on `main` at `9ad43f0`: typecheck exit 0, lint exit 0, **984 tests in
  79 files**, build exit 0, **40 E2E tests** (system-Chromium override), Python SDK 4 passed, CLI
  `--help` exit 0, production smoke OK.
- Phase 6 known limits: there is no v1 benchmarks route; the MCP HTTP endpoint is stateless; and
  the Python suite is not wired into CI. Five further limits that the first record listed — no
  `runs.get` in either SDK, no Python `scorers`, `factory help` exiting 1, `validate` ignoring the
  apply route's limits, and `export` leaving stale files — were fixed by #80 and #84 and are
  recorded under "Resolved after this record" in `docs/PHASE_6_ACCEPTANCE.md`.

## 13. Recovery
- Remove remote: `git remote remove origin` (local only).
- Revert a bad published commit: `git revert <sha> && git push` (no force-push).
- Recover local work: `git reflog` / `git fsck --unreachable`.
- Dependency failure: ensure Node 24 + build toolchain, `rm -rf node_modules && npm install` (or `npm ci`).
- Branch divergence: `git fetch origin`, inspect `git log --graph --all`, resolve locally. Never `git push --force`.