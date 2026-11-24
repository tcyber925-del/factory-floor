# Phase 3 Acceptance — Orchestrator

Phase 3 makes a work item executable. This record states what shipped, how it is verified, and
what is deliberately absent.

Branch: `feat/phase-3-orchestrator`, from `main` @ `58fc7fc`.
Plan: `docs/superpowers/plans/2026-11-15-orchestrator.md`.
Spec: `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md`.

## Scope delivered

**Runs and the run queue.** A run is one stage of work executed against a Git worktree. The
queue enforces three runs globally, two per factory, and at most one stage-advancing run per
work item; foreman parents and verify children are exempt from the per-item guard but still
count toward concurrency. Claims are atomic. Stale `INPROGRESS` runs are recovered on startup
with a `run.recovered` event and an attention item. `stopWorker` aborts in-flight runs, which
finish `INTERRUPTED` and clean up their worktree.

**Stage lifecycle and human gates.** `TRIAGE → SPEC → [spec approval] → IMPLEMENT → REVIEW →
[PR review] → [merge] → COMPLETE`. `transitionWorkItem` is the single writer of
`stage`/`status`/`checkpoint`; every mutation writes an audit row in the same transaction. A
blocking review returns the item to `IMPLEMENT` and bumps the revision count, capped at three.
`requireSpecApproval` is enforced at dispatch, not only by the checkpoint.

**Demo harness.** Deterministic, credential-free, and honest: it produces a real commit, a real
diff, and real test output, and labels every event `harness: "demo"`. `verify` drives a real
browser or returns `BLOCKED` with `verification unavailable`; it never reports an unobserved
pass. Live harnesses report unavailable until Phase 6.

**Local Git.** Worktrees under `data/workspaces/<run-id>`, branches
`factory/<work-item-uid>-<slug>`, seeded repositories materialized from `fixtures/repos` into
`data/repos`. No force-push, no automatic conflict resolution, no writes to the application
repository. Worktrees are removed after a terminal run unless `KEEP_WORKSPACES=true`.

**Run, attention, and gate API.** Run creation and detail, event replay, run cancellation,
attention listing, spec approval, question replies, work item cancellation, and PR merge.
Agent identities are rejected with `403` on the spec-approval and merge routes.

**SSE.** `run.event` is published alongside the Phase 2 events, so a run timeline updates
without a reload.

**UI.** Run page with timeline and artifacts, run status pill, attention list, artifact viewer,
question form, and work item actions for the gates.

**Seed.** Demo work items are backed by real runs, events, artifacts, and pull requests, with
real Git repositories behind them. The seed stays idempotent and does not move demo work items
off their Phase 2 checkpoints.

## Automated checks

All commands run from the repository root. Record the observed result, not the expectation.

| Check | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0, 0 problems |
| Unit + API tests | `npm test` | 34 files, 262 tests passing |
| Production build | `npm run build` | exit 0 |
| E2E | `npm run test:e2e` | 27 tests passing |
| Production smoke | `PORT=3000 APP_URL=http://localhost:3000 npm start` then `curl -fsS http://localhost:3000/api/health` | `{"status":"ok","db":"ok","worker":"idle",...}` |

The E2E suite covers the Phase 1 and Phase 2 specs as well as Phase 3's
`tests/e2e/run-lifecycle.spec.ts` (a run advances to the spec gate and shows its timeline; a run
event arrives live without a reload) and `tests/e2e/gates.spec.ts` (approving the spec advances
the item and opens a pull request; a viewer sees no gate controls; the gate endpoints require a
session).

If Playwright's bundled browser is unavailable on a host that has a system Chromium, point the
runner at it rather than skipping the suite:

```bash
npx playwright test --config <config with use.launchOptions.executablePath = /usr/bin/chromium>
```

## Manual checks

Run `npm run dev` and open `http://localhost:5173`. Log in as `ada@acme.dev` / `factory`
(editor) or `vic@acme.dev` / `factory` (viewer).

1. **Run a work item end to end.** Create an item in Payments ("Fix the refunds rounding bug in
   src/refunds.ts"). TRIAGE and SPEC run unattended and the item stops at the spec gate.
2. **Approve a spec.** Approve it. IMPLEMENT and REVIEW run, and the item stops at PR review.
   Confirm the implement run has a branch, a commit SHA, and a non-empty diff artifact.
3. **Answer a question.** Reply on the work item. The reply persists and a second tab receives
   it over SSE.
4. **Review and merge a pull request.** Merge. The pull request becomes `MERGED` and the item
   reaches `COMPLETE`.
5. **Cancel a run.** Start an item and cancel it. A queued run ends `CANCELLED` immediately and
   its worktree is gone. Cancelling a run that is already executing sets the cancel flag and
   aborts its harness; the worker then finishes it `CANCELLED` on its next tick, so the row can
   read `INPROGRESS` for up to one poll interval after the request returns. Either way the work
   item is handed back as `WAITING_ON_HUMAN` with a `QUESTION` attention, because cancelling a
   *run* is not cancelling the *work item*: the item reaches `CANCELLED` only through
   `POST /api/app/work-items/:uid/cancel`. Interrupting a run behaves the same way and finishes
   the run `INTERRUPTED`.
6. **Confirm real Git.** With a worktree kept (`KEEP_WORKSPACES=true`), run
   `git -C data/workspaces/<run-id> log --oneline -1` and `git -C data/workspaces/<run-id> diff main`.
   Both show real content.
7. **Confirm the gates reject agents.** Call approve-spec, request-spec-changes, answer, merge,
   and cancel with an agent credential and confirm `403` with no mutation.
8. **Confirm worktree hygiene.** After a failed run, `git worktree list` shows only the
   application repository.

## Known limits

- **Live harnesses.** `openai`, `anthropic`, `claude-code`, and `codex` report unavailable until
  Phase 6. Only the demo harness executes.
- **Computer Use.** Not implemented. `verify` drives a browser, not a general-purpose agent.
- **Remote runners.** Only the local Linux runner executes. macOS and Windows runners are
  visible and inert.
- **Multi-repo PR fan-out.** A work item opens one pull request against its primary repository.
  Fan-out beyond the seeded case is not implemented.
- **Verify.** Runs only when the factory has a verify agent and a documented start command and
  selector. Otherwise it reports `BLOCKED` rather than a pass.
- **Revision cap.** Three revisions per work item; past that a blocking review leaves the item
  `BLOCKED` at REVIEW for a human.
