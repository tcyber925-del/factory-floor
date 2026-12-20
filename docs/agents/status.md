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
`0008`–`0011`, which create indexes and no tables. Migration `0012` adds
`users.is_synthetic` and backfills the known demo identities, including databases seeded before
seed audit rows existed. `src/db/migrations/` runs `0001`–`0012`. Phase 7 adds no migration.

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
  13 Partial, 7 Simulated, 8 Out of scope when Phase 7 shipped; live mode has since moved three
  rows, to 49/14/5 — see "Live mode is built"). `tests/unit/feature-matrix.test.ts` fails on a
  missing group, an unknown status, an empty limitation on a non-Implemented row, a limitation on
  an Implemented row, a stub cited as an implementation, or a cited path that does not exist.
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

Known limits:

- The accessibility gate covers five pages, not the application. The 33-URL audit is a manual,
  env-gated (`A11Y_AUDIT=1`) snapshot rather than a CI gate, so new routes are not audited
  automatically.
- Screenshots are desktop-only full-page captures at a 1440 px viewport; the responsive suite
  covers the other widths numerically, without images.
- The matrix keeps its Partial and Simulated rows deliberately. Those limitations are the honest
  shape of the clone, not a defect list to be emptied.
- The REA capture is bounded to public documentation pages: evidence of documented behaviour, not
  of Warp's implementation.

## Live mode is built

Live mode is the post-spec work that spec §10.3 and §11.6 describe: real model harnesses, a
model-backed judge, and real outbound calls. It has no phase number. The design is
`docs/superpowers/specs/2026-12-05-live-mode-design.md`, the plan is
`docs/superpowers/plans/2026-12-05-live-mode.md`, and the tracking issue is #117.

One switch, `LIVE_MODE`, defaults to false and gates all three capabilities. With it false every
live id reports unavailable and refuses to run, the deterministic judge scores every scorer, and
outbound rows stay `SIMULATED`; no test touches the network. There is no fallback to demo: a live
failure fails the run (harness), writes no result row (judge), or writes a `FAILED` outbox row
(outbound).

