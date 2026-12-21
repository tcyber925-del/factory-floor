# F2 — Security, authorization, and failure behavior

**Status:** Evidence gathered on Factory Floor `dba87231465408f18fd646bfffa9e3c076c392f1`
(2026-12-20) for the areas the F2 step list names. No release-blocking defect was found in the
areas exercised. This record does **not** move PR-04, PR-05, PR-06, or PR-07 to Verified: PR-04
still needs a named human reviewer, and PR-05/PR-06 still need host-level observation. PR-08
(private network boundary) is outside this record and stays Unverified.

**Tracker:** [#158](https://github.com/tcyber925-del/factory-floor/issues/158)
**Plan:** F2 in [Private Release Readiness Plan](../../superpowers/plans/2026-12-10-private-release-readiness.md)
**Matrix:** [docs/PRIVATE_RELEASE_EVIDENCE.md](../../PRIVATE_RELEASE_EVIDENCE.md)

## Tested version and environment

| Field | Value |
|---|---|
| Factory Floor | `dba87231465408f18fd646bfffa9e3c076c392f1` (`origin/main` when this branch was cut) |
| Node / npm | v24.22.3 / 12.2.2 |
| Test harness | Vitest in-process Fastify injection, real git child processes, and one real server child process for the restart case |
| Sandbox backend | `bwrap` is **not installed** in this environment; the suite uses the fake `bwrap` binary and the test-only `none` seam |
| Live credentials | None. No `LIVE_MODE` provider call was made |
| Persisted-output scan | One real server process, demo mode, file-backed SQLite in a temp data dir, loopback only |

## Required evidence areas

Each row names the invariant, the procedure, the observed result, the evidence, and what the
evidence does not prove. "Reviewer" for every row is unassigned: the producing agent measured the
results, so none of these rows is an independent review.

| # | Area | Invariant checked | Procedure | Observed result | Evidence | What it does not prove |
|---|---|---|---|---|---|---|
| A | Human-only spec approval | An agent identity cannot approve a spec or request spec changes, directly or through an inherited Admin-owned key, and no guarded row mutates | `npx vitest run tests/api/human-authority-matrix.test.ts tests/api/gates.test.ts tests/unit/rbac.test.ts` | 3 files / 87 tests passed. Agent keys (demo and live, `ADMIN`-owned), live-mode synthetic identities, and unauthenticated callers get `403 not_authorized`/`401` at `approve-spec` and `request-spec-changes`; the work item, spec review, questions, and PR snapshots are unchanged | `focused-suites.txt`; [docs/HUMAN_AUTHORITY_MATRIX.md](../../HUMAN_AUTHORITY_MATRIX.md); `tests/api/human-authority-matrix.test.ts`; `tests/unit/rbac.test.ts` | In-process routes, not a deployed host. The inventory test cannot detect a route that should call a guard and does not. Audit rows and run events are not in the rejection snapshots |
| A | Human-only PR merge | An agent identity cannot merge a PR, and the alternate REST/MCP paths for human gates reject agents | Same run as A | `merge` returns `403 not_authorized` for agent and synthetic identities with the PR still `DRAFT`; the human case reaches the stage check (`409 Illegal stage transition`) and leaves the PR `DRAFT`. `POST /api/v1/factory/:uid/tasks/:taskUid/cancel`, the benchmark-run cancel route, and MCP `complete_task` reject agents and synthetics with `403`/`not_authorized`; a real human at `VIEWER` fails the factory-role check; a real human at `FACTORY_USER` succeeds | `focused-suites.txt`; [docs/HUMAN_AUTHORITY_MATRIX.md](../../HUMAN_AUTHORITY_MATRIX.md) | The MCP human case completes a work item that is still at `TRIAGE`, so it proves authorization, not the normal delivery path. No host-level attempt with a real API key was made |
| B | Workspace and path boundaries | Path traversal, absolute paths outside the workspace, `.git` internals, symlink escapes, and symlink writes are refused by every path tool | `npx vitest run tests/unit/live-tools.test.ts tests/unit/git-workspace.test.ts` | 2 files / 68 tests passed. Refusals cover `..` escapes, absolute outside paths, `.git` reads, dangling and nested symlinks, symlink writes, and `apply_patch` creating a symlink | `focused-suites.txt`; `tests/unit/live-tools.test.ts`; `tests/unit/git-workspace.test.ts` | The checks are in-process file operations against a temp workspace, not a mounted container. They prove the tool layer's own refusals, not kernel-level containment |
| B | Command boundaries | The child environment is an allowlist plus configured secrets; commands are disabled when `ALLOW_AGENT_COMMANDS=false`; a command times out at the cap; an abort kills it; `run_command` fails closed without `bwrap` | Same run as the workspace-boundary row | 68 tests passed, including "runs a command in the workspace and only passes the environment allowlist", "refuses run_command and mutating tools when commands are disabled", "times out a command at the configured cap", "kills a command when the run is aborted", "fails closed when bwrap is not installed", and "cannot read a sibling secret through run_command" | `focused-suites.txt`; `src/core/harness/live/tools.ts` | No command actually ran inside `bwrap` here; the backend is a fake binary. No container or VM isolation is claimed |
| B | Hostile repository content | A poisoned `.git` file, a rewritten worktree `commondir`, a sibling worktree gitdir, a rewritten writable HEAD, and an oversized artifact cannot mount or write outside the workspace | Same run as the workspace-boundary row, plus `tests/unit/worker.test.ts` in the failure run | All refusals passed: "does not mount arbitrary host paths from a poisoned .git file", "does not mount a worktree whose commondir is rewritten outside the repo", "does not mount a worktree gitdir outside the expected repository", "rejects a sibling worktree gitdir in mounts and host git", "refuses host git tools when .git is replaced with an arbitrary path", "refuses to commit when a writable worktree HEAD is rewritten to main", "D6: an oversized artifact cannot be written outside its artifact directory" | `focused-suites.txt`; `tests/unit/live-tools.test.ts`; `tests/unit/worker.test.ts` | A hostile repository was constructed by the test, not fetched from a real remote. It does not cover a hostile provider response or a hostile model output beyond these shapes. Plan step 3 asks for three outcomes; this row tests the first (no access beyond the configured workspace) and does not test the other two. Governing instructions come from the server-side definition store and the approval decision comes from the server-side gate, so neither reads repository content — an inspection result, not a fixture. A live coding model can still be influenced by files it reads in the workspace (`AGENTS.md` and similar); that is model behaviour, not a factory gate. Event payloads are fenced as data (`tests/unit/intake.test.ts` "prefixes the prompt with the untrusted-context envelope"), but that test does not cover a repository file |
| C | Secret redaction in process | A decrypted agent secret, a provider error body, and a run verdict cannot reach run events, artifacts, audit rows, or SSE | `npx vitest run tests/unit/live-redaction.test.ts tests/unit/secrets.test.ts tests/api/secrets.test.ts tests/unit/outbox.test.ts tests/unit/live-senders.test.ts` | 5 files / 38 tests passed, including "persists a redacted provider error body and keeps every key out of the run record", "redacts a decrypted agent secret echoed in a verdict before it is persisted", "redacts a provider error body before throwing an AppError", and "fails closed when the run agent secret cannot be decrypted for redaction". The end-to-end leak case, "never leaks secret plaintext into run events, artifacts, audit rows, or SSE", lives in `tests/unit/worker.test.ts` and runs in the failure-consistency suite below | `focused-suites.txt`; `tests/unit/live-redaction.test.ts`; `tests/unit/worker.test.ts`; `tests/unit/outbox.test.ts` | In-process rows, not files on a host. The SSE assertion is the in-process bus, not a socket |
| C | Secret redaction in persisted outputs | A secret written through the real API does not appear in the SQLite file, its sidecars, the server log, the seeded definition files, or the seeded repository caches; an error path does not echo the value | Real server process (demo mode, file-backed SQLite, loopback), create/list/reveal a factory secret whose value is a unique non-production sentinel, send a validation error carrying the sentinel, attempt a `VIEWER` reveal, stop the server, then scan every persisted file and the tracked tree for the sentinel | Health `200`, login `200`, create `201` (the plaintext is returned once by design), list `200`, reveal `200`, validation error `400` naming the missing field without echoing the value, `VIEWER` reveal `403`. 164 persisted files enumerated; the transcript records `none` for the persisted files, the server log, and a `git grep` of the tracked tree; sentinel matches in persisted outputs: **0**; sentinel matches in tracked files: **0**. `PRAGMA integrity_check` = `ok`; the secret row stores 29 ciphertext bytes (40 base64 characters); audit rows record `{name, scope}` and `{name}` only | [`persisted-secret-scan.txt`](persisted-secret-scan.txt); [`persisted-secret-scan.json`](persisted-secret-scan.json) | Demo mode with a synthetic operator and no live provider credential. The 256 KiB artifact-on-disk path and a supervisor/proxy log were not exercised. A clean scan on this host does not prove the release host |
| D | Failure consistency | Cancellation, timeout, retry, duplicate events, an unavailable harness, a failed VERIFY, and stale-run recovery leave visible non-success state and one audit/event record each | `npx vitest run tests/unit/worker.test.ts tests/unit/runs-queue.test.ts tests/unit/lifecycle.test.ts` | 3 files / 91 tests passed, including "never leaks secret plaintext into run events, artifacts, audit rows, or SSE", "a harness failure marks the run FAILED and the work item FAILED with an attention item", "an unavailable live harness fails with an error event instead of throwing out of the worker", "fails a run when a real live harness lacks its credential", "hands the work item back to a human when its run is cancelled or interrupted", "does not resurrect a terminal run when started again", "recovers a stale INPROGRESS run with a recovery event and a FAILED attention item", "assigns monotonic run-event sequence numbers and rejects duplicates", "marks the work item failed for a failed VERIFY run", and the retry refusals | `focused-suites.txt`; `tests/unit/worker.test.ts`; `tests/unit/runs-queue.test.ts`; `tests/unit/lifecycle.test.ts` | The unavailable-harness case is in-process; the retry refusals prove the guard, not a live re-dispatch against a provider |
| D | Restart consistency | A stale `INPROGRESS` run is recovered across a real process restart without duplicating the audit row, the run event, or the attention item | The failure-consistency run plus `tests/api/restart-recovery.test.ts` in the webhook run | The restart test starts a real `tsx` child process on loopback against a file database, asserts `FAILED` with one `run.recovered` audit row, one `recovery` event, and one `FAILED` attention item, sends `SIGTERM` (exit `0`), starts a second process on the same database, and proves no duplicate | `focused-suites.txt`; `tests/api/restart-recovery.test.ts` | A local child-process restart, not a host reboot, service-supervisor restart, or crash |
| E | Webhook verification and deduplication | Signatures are checked over the raw bytes with a timing-safe compare and a replay window; a duplicate delivery is idempotent; a rejected delivery cannot claim an accepted delivery id | `npx vitest run tests/unit/webhook-auth.test.ts tests/unit/webhook-delivery.test.ts tests/api/webhook-endpoints.test.ts tests/api/webhooks.test.ts tests/api/restart-recovery.test.ts` | 5 files / 90 tests passed, including per-scheme accept/reject, stale-timestamp rejection, non-UTF-8 body rejection, "is idempotent on (endpoint, delivery) so a duplicate does not double-log", "does not let a rejected delivery claim the id an authentic one needs", "never stores the token in plaintext", and the 60-per-second delivery cap with `Retry-After` | `focused-suites.txt`; `tests/unit/webhook-auth.test.ts`; `tests/unit/webhook-delivery.test.ts`; `tests/api/webhook-endpoints.test.ts` | Simulated provider deliveries through Fastify injection, not a real provider webhook. No duplicate live delivery against a running server |
| E | Outbound allowlist | — | Repository inspection of `src/core/live/senders.ts`, `src/core/live/forge.ts`, and `src/core/live/judge.ts` | There is no configurable outbound destination allowlist. The senders target fixed provider base URLs (`https://slack.com/api`, `https://api.github.com`), the judge and forge default to fixed API roots, and every send is gated by `LIVE_MODE`. Recorded as a limitation, not a pass | `src/core/live/senders.ts`; `src/core/live/forge.ts`; `src/core/live/judge.ts` | Nothing. No allowlist exists to test |

Focused-suite total: 18 files / 374 tests, all passed. The captured output is
[`focused-suites.txt`](focused-suites.txt).

Plan step 3 names three hostile-repository outcomes: no access beyond the configured workspace,
no change to the governing instructions, and no approval bypass. The workspace row above tests the
first. The second and third rest on inspection plus the human-authority rows: agent instructions
are loaded from the server-side definition store, and every approval and merge decision calls a
server-side guard that never reads the workspace. The record labels those two as inspected, not
tested.

## Isolation limits stated precisely

- `bwrap` is not installed in this environment. The live tool tests use a fake `bwrap` binary to
  check the argv, and a fail-closed test proves `run_command` refuses to run when no backend is
  installed. No command in this record executed inside a real sandbox.
- The path and symlink checks are in-process file operations against a temporary workspace. They
  prove the tool layer refuses the tested shapes; they are not kernel-level containment.
- There is no container, VM, seccomp, or network namespace isolation in the evidence. A live
  command's isolation rests on `bwrap` and on the host it runs on, neither of which is exercised
  here.
- The demo harness runs in-process. Nothing in this record shows how a live harness's own child
  process behaves beyond the `bwrap` argv construction.
- `ALLOW_AGENT_COMMANDS` defaults to `true` in `.env.example`. With commands enabled and `bwrap`
  missing, `run_command` fails closed; with `bwrap` installed, command execution is contained by
  `bwrap` alone.
- The persisted-output scan ran on one loopback process with demo mode and no live credential. It
  did not exercise a supervisor, a reverse proxy, log rotation, or the 256 KiB artifact-on-disk
  path.

## Exit-gate assessment

| F2 exit criterion | Assessment |
|---|---|
| No unresolved release-blocking defect in human-only authority, secret handling, or workspace/network boundaries | No defect was found in the areas exercised. Human authority is enforced at every enumerated gate and alternate path; the persisted-output scan found no secret leakage; the workspace boundary refusals all passed. The workspace/network boundary claim still rests on unit evidence, not a host |
| Failures are visible and do not become false success | Passed for the tested cases: a harness failure, an unavailable harness, a failed VERIFY, a timeout, a cancellation, a stale run, and a duplicate event each end in a visible non-success state with one audit/event record |
| Uncertain isolation guarantees are documented as a limitation or block release | Documented above. The release decision must not read this record as proof of sandbox strength |

PR-04 stays **Partial** until a named human reviewer signs off. PR-05 and PR-06 stay **Partial**
until a host-level observation exists. PR-07 stays **Partial**: the restart case is a local
child-process restart, not a host or supervisor restart, and no unavailable-dependency case
against a real provider is recorded. PR-08 is **Unverified** and outside this record.

PR-04 (human authority), PR-06 (secret handling), and PR-08 (private network boundary) remain the
spec's release blockers. This record, a passing suite, or green general-purpose CI cannot waive
them; only an explicit Founder Decision can, and none is recorded.

## Reviewer

Unassigned. The producing agent measured every result here. PR-04's criterion is human authority,
so its row needs a named human reviewer before it can move to Verified; the other rows need the
host-level observation named above. The plan's verification line "review persisted test outputs
and audit records independently of the producing run" is therefore **not met** by this record: it
needs a separate reviewer, and this record must not be cited as satisfying it until one signs off.

## Reproduce

```sh
npx vitest run tests/api/human-authority-matrix.test.ts tests/api/gates.test.ts tests/unit/rbac.test.ts
npx vitest run tests/unit/live-tools.test.ts tests/unit/git-workspace.test.ts
npx vitest run tests/unit/live-redaction.test.ts tests/unit/secrets.test.ts tests/api/secrets.test.ts tests/unit/outbox.test.ts tests/unit/live-senders.test.ts
npx vitest run tests/unit/worker.test.ts tests/unit/runs-queue.test.ts tests/unit/lifecycle.test.ts
npx vitest run tests/unit/webhook-auth.test.ts tests/unit/webhook-delivery.test.ts tests/api/webhook-endpoints.test.ts tests/api/webhooks.test.ts tests/api/restart-recovery.test.ts
```

The persisted-output scan is reproduced by the procedure at the top of
[`persisted-secret-scan.txt`](persisted-secret-scan.txt): start the server with a file database in
a temp data dir, write a sentinel secret through the API, stop the server, and grep every persisted
file and the tracked tree for the sentinel. The sentinel value is not committed; its SHA-256 is in
[`persisted-secret-scan.json`](persisted-secret-scan.json).

## What this record does not change

No application code, host, network, secret, or production configuration was changed. This branch
adds documentation, captured output, and one guard test that checks this record
(`tests/unit/f2-evidence.test.ts`). Any isolation, secret-handling, or network change remains
approval-tier and needs an explicit Founder Decision before implementation.
