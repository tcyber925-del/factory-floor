# Status, phases, and where the detail lives

Phases 1–7 are merged to `main` and CI-green.

## Phase history

| Phase | State | Record |
|---|---|---|
| 1 Foundation | merged | `docs/PHASE_1_ACCEPTANCE.md`, plan `2026-11-11-foundation.md` |
| 2 Domain + UI | merged (PR #1) | `docs/PHASE_2_ACCEPTANCE.md`, plan `2026-11-14-domain-ui.md` |
| 3 Orchestrator | merged (PR #3, #4) | `docs/PHASE_3_ACCEPTANCE.md`, plan `2026-11-15-orchestrator.md` |
| 4 Intake | merged (PR #10 `7881ae6`, PR #11, PR #13 `ea40f67`) | `docs/PHASE_4_ACCEPTANCE.md`, plan `2026-11-24-intake.md` |
| 5 Measurement | merged (PRs #31, #32, #33, #34, #36, #39, #40, #41, #42, #43; record in PR #44) | `docs/PHASE_5_ACCEPTANCE.md`, plan `2026-11-14-measurement.md` |
| 6 Developer surface | merged (PRs #46, #48, #49, #55–#59, #63–#65, #68, #69, #72, #73, #75; record in the Phase 6 record PR) | `docs/PHASE_6_ACCEPTANCE.md`, plan `2026-11-30-developer-surface.md` |
| 7 Polish + proof | merged (PRs #92, #93, #97, #98, #99, #102, #103, #106, #107; follow-ups #110, #111) | `docs/PHASE_7_ACCEPTANCE.md`, plan `2026-12-02-phase-7-wave-1-proof-artifacts.md` |

Phase 4's migrations are `0004_intake.sql` and `0005_webhook_source.sql`; Phase 5 adds
`0006_measurement.sql` and `0007_self_improvement_open_proposal.sql`; Phase 6 adds
`0008`–`0011`, which create indexes and no tables. `src/db/migrations/` runs `0001`–`0011`.
Phase 7 adds no migration.

## Phase 5 is built

Migration `0006` adds `metrics_daily`, `scorers`, `scorer_results`, `benchmarks`,
`benchmark_tasks`, `benchmark_runs`, `benchmark_trials`, and `self_improvement_proposals`;
`0007` narrows the proposal group index to open proposals. The factory overview has a
Measurement group, scorers and benchmarks have list and detail pages, self-improvement has its
own page, and the run page shows scorer results. Measurement is demo-only: the deterministic demo
judge scores, and the demo harness executes benchmark trials.

Gates measured on `main` at `aed8565` (the merge of PR #44): typecheck exit 0, lint exit 0,
838 tests in 66 files, build exit 0, 40 E2E tests (system-Chromium override). The full record,
including deviations and known limits, is `docs/PHASE_5_ACCEPTANCE.md`.

## Phase 6 is built

Phase 6 is the developer surface, and it is merged to `main`. It adds no tables: migrations
`0008`–`0011` create paging indexes for pull requests, work items, runs, and attention items.

What shipped:

- **`/api/v1`** — 37 paths and 44 operations over factories, tasks, agent runs, schedules,
  measurement, the inbox, the MCP endpoint, and the existing factory-file schemas. Lists use the
  `{ data, next_cursor }` envelope with `limit` 1–100 (default 50); a malformed cursor is a
  `400 invalid_request`. `/api/v1` and `/api/app` share one auth path and one error envelope.
- **OpenAPI and Scalar** — `GET /api/openapi.json` and `GET /api/docs`, both offline. The document
  is hand-written in `src/server/openapi.ts`; a set-equality test against `app.printRoutes()`
  fails if the document and the registered routes drift apart.
- **MCP** — all 20 §14.2 tools, over stateless Streamable HTTP at `POST /api/v1/mcp/factory` and
  over stdio (`npm run mcp` / `factory mcp`). Tools authorize through the same
  `requireFactoryAccess` helpers as the app.
- **CLI** — `factory run`, `runs`, `tasks list`, `validate`, `import`, `export`, `mcp`, with exit
  codes 0/1/2/3. `run`, `runs`, and `tasks` are v1 clients; `import`/`export` use the `/api/app`
  definition routes because no v1 definition route exists; `validate` is local; `mcp` is stdio.
- **SDKs** — `src/sdk/client.ts` (TypeScript) and `sdk/python` (`httpx`), both returning the route
  bodies and raising a typed error carrying the server's `code`.

Gates measured on `main` at `b740a14` (2026-12-02): typecheck exit 0, lint exit 0, **1000 tests in
79 files**, build exit 0, **40 E2E tests** (system-Chromium override), `python3 -m pytest
sdk/python/tests -q` **6 passed**, CLI `--help` exit 0, and the production smoke serves
`/api/health` 200 with the SPA. E2E and the Python suite also run as CI jobs, and all three jobs
passed on `b740a14`. The full record, including the three design-text divergences and the known
limits, is `docs/PHASE_6_ACCEPTANCE.md`.

### Follow-up wave after the record

Four PRs landed after the Phase 6 record and closed gaps it had recorded as limits: #82 added
`runs.get` to both SDKs and `scorers.list` to the Python client, #83 derived the MCP connection
mode from config and paged environments in SQL, #84 hardened the CLI with shared definition
limits, a safe export swap, and the help exit code, and #85 corrected this record to match. The
record now describes the shipped behaviour rather than those gaps.

Two defects are worth knowing. Merging `main` into `issue/70-cli` left a duplicate `include` key
in `vitest.config.ts`; it failed `typecheck` with TS1117 and silently stopped `tests/cli` from
running until `88b20ab` merged the keys. And the OpenAPI document is maintained by hand, so a new
v1 route must be added to `src/server/openapi.ts` in the same change or the drift test fails.

## Phase 7 is built

Phase 7 is polish and proof, and it is merged to `main`. It adds no features and ships proof
artifacts only; it makes the earlier phases checkable.

What shipped:

- **`docs/FEATURE_MATRIX.md`** — every §25 feature group mapped to a real path, with a status and a
  stated limitation on every row that is not Implemented: 13 groups and 76 rows (48 Implemented,
  13 Partial, 7 Simulated, 8 Out of scope). `tests/unit/feature-matrix.test.ts` fails on a missing
  group, an unknown status, an empty limitation on a non-Implemented row, or a cited path that
  does not exist.
- **Eight committed screenshots** — `docs/evidence/screenshots/` holds `login`, `home`,
  `dashboard`, `agents`, `work-item`, `runs`, `automations`, and `benchmarks`, as full-page
  captures at a 1440×900 viewport, regenerated by `npm run screenshots`
  (`playwright.screenshots.config.ts`, `tests/screenshots/capture.spec.ts`).
- **A bounded REA capture** — `docs/REA_ANALYSIS.md` records the target, command, evidence file,
  findings, and limitations of each capture, with 11 files under `docs/evidence/rea/`;
  `tests/unit/rea-report.test.ts` checks that every cited path resolves.
- **An axe gate** — `playwright.a11y.config.ts` and `tests/a11y/a11y.spec.ts` run five core pages
  (login, home, work item, run, dashboard) under `wcag2a`, `wcag2aa`, `wcag21a`, and `wcag21aa`,
  failing on `serious` or `critical` violations: `npm run test:a11y` → **5 passed**. The route-wide
  audit in `tests/a11y/audit-all.spec.ts` is separate and env-gated.
- **A responsive suite** — `playwright.responsive.config.ts` and `tests/responsive/` measure 390,
  834, and 1440 px; every core page reports `client / scroll` equal at all three widths:
  `npm run test:responsive` → **18 passed**.
- **The seed-window repair** — the dashboard asks the metrics route for a trailing thirty days, so
  the seed now staggers its history into that window. `tests/unit/seed.test.ts` "gives every demo
  factory a series inside the default thirty-day window" asserts at least five active days and a
  max/min ratio under 10 per factory. `fac_demo_web` moved from 1 run to 16 inside the window;
  payments at 24 and docs at 15 were already covered.

Gates measured on `main` at `91de26e`: typecheck exit 0, lint exit 0, **1030 tests in 82 files**,
build exit 0, **40 E2E tests**, **5 a11y**, **18 responsive**, and
`python3 -m pytest sdk/python/tests -q` **6 passed**. Follow-up #110 adds one E2E assertion for the
definition editor's accessible name (41 on `main`), and #111 adds the accessibility and responsive
suites as CI jobs. The full record, including the §24 checklist and the known limits, is
`docs/PHASE_7_ACCEPTANCE.md`.

Known limits, as the record states them:

- The accessibility gate covers five pages, not the application. The 33-URL audit is a manual,
  env-gated (`A11Y_AUDIT=1`) snapshot rather than a CI gate, so new routes are not audited
  automatically.
- Screenshots are desktop-only full-page captures at a 1440 px viewport; the responsive suite
  covers the other widths numerically, without images.
- The matrix keeps 13 Partial and 7 Simulated rows deliberately. Those limitations are the honest
  shape of the clone, not a defect list to be emptied.
- The REA capture is bounded to public documentation pages: evidence of documented behaviour, not
  of Warp's implementation.

## RESOLVED — what "Phase 6" means

Spec §22 numbers the remaining phases **6 Developer surface** (REST API, OpenAPI, API keys, MCP
server with 20 tools, CLI, TS/Python SDKs) and **7 Polish + proof**. Older prose in `README.md`,
`HANDOFF.md`, and the Phase 3–5 acceptance records used "Phase 6" loosely to mean live harnesses,
real outbound provider calls, and live judges.

**The spec numbering wins.** Phase 6 is the developer surface. Live harnesses, outbound provider
calls, and live judges are **live mode**, which is post-spec work with no phase number. The reason
is concrete: §24's acceptance checklist requires all 20 MCP tools, and live mode appears nowhere in
that checklist.

Historical records (`docs/PHASE_3_ACCEPTANCE.md`, `docs/PHASE_5_ACCEPTANCE.md`) keep their original
wording; they describe what was believed at the time. The living documents have been corrected.

## RESOLVED — Phase 7 is the last numbered phase

Spec §22 ends at **7 Polish + proof**, which is merged (see "Phase 7 is built"). The subsection
above still calls Phase 7 one of "the remaining phases" because it was written while Phase 6 was
the frontier; that phrasing is historical. Phase 7 is the last numbered phase.

Live harnesses, outbound provider calls, and live judges are **live mode**, which is post-spec
work with no phase number — the same conclusion the Phase 6 subsection reaches, extended one
phase. §24's acceptance checklist requires all 20 MCP tools and mentions no live run, which is why
Phase 7 is proof rather than live mode.

## RESOLVED — audit rule vs. derived writes

The open question about whether the `metrics_daily` cache rebuild and automatic scorer sampling
must write `audit_log` rows is **decided**: derived projections are carved out, with conditions.
See "Derived projections are exempt" in `domain-invariants.md`. Phase 5 applied it: the
`metrics_daily` rebuild and automatic scorer sampling each record one audit row.

The carve-out is narrow. A projection qualifies only if every value it writes is computed from
audited rows *and* the rebuild itself is recorded once. User-initiated mutations stay audited.

## Phase 4 known limits

- Intake starts runs only the **demo harness** can execute; live harnesses stay unavailable until
  live mode (post-spec).
- Real outbound provider calls (a real Slack reply, a real GitHub PR) are also live mode
  (post-spec) — Phase 4 writes the outbox row and records the attempt.
- `openai` and `anthropic` report `unavailable` without credentials; `claude-code` and `codex`
  report `unknown` until their CLIs are probed.

## Doc layout decision — `docs/PHASE_*_ACCEPTANCE.md` stays put

A suggestion to move these five files to `docs/phases/` was considered and **rejected**:

- 30+ references exist, of which 9 files are immutable historical records (`.superpowers/sdd/…`
  progress logs and task briefs, `docs/superpowers/plans/…`). They record paths as they were at
  the time; rewriting them would falsify a historical record.
- 8 live references outside this file (`README.md` x2, `HANDOFF.md` x6), plus the two pointers and
  the table in this file, would need editing.
- The Phase 5 plan instructed creating `docs/PHASE_5_ACCEPTANCE.md`, so a move would also have
  required amending that plan.

The gain is cosmetic ordering; the cost is churned history and a stale path in a plan.
`docs/agents/` is deliberately separate: it is task-facing guidance, while `docs/PHASE_*` are
per-phase acceptance records.

## Other references

- Setup and commands: `README.md` (overlaps `docs/agents/commands.md`; keep the two consistent)
- Design spec: `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md`
- Cloud handoff (long-form, includes phase-by-phase verification history): `HANDOFF.md`