Live mode also rejects synthetic identities at every human gate, even when `DEMO_MODE=true`.
Create a real operator with `npm run operator:create` before a live run; see
[commands.md](commands.md#provision-a-real-operator).

| Wave | Work | Issues |
|---|---|---|
| 1 Foundation | `src/core/live/http.ts` (timeout, JSON, redactor); credential probe and an honest `/api/health` | #121, #123 |
| 2 Judge | Model-backed judge outside the write transaction | #127 |
| 3 Outbound | Slack and GitHub comment senders; real forge pull requests | #128, #136 |
| 4 OpenAI harness | Bounded tool loop (fourteen spec tools, 40 steps, 15 minutes, 10 minutes per command) and the `openai` harness | #137 |
| 5 Remaining harnesses | `anthropic` Messages harness; `claude-code` and `codex` CLI harnesses; registry wiring | #139, #138, #140 |
| 6 Claims | Redaction audit; this matrix and status record; acceptance record | #141; #142 (this record); #135 (`docs/LIVE_MODE_ACCEPTANCE.md`; OpenHands harness runs recorded 2026-12-09 and 2026-12-13, PR-02 Partial; owner inspection comment retained as `docs/evidence/live-186/pr21-owner-inspection.json` but not independently distinguishable; other harness and judge runs outstanding) |

The acceptance record is `docs/LIVE_MODE_ACCEPTANCE.md` (#135); it records the 2026-12-09 and
2026-12-13 `openhands` runs. PR-02 is Partial in `docs/PRIVATE_RELEASE_EVIDENCE.md`. The
2026-12-13 run is recorded and the owner inspection comment on target PR #21 at commit `a9fe7733`
([comment 7679793667](https://github.com/tcyber925-del/pm-pilot-todo/pull/21#issuecomment-7679793667))
is retained as `docs/evidence/live-186/pr21-owner-inspection.json`, but the same account operates
this agent, so the check is not independently distinguishable. A third-party or human-distinguishable
check is the remaining gap.
`getHarness` returns the real
implementation for a live id only when live mode is on and the stub otherwise; the worker checks
the stub's availability first and fails the run as "Harness unavailable" (the stub's `run` also
throws a 501). `isHarnessAvailable` delegates to the credential/CLI probe. The redaction audit
keeps `ctx.secrets` and the config-resident keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
`GITHUB_TOKEN`, `SLACK_BOT_TOKEN`, …) out of `run_events`, artifacts, audit rows, and thrown
messages, and fails closed when an agent secret cannot be decrypted for redaction.

Known limits:

- The browser E2E suite runs only the demo API, so it has no true live-mode login. Live mode
  needs `DEMO_MODE=false`, both runtime secrets, and an operator created by `operator:create`; the
  E2E server has none of them. The live login, the session cookie's `Secure` flag, trusted origins,
  and the loopback `APP_URL` startup warning are covered by `tests/api/auth.test.ts`,
  `tests/unit/security.test.ts`, and `tests/unit/config.test.ts`, not by Playwright. This is a
  documented limitation, not a missing assertion: a real live login E2E needs a second API process
  and a provisioned operator.
- The `openhands` harness has two recorded live runs: 2026-12-09 and the 2026-12-13
  release-candidate run that produced `tcyber925-del/pm-pilot-todo` PR #21. PR-02 is Partial in
  `docs/PRIVATE_RELEASE_EVIDENCE.md`. The 2026-12-13 run is recorded and the owner inspection comment
  on target PR #21 at commit `a9fe7733`
  ([comment 7679793667](https://github.com/tcyber925-del/pm-pilot-todo/pull/21#issuecomment-7679793667))
  is retained as `docs/evidence/live-186/pr21-owner-inspection.json`, but the same account operates
  this agent, so the check is not independently distinguishable. A third-party or human-distinguishable
  check is the remaining gap; the run evidence itself was produced by the same worker. The other
  four harnesses and the model-backed judge remain unrecorded; their paths are
  covered by unit tests against stubbed transports. #135 recorded one real `SENT` and one real
  `FAILED` outbox row through the GitHub comment sender.
- The live judge speaks the OpenAI-compatible chat completions API and runs only for a scorer with
  `model` set.
- Outbound senders exist for Slack and GitHub comments only; Teams, Linear, and Jira remain
  inbound-only.
- Forge pull requests need an https GitHub clone URL. GitHub check runs are refreshed on demand
  through `POST /api/app/work-items/:uid/pull-requests/:prUid/checks`; there is no background
  poller.
- Harnesses do not load user-configured MCP servers, and no token-level output is streamed to the
  UI.
- Self-improvement analysis is still the deterministic `demo-analyzer`.

Gates measured on `issue/134-matrix-status`: typecheck exit 0, lint exit 0, **1248 tests in 93
files**, build exit 0. This change is documentation plus the matrix test, so the E2E, accessibility,
and responsive suites were not rerun.

## PR-03 external verification

PR-03 is Verified. The retained GitHub Actions artifact is not tamper-evident, and a named-human
check is optional corroboration, not a blocker. The manual
`.github/workflows/external-verification.yml` now has a successful
retained run:
[run 49259428085](https://github.com/tcyber925-del/factory-floor/actions/runs/49259428085)
(`workflow_dispatch`, `success`, head `d565b8d` — the merge of PR #193, which closed issue #192 —
attempt 1). Its `external-verification-log` artifact
re-ran `python -m pytest -q` at `b54457e1` in `tcyber925-del/pm-pilot-todo` and reported
`39 passed in 0.23s` on Python 3.12.16. The exact log and `pip freeze` are committed under
`docs/evidence/live-186/external-verification-49259428085/`, with the run record in
`docs/evidence/live-186/external-verification-49259428085.json`. The earlier run 49108875239 remains
as history: it failed at the anonymous clone because the target was private. The retained GitHub
Actions artifact satisfies the first branch of the matrix rule, so
`docs/PRIVATE_RELEASE_EVIDENCE.md` records PR-03 as Verified; a named human or third-party check is
optional corroboration, not a blocker.

## F2 security evidence (private release)

F2, the security, authorization, and failure-behavior phase of the private release readiness plan,
has a recorded evidence pass on Factory Floor `dba87231465408f18fd646bfffa9e3c076c392f1`
(2026-12-20). The record is `docs/evidence/f2-security/README.md`, with the captured focused-suite
output and a persisted-output secret scan beside it.

What F2 exercised: the human-authority gate suites (agent, synthetic, inherited `ADMIN`-owned key,
unauthenticated, `VIEWER`, and real-human cases for every enumerated REST route and the MCP
`complete_task` tool); the workspace, repository, and command boundaries (traversal, absolute
outside paths, `.git` internals, symlinks, poisoned `.git`, rewritten `commondir`, sibling
worktree gitdir, rewritten HEAD, timeout, abort, environment allowlist, disabled commands, and
fail-closed without `bwrap`); secret redaction in process and in persisted outputs; failure
consistency (harness failure, unavailable harness, failed `VERIFY`, cancellation, timeout,
duplicate events, stale-run recovery, and a two-process restart); and webhook signature
verification and delivery deduplication.

The persisted-output scan started a real server process in demo mode with a file-backed SQLite
database in a throwaway data directory, wrote a factory secret whose value was a unique
non-production sentinel through the API, then scanned the database file, its sidecars, the server
log, the seeded definition files, and the seeded repository caches: 164 files, zero sentinel
matches, `integrity_check` ok, and audit rows that hold the secret name and scope only.

No release-blocking defect was found in the areas exercised. F2 moves no criterion: PR-04 stays
Partial until a named human reviewer signs off, PR-05 and PR-06 stay Partial until a release host
is observed, and PR-07 stays Partial because the restart case is a local child-process restart.
`bwrap` is still absent here, so no command ran in a real sandbox, and no container or kernel
isolation is claimed. The record also discloses that no outbound destination allowlist exists:
live senders target fixed provider base URLs and are gated by `LIVE_MODE`.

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
Phase 7 is proof rather than live mode. Live mode is now built; see "Live mode is built".

## RESOLVED — audit rule vs. derived writes

The open question about whether the `metrics_daily` cache rebuild and automatic scorer sampling
must write `audit_log` rows is **decided**: derived projections are carved out, with conditions.
See "Derived projections are exempt" in `domain-invariants.md`. Phase 5 applied it: the
`metrics_daily` rebuild and automatic scorer sampling each record one audit row.

The carve-out is narrow. A projection qualifies only if every value it writes is computed from
audited rows *and* the rebuild itself is recorded once. User-initiated mutations stay audited.

## Phase 4 known limits

These were the limits when Phase 4 merged. Live mode has since lifted the first two; the section
stays as the Phase 4 record.

- Intake starts runs only the **demo harness** can execute; live harnesses were unavailable until
  live mode (now built — see "Live mode is built").
- Real outbound provider calls (a real Slack reply, a real GitHub PR) were also live mode
  (post-spec) — Phase 4 writes the outbox row and records the attempt. Live mode now sends Slack
  messages and GitHub comments behind `LIVE_MODE`.
- `openai` and `anthropic` reported `unavailable` without credentials, and `claude-code` and
  `codex` reported `unknown` until their CLIs were probed. `/api/health` now probes all four and
  reports a reason.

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
