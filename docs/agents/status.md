# Status, phases, and where the detail lives

Phases 1–4 are merged to `main` and CI-green. Phase 5 (measurement) is **planned, not
implemented**.

## Phase history

| Phase | State | Record |
|---|---|---|
| 1 Foundation | merged | `docs/PHASE_1_ACCEPTANCE.md`, plan `2026-11-11-foundation.md` |
| 2 Domain + UI | merged (PR #1) | `docs/PHASE_2_ACCEPTANCE.md`, plan `2026-11-14-domain-ui.md` |
| 3 Orchestrator | merged (PR #3, #4) | `docs/PHASE_3_ACCEPTANCE.md`, plan `2026-11-15-orchestrator.md` |
| 4 Intake | merged (PR #10 `7881ae6`, PR #11, PR #13 `ea40f67`) | `docs/PHASE_4_ACCEPTANCE.md`, plan `2026-11-24-intake.md` |
| 5 Measurement | **planned only** | plan `2026-11-14-measurement.md` |

Phase 4's migrations are `0004_intake.sql` and `0005_webhook_source.sql`; `src/db/migrations/`
runs `0001`–`0005`.

## Phase 5 is not built

No Phase 5 code, migration, or table exists. `metrics_daily`, `scorers`, `scorer_results`,
`benchmarks`, `benchmark_tasks`, `benchmark_runs`, `benchmark_trials`, and
`self_improvement_proposals` are **absent from the schema** — the spec §10 list is the target
shape, not the current state.

What Phase 4 left in place: `runs` already carries `input_tokens`, `output_tokens`, and
`cost_cents`, so cost and token metrics have a source.

## OPEN DECISION — audit rule vs. derived writes

Phase 5 Tasks 4 and 5 depend on an unresolved question: whether the `metrics_daily` cache rebuild
and automatic scorer sampling are exempt from the "every mutation writes an `audit_log` row" rule.
Either amend the audit rule to name derived/cache writes as exempt, or decide to audit them. This
is a human decision, recorded as OPEN DECISION in the Phase 5 plan and cross-referenced in
`domain-invariants.md`.

## Phase 4 known limits

- Intake starts runs only the **demo harness** can execute; live harnesses stay unavailable until
  Phase 6.
- Real outbound provider calls (a real Slack reply, a real GitHub PR) are Phase 6 — Phase 4 writes
  the outbox row and records the attempt.
- `openai` and `anthropic` report `unavailable` without credentials; `claude-code` and `codex`
  report `unknown` until their CLIs are probed.

## Other references

- Setup and commands: `README.md` (overlaps `docs/agents/commands.md`; keep the two consistent)
- Design spec: `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md`
- Cloud handoff (long-form, includes phase-by-phase verification history): `HANDOFF.md`
