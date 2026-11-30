# Status, phases, and where the detail lives

Phases 1–5 are merged to `main` and CI-green.

## Phase history

| Phase | State | Record |
|---|---|---|
| 1 Foundation | merged | `docs/PHASE_1_ACCEPTANCE.md`, plan `2026-11-11-foundation.md` |
| 2 Domain + UI | merged (PR #1) | `docs/PHASE_2_ACCEPTANCE.md`, plan `2026-11-14-domain-ui.md` |
| 3 Orchestrator | merged (PR #3, #4) | `docs/PHASE_3_ACCEPTANCE.md`, plan `2026-11-15-orchestrator.md` |
| 4 Intake | merged (PR #10 `7881ae6`, PR #11, PR #13 `ea40f67`) | `docs/PHASE_4_ACCEPTANCE.md`, plan `2026-11-24-intake.md` |
| 5 Measurement | merged (PRs #31, #32, #33, #34, #36, #39, #40, #41, #42, #43; record in PR #44) | `docs/PHASE_5_ACCEPTANCE.md`, plan `2026-11-14-measurement.md` |

Phase 4's migrations are `0004_intake.sql` and `0005_webhook_source.sql`; Phase 5 adds
`0006_measurement.sql` and `0007_self_improvement_open_proposal.sql`; `src/db/migrations/` runs
`0001`–`0007`.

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
