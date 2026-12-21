# Private Release Readiness — Evidence Matrix

**Status:** F0 baseline reconciled; pre-F4 evidence added; PR-03 is Verified via the successful
retained GitHub Actions artifact from run 49259428085 (not tamper-evident; the target shares the
runner's trust); a named-human check is optional corroboration, not a blocker; PR-02 has a recorded
2026-12-13 run and a retained named-human comment that is not
independently distinguishable, so it remains Partial; F2 gathered focused security, authorization,
and failure evidence for PR-04 through PR-07 without moving any of them past Partial; the
remaining criteria remain Partial or Unverified; provisional, not a release verdict

**Date prepared:** 2026-12-10 (updated 2026-12-13 for issues #184, #186, and #190; updated
2026-12-14 for issue #194; updated 2026-12-20 for the F2 record, issue #158)

**F0 issue:** [#156](https://github.com/tcyber925-del/factory-floor/issues/156)

**Specification:** [Private Release Readiness](superpowers/specs/2026-12-10-private-release-readiness.md)

**Plan:** [Private Release Readiness Plan](superpowers/plans/2026-12-10-private-release-readiness.md)

This matrix is an evidence index. It is not a declaration that the release is ready. A source
document's claim, a feature-matrix status, or an agent's report is not equivalent to a fresh live
acceptance result. Every status below cites an inspectable path, test, or run identifier, and every
missing observation stays Unverified or Not exercised rather than being inferred as a pass.

## Status vocabulary

- **Verified:** Direct, inspectable evidence exists for the specific claim and the tested version.
- **Partial:** Some evidence exists, but a material part of the claim is unproven.
- **Unverified:** Evidence has not yet been collected for the release candidate.
- **Failed:** A test or observation found the criterion does not hold.
- **Out of scope:** Explicitly excluded from this release, with rationale.
- **Not exercised:** The capability was not run; do not infer a pass.

Each criterion below carries exactly one status from this list. A named human sign-off is required
for PR-04, whose criterion is human authority. A technical criterion such as PR-03 is Verified only
when its evidence is independently produced and retained (for example, a CI artifact or log) **or**
checked by a named human or third party. PR-03's retained GitHub Actions artifact satisfies the first
branch. A CI-artifact verification is not tamper-evident when the target shares the runner's trust;
that limit is recorded with the result and does not downgrade the criterion. A named-human check is
optional corroboration, not a blocker. A self-authored shell transcript, or a log the same
conversation saves itself, is not sufficient.

The same rule applies to PR-02. The 2026-12-13 release-candidate run's evidence was produced by the
same worker, so the run alone was not enough. The repository owner, `tcyber925-del`, posted an
inspection comment on target PR #21 at commit `a9fe7733` on 2026-12-13: "Inspected; acceptable as
PR-02 evidence at target commit a9fe7733."
([comment 7679793667](https://github.com/tcyber925-del/pm-pilot-todo/pull/21#issuecomment-7679793667)),
retained as [pr21-owner-inspection.json](evidence/live-186/pr21-owner-inspection.json). The comment
is from `tcyber925-del` with `author_association: OWNER`, but the same account operates this agent,
so its provenance is not independently established. PR-02 therefore remains Partial; a third-party
or human-distinguishable check is the remaining gap. PR-03 is different: its external-verification
run 49259428085 is independently produced and retained by GitHub Actions, which satisfies the first
branch, so PR-03 is Verified via that artifact (not tamper-evident; the target shares the runner's
trust); a named-human check is optional corroboration, not a blocker.

## F0 baseline

F0 step 1: record the default branch, current HEAD, and the latest CI run for that SHA.

| Item | Observed value | Evidence |
|---|---|---|
| Default branch | `main` | `GET /repos/tcyber925-del/factory-floor` returned `"default_branch": "main"` |
| Current HEAD SHA | `eae553568673c202fe71f60b49b8892a905dc3a6` | [`main` branch](https://github.com/tcyber925-del/factory-floor/commit/eae553568673c202fe71f60b49b8892a905dc3a6); `git rev-parse origin/main` on the F0 checkout |
| HEAD commit | `Merge pull request #155 from tcyber925-del/docs/private-release-readiness-review-fixes` | `git log -1` |
| Latest CI run for that SHA | [CI run 48565359783](https://github.com/tcyber925-del/factory-floor/actions/runs/48565359783), `push`, `completed`, conclusion `success`, 2026-12-10T14:14:21Z–14:23:12Z | GitHub Actions API `GET /repos/.../actions/runs/48565359783` |
| CI jobs | `Deterministic checks`, `Python SDK`, `Fleet skill`, `Accessibility`, `Responsive`, `End-to-end` — all `success` | GitHub Actions API `.../runs/48565359783/jobs` |
| Local full F0 gates | `npm run typecheck` exit 0; `npm run lint` exit 0; `npm test` **1344 tests in 96 files**, all passed; `npm run build` exit 0 | Run at `3c68c041cd5dbf7397b579c7a4eb7c1b330178fe` on `issue/156-release-baseline`; the source code is unchanged from `eae5535`. Node v24.22.3, npm 12.2.2 |
| Docs guard tests | 3 files, 37 tests passed | Run at `c743bc69687b505da8ebaeb80c9f3331a6dc2eb5`; re-run at `ec3a889aa4b26a72df8ef73256d75b0935717e18` after the four review corrections. Node v24.22.3 |
| Local E2E | Not rerun locally | The `End-to-end` CI job passed on `eae5535`. No local Playwright browser bundle was installed, so the local Playwright suite was not exercised. |

The F0 branch adds documentation only. Application code, host state, network configuration, and
secrets were not modified.

The F1 release candidate is `c1716e8872bd5f0f13a3af8f770b1e0e7e2f851b` (2026-12-13). PR-02's live
run was produced from that SHA; the run record and retained evidence are in
`docs/LIVE_MODE_ACCEPTANCE.md` and `docs/evidence/live-186/`.

## Document reconciliation

F0 step 2: reconcile the front-door and design documents against current code and tests.

| Document | Claim checked | Finding | F0 action |
|---|---|---|---|
| `README.md` | Quickstart, build/start, ports, live-mode gating, verification, worktree layout | Matches `package.json`, `src/shared/config.ts`, `src/core/harness/demo/index.ts`, and `docs/agents/commands.md`. At F0, “every mutation writes an audit row” omitted the documented derived-projection carve-out. F4 now states the primary rule and the narrow carve-out and links `docs/agents/domain-invariants.md`; `tests/unit/docs-consistency.test.ts` guards the sentence. | Recorded as a low-severity wording gap in F0; closed in F4 (G-10). No code change. |
| `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | §10.3 tool limits and environment, §17 human authority and secrets, §21 failure cases, §24 install checklist | Implemented seams are present: 40-step/15-minute loop and 10-minute command cap in `src/core/harness/live/tools.ts`; agent merge/approve rejection in `src/core/rbac.ts`; timeout, cancellation, stale-run, and duplicate handling in `src/core/orchestrator` and `src/core/runs.ts`; health route and production start script. No contradiction found that requires code change. | Used as the reference for the criteria below. |
| `docs/FEATURE_MATRIX.md` | Implemented/Partial/Simulated/Out-of-scope rows | Status definitions are explicit, every `Where` path exists, and the Partial/Simulated rows state their limits. “PR checks” cites `src/core/live/forge.ts` for the provider read; the refresh orchestration lives in `src/core/pull-requests.ts` and the route in `src/server/routes/work-items.ts`. The row is not false, but it does not name the on-demand entrypoint. | Recorded. The matrix is not a substitute for PR-02, PR-08, PR-09, or PR-10 proof. |
| `docs/superpowers/specs/2026-12-05-live-mode-design.md` | D1–D8: opt-in switch, no demo fallback, bounded tools, scrubbed environment, redaction, mandatory artifacts, no network in a write transaction | Matches the current implementation. `LIVE_MODE` gates `getHarness`, the judge, forge PRs, and outbound sends; the tool loop enforces the spec limits; the child environment is an allowlist. | Used as the reference for live-mode claims. |
| `docs/LIVE_MODE_ACCEPTANCE.md` | 2026-12-09 OpenHands run, other harnesses, judge, outbound, forge, gates | Run identifiers and artifacts are present and still inspectable. The record's “PR #16 is open” observation was true on 2026-12-09 but is now stale: PR #16 was merged on 2026-12-10T06:13:08Z. For the 2026-12-09 run, the record does not state which Factory Floor commit the producing instance ran; the 2026-12-13 run records `c1716e8`. The 2026-12-09 TEST_OUTPUT artifact is explicitly not evidence; the 2026-12-13 TEST_OUTPUT artifact is the run's own test-pass record, not independent verification. | Annotated the record with the 2026-12-10 reconciliation. See “OpenHands live run reconciliation”. |
| `docs/superpowers/specs/2026-12-10-private-release-readiness.md` | PR-01–PR-11 and the release decision rule | Criteria and vocabulary match this matrix. PR-04, PR-06, and PR-08 are named release blockers. | No change required. |
| `docs/PRIVATE_RELEASE_EVIDENCE.md` | Initial inventory | Replaced by this F0-reconciled inventory. | This file. |

No document claim was found that requires an application-code change. The material gaps are missing
host, recovery, and live-verification evidence, not false code claims.

## Release criteria inventory

F0 step 3: one canonical status per criterion. Paths are repository-relative unless linked.

F0 is status-only. The table records a status, the inspectable evidence, and the unproven part for
each criterion; it does not carry the full per-criterion record (tested commit, command or procedure,
observed result, evidence link, reviewer or independently produced and retained evidence). No
criterion was Verified at F0. The 2026-12-13 release-candidate run is recorded in
`docs/LIVE_MODE_ACCEPTANCE.md` with retained evidence under `docs/evidence/live-186/`; the run
evidence was produced by the same worker, and the repository owner's inspection comment on target
PR #21 at commit `a9fe7733` is retained but not independently distinguishable, so PR-02 remains
Partial (record below).
F1–F4 fill those fields for a criterion
before its status moves to Verified; the PR-02, PR-03, and PR-04 records below show the required
shape. The PR-03 work is pre-F4 evidence and does not complete F4.

| Criterion | Status | Inspectable evidence | What remains unproven |
|---|---|---|---|
| PR-01 Capability truth | **Partial** | `README.md`; `docs/FEATURE_MATRIX.md`; `docs/agents/status.md`; `docs/LIVE_MODE_ACCEPTANCE.md`; `docs/superpowers/specs/2026-12-05-live-mode-design.md`; `tests/unit/feature-matrix.test.ts`; `tests/unit/docs-consistency.test.ts`; `tests/unit/live-mode-acceptance.test.ts` | No independent reviewer has signed off, and no host observation supports the capability claims. The F4 README audit wording gap is closed: the sentence now states the primary rule and the narrow derived-projection carve-out and links `docs/agents/domain-invariants.md`. |
| PR-02 End-to-end OpenHands run | **Partial** | `docs/LIVE_MODE_ACCEPTANCE.md` "OpenHands release-candidate run (2026-12-13, F1 PR-02)"; [PR-02 evidence record](#pr-02-evidence-record) below; Factory Floor `c1716e8`; target base `0d409f3`; run `1f64430a-20d8-47f5-bd4e-eb3e314246e7`; conversation `52a95a30c02d4ef783f415437f5618eb`; target commit [`a9fe7733`](https://github.com/tcyber925-del/pm-pilot-todo/commit/a9fe7733c88e2d0599950f9110845f6a2ea2a2ed); [PR #21](https://github.com/tcyber925-del/pm-pilot-todo/pull/21), `OPEN`, non-draft, unmerged; inspection comment [7679793667](https://github.com/tcyber925-del/pm-pilot-todo/pull/21#issuecomment-7679793667) from `tcyber925-del` (`author_association: OWNER`) on 2026-12-13T20:28:57Z: "Inspected; acceptable as PR-02 evidence at target commit a9fe7733.", retained as [pr21-owner-inspection.json](evidence/live-186/pr21-owner-inspection.json); artifacts `art_01M9QTK9QC91EM4RRG9X4DZW8Z` (DIFF), `art_01M9QTK9QFQX2JEM2AM9N157R8` (TEST_OUTPUT), `art_01M9QTK9QGJW1FBDK73NS7HK2Z` (LOG); committed evidence `docs/evidence/live-186/` (diff, harness test output, separate local full-suite transcript, run events, audit rows, runs row, spec-review row, implement artifact metadata, REVIEW artifact metadata and review/tests/diff files, PR metadata, post-run target-base failure reproduction, target PR check surface, and the retained inspection comment); secret scan clean. | A third-party or human-distinguishable check is the remaining gap: the named-human check is retained but not independently distinguishable, because the comment is from `tcyber925-del` (`author_association: OWNER`) and the same account operates this agent. Other limits: a single live `openhands` run; the target PR is private and is left open and unmerged as evidence; the target diff adds the `stats --json` flag and a `return 0` exit path, a production behavior change despite the no-production-change prompt, with no new test, and the target has no CI, so that behavior is unverified; the 2026-12-13 TEST_OUTPUT is the run's own artifact, so it records what the harness observed but is not independent verification; REVIEW ran no test command and still marked the work item `SUCCEEDED`, which is a workflow stage, not verification; the target PR check surface is only partly readable, so GitHub CI is not corroboration; the other four harnesses and the model-backed judge remain unexercised. The 2026-12-09 run remains historical. |
| PR-03 Independent verification | **Verified** | [docs/INDEPENDENT_VERIFICATION.md](INDEPENDENT_VERIFICATION.md); `.github/workflows/external-verification.yml`; [External verification run 49259428085](https://github.com/tcyber925-del/factory-floor/actions/runs/49259428085) with the `external-verification-log` artifact (90-day retention); committed log and `pip freeze` under [docs/evidence/live-186/external-verification-49259428085/](evidence/live-186/external-verification-49259428085/) with the run record in [external-verification-49259428085.json](evidence/live-186/external-verification-49259428085.json); [run 49108875239](https://github.com/tcyber925-del/factory-floor/actions/runs/49108875239) is retained as the earlier blocked-clone history | No material gap remains: run 49259428085 re-ran `python -m pytest -q` at `b54457e1` and retained `39 passed in 0.23s`, and the exact log and `pip freeze` are committed with matching SHA-256 values. The retained GitHub Actions artifact is independently produced and retained, satisfying the first branch of the matrix rule. The log is not tamper-evident because the target shares the runner's trust; that is a known limit of the retained artifact. A named-human or third-party check is optional corroboration, not a blocker. `openhands` live runtime is now recorded under PR-02; the other four harnesses and the judge remain unproven. |
| PR-04 Human authority | **Partial** | `src/core/rbac.ts` `canMerge`/`canApproveSpec`/`assertHumanActor`; [docs/HUMAN_AUTHORITY_MATRIX.md](HUMAN_AUTHORITY_MATRIX.md) (each exercised human-gate call site, its guard, minimum role, and test, with the limits of the inventory and snapshot tests); `tests/api/human-authority-matrix.test.ts` (agent key, live-mode synthetic identity, unauthenticated, and real-human cases for each exercised route); `tests/unit/rbac.test.ts` “never allows agents to merge or approve specs”; `tests/api/gates.test.ts` “rejects an agent key approving a spec, and mutates nothing”, “rejects an agent key merging a pull request, and mutates nothing”, “rejects an agent key answering a gate question”, “rejects an agent key cancelling a work item”; `tests/e2e/gates.spec.ts` unauthenticated merge/approve `401` | A named human reviewer has not signed off; because PR-04 is the human-authority criterion, the row cannot be Verified without that sign-off. The route-level alternate paths are now enumerated in the matrix; only the external review remains. F2 re-ran the gate suites at `dba8723` (87 tests; [F2 record](evidence/f2-security/README.md)); the status is unchanged. |
| PR-05 Isolation and untrusted input | **Partial** | `src/core/harness/live/tools.ts` (40-step/15-minute loop, 10-minute command cap, environment allowlist, `bwrap` fail-closed); `tests/unit/live-tools.test.ts` (path traversal, absolute paths outside the workspace, `.git` internals, symlink escapes, poisoned `.git`, rewritten worktree `commondir`, sibling-secret read, command timeout, abort, `ALLOW_AGENT_COMMANDS`, bwrap argv, fail-closed without bwrap); `tests/unit/git-workspace.test.ts` | `bwrap` is not installed in the F0 environment, so no command actually ran inside the sandbox; the suite uses a fake `bwrap` binary and the test-only `none` seam. No hostile-repository end-to-end run on the target host. The limit is documented: without `bwrap`, `run_command` fails closed rather than running unsandboxed. F2 re-ran the boundary suites at `dba8723` (68 tests) and restated the limits in [the F2 record](evidence/f2-security/README.md); `bwrap` is still absent. |
| PR-06 Secrets and audit | **Partial** | `src/core/crypto.ts` (AES-256-GCM); `src/core/secrets.ts`; `src/shared/config.ts` `SECRET_FIELDS`; `tests/unit/secrets.test.ts`; `tests/api/secrets.test.ts`; `tests/unit/live-redaction.test.ts` (“persists a redacted provider error body and keeps every key out of the run record”, “redacts a decrypted agent secret echoed in a verdict before it is persisted”, “redacts a provider error body before throwing an AppError”, “fails closed when the run agent secret cannot be decrypted for redaction”); `tests/unit/worker.test.ts` “never leaks secret plaintext into run events, artifacts, audit rows, or SSE”; `tests/unit/outbox.test.ts` | No inspection of persisted logs, artifacts, or the SQLite file on a release host with real credentials. The evidence is test-level and in-process, not host-level. F2 added one real-process persisted-output scan at `dba8723`: 164 files, 0 sentinel matches, `integrity_check` ok ([F2 record](evidence/f2-security/README.md)). The host-level gap remains. |
| PR-07 Failure consistency | **Partial** | `tests/unit/runs-queue.test.ts` (stale `INPROGRESS` recovery, monotonic run events and duplicate rejection, cancelled/interrupted hand-back, terminal-run resurrection, timeout stamp, failed `VERIFY`); `tests/unit/worker.test.ts` (harness failure, unavailable harness, cancellation before and during execution, interrupt cleanup); `tests/unit/webhook-delivery.test.ts` (deduplication); `tests/unit/lifecycle.test.ts` (cancellation and terminal transitions); `tests/api/restart-recovery.test.ts` (“recovers a stale INPROGRESS run across a real restart without duplicating the audit or event”: a local child-process exercise — it spawns `src/server/index.ts` through `tsx` as a child process on a free loopback port against a file-backed temp database, waits for `/api/health` `200 ok`, asserts the run is `FAILED` with one `run.recovered` audit row, one `recovery` run event and one `FAILED` attention item, sends `SIGTERM` and asserts exit `0`, then starts a second child process against the same database and proves no duplicate audit or event) | No real-host restart and no service-supervisor exercise: the restart test is a local child-process restart (a new `tsx` process on loopback), not a host reboot, a host restart, or a supervisor restart. No unavailable-dependency case against a real provider; no duplicate live webhook delivery against a running server. F2 re-ran the failure suites at `dba8723` (91 tests plus the 90-test webhook/restart run); the host restart and real-provider gaps remain. |
| PR-08 Private network boundary | **Unverified** | Repository defaults only: `src/shared/config.ts` (`HOST` default `127.0.0.1`, `PORT` 3000 production / 3001 development, `TRUST_PROXY` false); `README.md` and `docs/agents/commands.md` bind/exposure notes | No authorized host, bind-address, firewall, reverse-proxy, Tailscale, or public-reachability observation exists. Repository defaults are not evidence of host exposure. **Release blocker.** |
| PR-09 Persistent storage and recovery | **Unverified** | `src/shared/config.ts` (`DATABASE_URL`, `resolveDataDir`); `src/core/seed.ts`; `src/core/workspaces.ts`; `src/core/artifacts.ts`; deployment inspection identifies `data/factory.db`, `data/repos/`, `data/workspaces/`, `data/artifacts/`, `data/definitions/`, demo secret files, and the `FACTORY_SECRET_KEY` dependency. Issue #178 added a database-only tool: `src/cli/db-backup.ts` (`backup`/`restore`, `better-sqlite3` `db.backup()`, streamed SHA-256 manifest and verification of the copied bytes, `PRAGMA integrity_check`, fsynced atomic rename, source-derived, nested, and symlink-resolved data-tree guards that only allow `<dataTree>/backups/...`, manifest-gated `--force` replacement inside or outside the tree, fixed `factory.db` name, `0600` mode cap with forced owner write on restore, busy-checkpoint refusal, real-database target validation, protected-tree and symlink restore-target refusal, `-wal`/`-shm`/`-journal` retirement and orphan cleanup), npm scripts `db:backup`/`db:restore`, `tests/unit/db-backup.test.ts` (temp-dir round trip, live WAL with an open writer, SHA-256 mismatch, integrity failure, destination guards, unrelated-directory and non-database-target refusal, in-tree non-backup directory, `..name` component, explicit source in another tree, nested and symlinked data trees, symlinked and protected-tree restore targets, header-only target, `:memory:` refusal in the target directory, mode capping and forced owner write, stale and orphaned sidecars including `-journal`, busy checkpoint, commander actions, manifest diagnostics, manifest with no database contents or environment values), and [docs/OPERATOR_BACKUP_RESTORE.md](OPERATOR_BACKUP_RESTORE.md) | The tool covers the SQLite file only; `data/repos/`, `data/workspaces/`, `data/artifacts/`, `data/definitions/`, demo secret files, and `FACTORY_SECRET_KEY` are not included, and a database backup without the secret key cannot decrypt stored agent secrets. No restore has run on the approved target host and no post-restore `/api/health` smoke test is recorded, so PR-09 stays Unverified. A same-disk backup is not disaster recovery; no off-host copy is recorded. |
| PR-10 Operability and rollback | **Partial** | `package.json` `build`/`start`; `README.md` build-and-run; `docs/agents/commands.md` production smoke; `src/server/routes/health.ts` `/api/health`; `docs/PHASE_6_ACCEPTANCE.md` records a production smoke; [docs/OPERATOR_RUNBOOK.md](OPERATOR_RUNBOOK.md) | No selected deployment host or service supervisor; runbook drafted; host restart, upgrade, and rollback exercises still missing. `/api/health` reports the worker as `stopped`, `stopping`, `idle`, or `running` and the scheduler as `stopped`, `idle`, or `running` from the live loops (F2); its top-level `status` and `503` now follow the database probe and both loop states, but no host has been observed running it. |
| PR-11 Release evidence and decision | **Unverified** | [This matrix](PRIVATE_RELEASE_EVIDENCE.md) and the [plan](superpowers/plans/2026-12-10-private-release-readiness.md) | Criteria PR-01–PR-10 are not all passing, no rollback trigger or recovery owner is assigned, and no Founder decision is recorded. |

## PR-02 evidence record

| Field | Value |
|---|---|
| Criterion | PR-02 — End-to-end OpenHands run |
| Status | **Partial** — recorded run; named-human check retained but not independently distinguishable |
| Tested version | Factory Floor `c1716e8872bd5f0f13a3af8f770b1e0e7e2f851b`; target `tcyber925-del/pm-pilot-todo` at base `0d409f3894b29cabab9ba09e6758748f79b20d13`, head commit `a9fe7733c88e2d0599950f9110845f6a2ea2a2ed` |
| Environment / host | `LIVE_MODE=true`, `DEMO_MODE=false`, `HOST=127.0.0.1`, `PORT=3100`, a file database under `data/live-186/`, and one real operator (`is_synthetic=0`); the instance bound only to loopback and was stopped after the run |
| Command or procedure | Create a work item through `POST /api/app/factories/:uid/work-items`; TRIAGE with `specApproval=never` routes to IMPLEMENT; the `openhands` harness runs the task, commits, pushes, and opens a non-draft pull request; REVIEW runs, then the work item waits at `PR_REVIEW`. The exact sequence and commands are in [docs/LIVE_MODE_ACCEPTANCE.md](LIVE_MODE_ACCEPTANCE.md) "OpenHands release-candidate run (2026-12-13, F1 PR-02)". The owner then posted an inspection comment on target PR #21 at commit `a9fe7733` during the 2026-12-13 release conversation. |
| Expected result | A recorded end-to-end run from intake through IMPLEMENT and REVIEW to a non-draft pull request, with the target commit, run ids, and artifacts retained for inspection |
| Observed result | IMPLEMENT run `1f64430a-20d8-47f5-bd4e-eb3e314246e7` (ULID `run_01M9QTG3NDRMEAJAJQMM6SXF4W`) `SUCCEEDED`, conversation `52a95a30c02d4ef783f415437f5618eb`, target commit `a9fe7733`, and [PR #21](https://github.com/tcyber925-del/pm-pilot-todo/pull/21) open, non-draft, and unmerged. REVIEW run `da515b28-38b6-4be0-90d9-c247b2ba8069` `SUCCEEDED` with no findings and no test command configured. The inspection comment on target PR #21 says: "Inspected; acceptable as PR-02 evidence at target commit a9fe7733." |
| Evidence links / artifact IDs | `docs/LIVE_MODE_ACCEPTANCE.md`; `docs/evidence/live-186/` (run events, audit rows, runs row, spec-review row, implement and REVIEW artifact metadata, review files, PR metadata, post-run base reproduction, target PR check surface, and `review-evidence-manifest.json`); artifacts `art_01M9QTK9QC91EM4RRG9X4DZW8Z` (DIFF), `art_01M9QTK9QFQX2JEM2AM9N157R8` (TEST_OUTPUT), `art_01M9QTK9QGJW1FBDK73NS7HK2Z` (LOG), and `art_01M9QTK9RDMZ0C37N149KHXAGV` (second DIFF, identical to the primary diff); inspection comment [7679793667](https://github.com/tcyber925-del/pm-pilot-todo/pull/21#issuecomment-7679793667) on target PR #21, retained as [pr21-owner-inspection.json](evidence/live-186/pr21-owner-inspection.json); issue [#190](https://github.com/tcyber925-del/factory-floor/issues/190) records the attempt |
| Reviewer | `tcyber925-del`, repository owner, in a comment on target PR #21 created 2026-12-13T20:28:57Z: "Inspected; acceptable as PR-02 evidence at target commit a9fe7733." ([comment 7679793667](https://github.com/tcyber925-del/pm-pilot-todo/pull/21#issuecomment-7679793667)), retained as [pr21-owner-inspection.json](evidence/live-186/pr21-owner-inspection.json). The comment reports `author_association: OWNER`, but the same account operates this agent, so its provenance is not independently established. The target PR remains open and unmerged as evidence. |
| Known limitations / follow-up | The remaining gap is a third-party or human-distinguishable check. The named-human check is retained but not independently distinguishable: the comment is from `tcyber925-del` (`author_association: OWNER`), and the same account operates this agent. The run is a single live `openhands` run; the other four harnesses and the model-backed judge remain unexercised. The target PR is private, and the committed run evidence was produced by the same worker. The target diff adds the `stats --json` flag and a `return 0` exit path, a production behavior change despite the no-production-change prompt; the only new target test covers `list --json`, and the target has no CI, so the added behavior is unverified. The base syntax failure is a post-run reproduction, not a run artifact, and the run's own pre-change log is not committed. The 2026-12-13 TEST_OUTPUT is the run's own artifact. REVIEW ran no test command and is a workflow stage, not verification. The target PR check surface is only partly readable, so GitHub CI is not corroboration. |

A later F1a rerun on 2026-12-15 used Factory Floor `15c7416` and target `bd70478`; it produced
target PR #27, head `d7c06df`, with a real human SPEC approval recorded by the product
(`srev_01M9XDF70J8FQSYRQQ1BPMDVHK`, `resolved_by` a non-synthetic operator user). The local PR row
is #27 `OPEN`, the closed spec PR #26 was cleared, and the target diff and tests match the recorded
head. See
[docs/LIVE_MODE_ACCEPTANCE.md](LIVE_MODE_ACCEPTANCE.md#f1a-merged-build-rerun-2026-12-15-issue-196)
and [docs/evidence/f1a-rerun/merged-15c7416/](evidence/f1a-rerun/merged-15c7416/README.md).
PR-02 remains Partial: the human approval is a SPEC gate, not a third-party check of the target PR,
and the run evidence is still produced by the same worker.

## PR-03 evidence record

| Field | Value |
|---|---|
| Criterion | PR-03 — Independent verification |
| Tested commits | Local separate-conversation re-run at Factory Floor `22f3f61123122409214173fd6654d8a0453ef576` (Python 3.13.15); retained CI run `49259428085` at Factory Floor `d565b8d6ab71fd10726cc79c85eef2a65fae303b` (Python 3.12.16). Both used target `b54457e1df52e0d5e0261aec2c6db3c1079cae9d`, confirmed an ancestor of merged head `f2ddf4cc21d71abe34f3badbf9b97d8b44b1497a` (`git merge-base --is-ancestor` exit 0; four commits behind). Issue #184 adds `.github/workflows/external-verification.yml`, `tests/unit/external-verification-workflow.test.ts`, and documentation on `issue/184-external-verification-artifact`; no product code changes. |
| Environment / host | Local separate-conversation re-run: Node v24.22.3, npm 12.2.2, Python 3.13.15; Playwright Chromium headless shell 158.0.8127.18; system `/usr/bin/chromium` 156.0.8078.129 for the demo verifier. Retained CI run 49259428085: Python 3.12.16 on the GitHub Actions runner. No host deployment, no live provider credential, no `LIVE_MODE` provider run, and `bwrap` is absent. |
| Command or procedure | See [docs/INDEPENDENT_VERIFICATION.md](INDEPENDENT_VERIFICATION.md) §1–§5 for the exact commands and output. Summary: clone and ancestry check, isolated venv plus `pip install -e . pytest`, `python -m pytest -q`, targeted Vitest negative cases, the external-verification workflow, and the full local gate. |
| Expected result | The recorded diff's suite passes when re-run by a separate OpenHands conversation; the demo verifier returns `BLOCKED` when it cannot drive the app; an unavailable or credential-less live harness ends the run `FAILED` with an error event; the candidate passes the full gate |
| Observed result | `39 passed in 0.23s` at `b54457e1` (repeat `39 passed in 0.20s`, 0 failed, 0 errors). The two BLOCKED tests passed (2 passed, 22 skipped); the two worker negative tests passed (1 passed each, 26 skipped); the Chromium-gated positive control passed (1 passed, 23 skipped). External-verification run [49259428085](https://github.com/tcyber925-del/factory-floor/actions/runs/49259428085) (`workflow_dispatch`, `success`, head `d565b8d`, attempt 1) re-ran `python -m pytest -q` on Python 3.12.16 against the pinned target and retained `39 passed in 0.23s`; its `external-verification-log` artifact (id `16737592460`, 2,337 bytes zipped) is committed as `external-verification-49259428085.txt` (10,676 bytes, SHA-256 `d650a28e7aae800404ef4e5bda74ca8212402f5efba316516ceae826f1795bb9`; the `.txt` name is the sanctioned evidence filename, and the bytes are unchanged) and `pip-freeze.txt` (195 bytes, SHA-256 `171b1cd81a6526b779451a5015bb49d39f153c03d96761bb9e02bb484d811ed5`). Local gate at `22f3f61`: typecheck exit 0; lint exit 0; `npm test` 100 files / 1477 tests passed; build exit 0; gates E2E 3 passed. Issue #184's branch gate at the PR #185 head: typecheck exit 0; lint exit 0; `npm test` 101 files / 1490 tests passed; build exit 0; gates E2E 3 passed. PR #183's final-head CI run is the CI record for the documentation branch; PR #185's final-head CI run is the CI record for this branch. |
| Status | **Verified** |
| Evidence links / artifact IDs | [docs/INDEPENDENT_VERIFICATION.md](INDEPENDENT_VERIFICATION.md); [PR #183](https://github.com/tcyber925-del/factory-floor/pull/183) final-head CI checks; [PR #185](https://github.com/tcyber925-del/factory-floor/pull/185) final-head CI checks; `.github/workflows/external-verification.yml`; `tests/unit/external-verification-workflow.test.ts`; [external verification run 49259428085](https://github.com/tcyber925-del/factory-floor/actions/runs/49259428085) with `external-verification-log`, committed under [docs/evidence/live-186/external-verification-49259428085/](evidence/live-186/external-verification-49259428085/) and recorded in [external-verification-49259428085.json](evidence/live-186/external-verification-49259428085.json); [run 49108875239](https://github.com/tcyber925-del/factory-floor/actions/runs/49108875239) retained as the earlier blocked-clone history; `tests/unit/demo-harness.test.ts`; `tests/unit/worker.test.ts`; `tests/e2e/gates.spec.ts`; `src/core/harness/demo/verify.ts` |
| Separate conversation | OpenHands conversation `091f833bae294772b56597f8b525b220` on `issue/182-independent-verification`. Same OpenHands fleet as the producing agent, not a third party. Its transcript records the re-run; the successful external-verification run is the independent, retained artifact. A named human or third-party check is optional corroboration, not a blocker. |
| Known limitations / follow-up | PR-03 is Verified via the retained GitHub Actions artifact (not tamper-evident; the target shares the runner's trust); a named human or third-party check would add optional corroboration, not a blocker. The earlier run 49108875239 is retained as history: it failed at the anonymous clone because the target was private. Issue [#182](https://github.com/tcyber925-del/factory-floor/issues/182)'s acceptance is the recorded verification; issue #194's retained run supplies the independent evidence. This PR-03 record did not exercise live-harness runtime. `openhands` live runtime is now recorded under PR-02; the other four harnesses and the judge remain unproven. The browser verifier is a demo-harness stage and default agents exclude `VERIFY`; the worker negative cases are in-process and make no provider request. |

## PR-04 evidence record

PR-04 is not claimed Verified. It has the strongest evidence, but PR-04's criterion is human
authority, so the matrix does not claim Verified until a named human reviewer signs off; its status
stays Partial. The record fields are filled in here so the reviewer can check them.

| Field | Value |
|---|---|
| Criterion | PR-04 — Human authority |
| Route enumeration | [docs/HUMAN_AUTHORITY_MATRIX.md](HUMAN_AUTHORITY_MATRIX.md) lists each exercised human-gate call site, its guard, the `FACTORY_USER` minimum, and the tests per site, and states what the inventory and snapshot tests do not prove. `tests/api/human-authority-matrix.test.ts` proves agent-key (demo and live, `ADMIN`-owned key), live-mode synthetic, unauthenticated, `FACTORY_USER`, and `VIEWER` outcomes for seven REST routes plus the MCP `complete_task` tool. The inventory test asserts that the `GATES` call-site count map equals a comment-stripped scan of `src` (excluding `src/core/rbac.ts`), so deleting a row fails; it cannot detect a route that should call a guard but does not. Issue #172 corrected the benchmark path and added the MCP call site to the list. |
| Tested commit SHA | `d9aefe6f02fd46f439a7a20da0cb223689eef64e` is the tested code SHA (issue #172 matrix run, 98 files / 1443 tests). The final branch head `3e2f0ad` differs from it only in this evidence file (a docs-only delta), so no code under test changed. The earlier F0 baseline is `3c68c041cd5dbf7397b579c7a4eb7c1b330178fe`. |
| Environment / host | Issue #172 checkout, Node v24.22.3, npm 12.2.2; in-process Fastify injection and Vitest; no host deployment |
| Command or procedure | `npm test` (includes `tests/unit/rbac.test.ts`, `tests/api/gates.test.ts`, and `tests/api/human-authority-matrix.test.ts`); `npx vitest run tests/api/human-authority-matrix.test.ts`; inspection of `src/core/rbac.ts` and every gate route in `src/server/routes/work-items.ts`, `src/server/routes/v1/tasks.ts`, `src/server/routes/benchmarks.ts`, and `src/mcp/tools/tasks.ts` |
| Expected result | An agent or synthetic identity is rejected with `403 not_authorized` at every human-gate route even when its API key inherits an Admin or Factory-user role; a `VIEWER` is rejected at the role check; no guarded row mutates |
| Observed result | `canMerge` and `canApproveSpec` reject `isAgent` and `actorType === 'AGENT'` before the role check; the API tests receive `403` and assert the work item and pull request are unchanged; the E2E unauthenticated calls receive `401`. The route matrix receives `403 not_authorized` from every REST gate and a tool error `not_authorized` from the MCP gate for both an agent key and a live-mode synthetic identity, with the guarded rows unchanged; a real human at `VIEWER` is rejected at the factory-role check; and a real human at `FACTORY_USER` reaches each route's own validation and the human case asserts the resulting review status, question answer, cancellation state, and MCP task completion. |
| Status | Partial — named human reviewer sign-off missing |
| Evidence links / artifact IDs | [docs/HUMAN_AUTHORITY_MATRIX.md](HUMAN_AUTHORITY_MATRIX.md); `tests/api/human-authority-matrix.test.ts`; `tests/unit/rbac.test.ts`; `tests/api/gates.test.ts`; `tests/e2e/gates.spec.ts`; CI run [48944471851](https://github.com/tcyber925-del/factory-floor/actions/runs/48944471851) at `d9aefe6f02fd46f439a7a20da0cb223689eef64e`; earlier F0 CI run [48601930942](https://github.com/tcyber925-del/factory-floor/actions/runs/48601930942) at `3c68c041cd5dbf7397b579c7a4eb7c1b330178fe` |
| Independent reviewer | Unassigned. The F0 author measured the result. PR-04's criterion is human authority, so a Verified row needs a named human reviewer; until then this row stays Partial. |
| Known limitations / follow-up | The route-level alternate paths are enumerated in the matrix. A reviewer should extend the matrix for any human-gate route added later. No Verified claim is made until a named human reviewer signs off. |

## OpenHands live run reconciliation

F0 step 4: reconcile the 2026-12-09 record against current code. The record is
`docs/LIVE_MODE_ACCEPTANCE.md`.

| Field | Recorded value | F0 reconciliation |
|---|---|---|
| Repository | `https://github.com/tcyber925-del/pm-pilot-todo` | Reachable and unchanged as the target |
| Run | `b60acd4e-26ab-45da-b4bd-ffec6f3893ff` (`SUCCEEDED`, 2026-12-09T18:06:42Z–18:08:30Z) | Recorded; no re-run on `eae5535` |
| Conversation / sandbox | `2e325652498f4c02b51df4285b7fa259` / `4pZ0NJ7MUSXvprHSViYbP5` | Recorded |
| Branch | `factory/6ff57103-add-a-stats-subcommand-to-the-cli` | Recorded |
| Tested target commit | `b54457e1df52e0d5e0261aec2c6db3c1079cae9d` | Confirmed through the GitHub API; author date 2026-12-09T18:07:46Z. The merged head is `f2ddf4cc21d71abe34f3badbf9b97d8b44b1497a`; the tested commit is an ancestor of it (4 commits behind), not the final merged head. |
| Producing Factory Floor SHA | Not recorded | **Gap.** The 2026-12-08 record was based on `main` at `d8ed313c1f75651d8440808ec4edb99fdb4b8082`; the OpenHands fixes merged through PRs #148 and #149. The record cannot claim the current HEAD produced the run. |
| Pull request | #16, recorded as `OPEN`, `isDraft: false` | Created by an earlier harness attempt at 2026-12-09T17:41:08Z and non-draft at the time. The final recorded run at 18:06:42Z–18:08:30Z added commit `b54457e1` to that same PR; the PR creation time therefore precedes the recorded run window, and the final run did not create the PR. It was **merged 2026-12-10T06:13:08Z** at head `f2ddf4cc21d71abe34f3badbf9b97d8b44b1497a` and is now `closed`. The 2026-12-09 observation is historical, not current. |
| Artifacts | DIFF `art_01M9DZW7A94XWQNE2WRWPYC0HJ`; TEST_OUTPUT `art_01M9DZW7ABR6FX6E4EC9Y1T0P4`; LOG `art_01M9DZW7AEYNB10KCF809NTHBZ` | The 2026-12-09 TEST_OUTPUT artifact was written before the extraction fix and captured a later memory command; the record marks that artifact not evidence. This limitation applies only to the 2026-12-09 artifact, not to the 2026-12-13 TEST_OUTPUT. |
| Verification evidence | The conversation ran `python -m pytest -q` and reported `39 passed in 0.23s` | Re-run on 2026-12-13 at `b54457e1` by a separate conversation in the same OpenHands fleet: `39 passed in 0.23s` (repeat `39 passed in 0.20s`). This is not third-party corroboration and does not close the gap. See [docs/INDEPENDENT_VERIFICATION.md](INDEPENDENT_VERIFICATION.md). |
| Current code match | Nested discovery at `src/core/harness/live/openhands.ts` searches `/workspace/*/` and `/workspace/*/*/`; `observation.content` extraction and local PR adoption are present; `tests/unit/live-openhands.test.ts` covers the extractor | The three fixes described in the record are still in the tree. |
| Limitations | Only `openhands` has a recorded live run; the other four harnesses and the model-backed judge remain not exercised; forge PR opening by the server (`openForgePr`) was not exercised; the pull request was opened by an earlier harness attempt inside the sandbox, not by the final recorded run | Unchanged and still explicit |

Reconciliation note added to `docs/LIVE_MODE_ACCEPTANCE.md` on 2026-12-10: PR #16 is now merged,
and the producing Factory Floor SHA is not stated by the record.

## PR #153 on-demand check-run refresh

F0 step 5: verify the shipped implementation and how refreshed results enter release evidence.
Issue [#152](https://github.com/tcyber925-del/factory-floor/issues/152) is closed and
[PR #153](https://github.com/tcyber925-del/factory-floor/pull/153) is merged at
`a9f6bac2752e5753904067dfa9f7076ec3c391b1` (2026-12-10T12:10:06Z).

| Aspect | Observation |
|---|---|
| Entry point | `POST /api/app/work-items/:uid/pull-requests/:prUid/checks` in `src/server/routes/work-items.ts` |
| Orchestration | `refreshForgeChecks` in `src/core/pull-requests.ts` |
| Provider read | `fetchForgeChecks` in `src/core/live/forge.ts`; reads the PR head SHA and then the check runs for that commit |
| Gate | Requires live mode, a GitHub token, a `GITHUB` code forge, and an https GitHub clone URL; otherwise `409 integration_disabled` with no network call |
| Persistence | Replaces prior `github:` entries in `pull_requests.checks` and preserves local entries such as `forge`; the provider read happens before the write transaction, so a provider failure leaves the row unchanged |
| Audit | Writes one `pull_request.checks_refreshed` row with the PR id, number, and check count |
| Tests | `tests/unit/live-forge.test.ts` `describe('refreshForgeChecks')`; `tests/api/work-items.test.ts` checks endpoint tests for `401`, `403`, `404`, `409` (forge disabled / missing token), and the successful refresh plus audit row |
| Evidence integration | The refreshed checks are stored in the pull-request row and returned by the endpoint. They are not a background poller: no scheduler, timer, or worker path calls `refreshForgeChecks`. |
| Consumers | No UI, CLI, SDK, or OpenAPI entry for this endpoint was found. The OpenAPI document is hand-written and covers `/api/v1`; this route is `/api/app`. Release evidence must call the endpoint and capture the response. |
| Distinction | Local forge/test results keep their local names; GitHub check runs are prefixed `github:`. A refreshed GitHub result is not the same evidence as a local test run. |

Do not duplicate this feature, and do not claim automatic check refresh. The correct release
procedure is an authenticated on-demand call, then capture the returned `pullRequest.checks` and the
`pull_request.checks_refreshed` audit row.

## Deployment inspection

F0 step 6: inspect deployment-related files and configuration without changing anything. No host
was inspected; host inspection requires the Founder's explicit candidate-host authorization.

| Area | Observation | Evidence |
|---|---|---|
| Supported path | Source checkout, Node.js >= 24, `npm ci`, `npm run build`, then `npm start` with `PORT=3000`, `APP_URL` matching the origin, `DEMO_MODE=false`, `SESSION_SECRET` (>= 16 characters), and `FACTORY_SECRET_KEY`; set `LIVE_MODE=true` where live harness execution is intended. Following this path without `DEMO_MODE=false` and both secrets leaves demo mode on (the default), seeds demo data, and does not produce the private release. | `package.json` `engines` and scripts; `README.md` “Build and run”; `docs/agents/commands.md` “Production smoke”; `src/shared/config.ts` (`DEMO_MODE` default `true`, `LIVE_MODE` default `false`); `src/core/seed.ts` |
| Deployment artifacts | No `Dockerfile`, `docker-compose`, systemd unit, `Procfile`, `fly.toml`, `render.yaml`, Caddyfile, or nginx config exists in the repository | Repository tree inspection |
| Persistent data | `DATABASE_URL` defaults to `file:./data/factory.db`; `dataDir` is the database directory. Under it: `repos/` (git mirrors), `workspaces/<run-id>` (worktrees), `artifacts/<run-id>/` for artifacts at or above 256 KiB, and `definitions/<factory-uid>/` | `src/shared/config.ts` `resolveDataDir`; `src/core/workspaces.ts`; `src/core/artifacts.ts`; `src/core/seed.ts` |
| Secret material | Non-demo mode requires `DEMO_MODE=false`, `SESSION_SECRET` (>= 16 characters), and `FACTORY_SECRET_KEY`; factory secrets are AES-256-GCM encrypted at rest and decrypted with `FACTORY_SECRET_KEY`. Losing that key makes stored secrets unrecoverable. Set `LIVE_MODE=true` where live harness execution is intended; the default is `false`. Demo mode (the default) generates `data/demo-session-secret` and `data/demo-factory-secret` with mode `0600`. | `src/shared/config.ts`; `src/core/crypto.ts`; `src/core/secrets.ts` |
| Key dependencies | `better-sqlite3` native module (prebuild or Python/make/g++); Node.js >= 24; Chromium for the demo browser verifier; `bwrap` for live `run_command`; network access for live providers and the forge | `package.json`; `src/core/harness/demo/verify.ts`; `src/core/harness/live/tools.ts`; `docs/agents/commands.md` |
| Health check | `GET /api/health` returns `status`, `db`, `worker`, `scheduler`, `schedulerLastTickAt`, harness probes, and `time`; it returns `503` when `status` is `degraded`. `status` is `ok` only when the database probe succeeds and both loops are started and not stopping; it is `degraded` on a database error, a stopped or stopping worker, or a stopped scheduler. `worker` reports `stopped`, `stopping`, `idle`, or `running` for the worker loop; `stopping` means the interval is cleared but an aborted run is still unwinding, and `stopped` follows once it unwinds. `scheduler` reports the ticker state; because a tick is synchronous, HTTP callers see `idle`/`stopped` plus the `schedulerLastTickAt` timestamp of the last successful tick, while only in-process callers can observe `running`. The scheduler reports `stopped` immediately when its loop stops; the worker reports `stopping` until an aborted run unwinds, then `stopped`. | `src/server/routes/health.ts`; `src/core/orchestrator/worker.ts`; `src/core/scheduler.ts`; `tests/api/health.test.ts`; `tests/unit/worker.test.ts` |
| Ports and bind | Production `PORT` defaults to 3000, development to 3001; `HOST` defaults to `127.0.0.1`; `APP_URL` must match the served origin; `TRUST_PROXY` defaults to false | `src/shared/config.ts`; `docs/agents/commands.md` |
| Known unknowns | Host identity, OS, CPU/RAM/disk, firewall, Tailscale or other private access, reverse proxy/TLS, service supervision, `bwrap` presence, Chromium presence, backup tooling, restore target, and where `FACTORY_SECRET_KEY` is stored | Not inspected. Requires the Founder to authorize a candidate host for read-only inspection. |

Repository defaults are not evidence of host exposure. `HOST=127.0.0.1` is a default, not a
demonstration that the deployed instance is loopback-only.

Following the supported path without `DEMO_MODE=false`, `SESSION_SECRET`, and
`FACTORY_SECRET_KEY` produces demo mode, not the private release. `LIVE_MODE=true` is additionally
required for live harness execution.

## F2 — Security, authorization, and failure behavior (issue #158)

F2 ran focused negative tests plus one real-process persisted-output scan on Factory Floor
`dba87231465408f18fd646bfffa9e3c076c392f1` (2026-12-20, Node v24.22.3). The full record, with the
isolation limits stated precisely, is
[docs/evidence/f2-security/README.md](evidence/f2-security/README.md). Captured output:
[focused-suites.txt](evidence/f2-security/focused-suites.txt) and
[persisted-secret-scan.txt](evidence/f2-security/persisted-secret-scan.txt) with
[persisted-secret-scan.json](evidence/f2-security/persisted-secret-scan.json).

| F2 area | Procedure | Observed result | Criterion |
|---|---|---|---|
| Human-only spec approval and PR merge, including agent, synthetic, inherited-role, and alternate REST/MCP paths | `npx vitest run tests/api/human-authority-matrix.test.ts tests/api/gates.test.ts tests/unit/rbac.test.ts` | 87 tests passed; agents and synthetics get `403`/`not_authorized` at every enumerated gate with no guarded row mutated; `VIEWER` fails the role check; a real human at `FACTORY_USER` succeeds | PR-04 stays Partial: a named human reviewer has not signed off |
| Workspace, repository, and command boundaries; hostile repository content | `npx vitest run tests/unit/live-tools.test.ts tests/unit/git-workspace.test.ts` | 68 tests passed: traversal, absolute outside paths, `.git` internals, symlink escapes, poisoned `.git`, rewritten `commondir`, sibling worktree gitdir, rewritten HEAD, command timeout, abort, environment allowlist, disabled commands, and fail-closed without `bwrap`. Plan step 3's governing-instruction and approval-bypass outcomes are inspection-only; the record says so | PR-05 stays Partial: `bwrap` is absent, so no command ran in a real sandbox |
| Secret redaction in process and in persisted outputs | The redaction/secrets/outbox suites, then a real server process with a file database, a sentinel secret through the API, and a scan of every persisted file | 38 tests passed; 164 persisted files scanned with 0 sentinel matches and 0 tracked-file matches; `integrity_check` ok; audit rows hold `{name, scope}` only; the validation error and the `VIEWER` refusal do not echo the value | PR-06 stays Partial: demo mode, one loopback process, no release host |
| Failure consistency: cancellation, timeout, retry, duplicate, unavailable harness, failed VERIFY, restart | `npx vitest run tests/unit/worker.test.ts tests/unit/runs-queue.test.ts tests/unit/lifecycle.test.ts` plus `tests/api/restart-recovery.test.ts` in the webhook run | 91 + 90 tests passed; every tested failure ends in a visible non-success state with one audit/event record; the restart test recovers a stale run across two real child processes without duplicating the audit row, event, or attention item | PR-07 stays Partial: a local child-process restart is not a host or supervisor restart |
| Webhook verification and deduplication; outbound allowlist | `npx vitest run tests/unit/webhook-auth.test.ts tests/unit/webhook-delivery.test.ts tests/api/webhook-endpoints.test.ts tests/api/webhooks.test.ts tests/api/restart-recovery.test.ts` | 90 tests passed: per-scheme raw-byte signature checks, stale-timestamp rejection, timing-safe compare, idempotent duplicate delivery, a rejected delivery cannot claim an accepted id, and the endpoint token is never stored in plaintext. No outbound destination allowlist exists; senders use fixed provider base URLs and are `LIVE_MODE`-gated | PR-05/PR-06 disclose the outbound limitation; no criterion moves |

No release-blocking defect was found in the areas exercised. The record does not claim container
or kernel isolation, a real `bwrap` run, a real provider webhook delivery, or a release-host
observation, and it does not move PR-04, PR-05, PR-06, or PR-07 past Partial. PR-08 is untouched.

## Known-gap register

F0 step 7: prioritized gaps, each mapped to a criterion and a phase or a Founder decision.

| ID | Gap | Severity | Criterion | Evidence | Proposed phase / decision |
|---|---|---|---|---|---|
| G-01 | No candidate host authorized or inspected, so private network exposure is unknown | Critical | PR-08 | No host observation; only repository defaults | F3; **Founder decision** on candidate host and read-only authorization |
| G-02 | No host backup or restore exercise; artifacts, repositories, workspaces, definitions, and the secret key have no tested restore path | High | PR-09 | Issue #178 added a tested SQLite-only backup/restore tool (`src/cli/db-backup.ts`, `tests/unit/db-backup.test.ts`, [docs/OPERATOR_BACKUP_RESTORE.md](OPERATOR_BACKUP_RESTORE.md)); no host run or `/api/health` smoke test exists | F3 |
| G-03 | Closed: a separate OpenHands conversation re-ran the recorded `pm-pilot-todo` diff at `b54457e1` (`39 passed in 0.23s`; repeat `39 passed in 0.20s`) and ran the demo verifier `BLOCKED` and unavailable-harness negative cases on `22f3f61`; same OpenHands fleet, not a third party. Issue #184 added `.github/workflows/external-verification.yml`; its earlier retained [run 49108875239](https://github.com/tcyber925-del/factory-floor/actions/runs/49108875239) failed at the anonymous clone because the target is private, and that run stays as history. Issue #192 added the read-only `TARGET_REPO_TOKEN` path, and [run 49259428085](https://github.com/tcyber925-del/factory-floor/actions/runs/49259428085) succeeds and retains the passing log (`39 passed in 0.23s`), committed under `docs/evidence/live-186/external-verification-49259428085/`. This independently produced and retained GitHub Actions artifact satisfies the first branch of the matrix rule, so PR-03 is Verified via that artifact (not tamper-evident; the target shares the runner's trust); a named-human or third-party check is optional corroboration, not a blocker | — | PR-03 | [docs/INDEPENDENT_VERIFICATION.md](INDEPENDENT_VERIFICATION.md); `.github/workflows/external-verification.yml`; `tests/unit/external-verification-workflow.test.ts`; `docs/evidence/live-186/external-verification-49259428085.json`; `tests/unit/demo-harness.test.ts`; `tests/unit/worker.test.ts` | None. `openhands` live runtime is now recorded under PR-02; the other four harnesses and the judge remain unproven |
| G-04 | No host-level evidence that `bwrap` is installed and actually contains commands; the F0 and F2 environments lack it | High | PR-05 | `tests/unit/live-tools.test.ts` fake-bwrap and fail-closed tests; `which bwrap` absent at F0 and again at F2 (`dba8723`); [F2 record](evidence/f2-security/README.md) | F3 |
| G-05 | No upgrade, rollback, restart, or service-supervision exercise; runbook drafted, no host exercise | High | PR-10 | [docs/OPERATOR_RUNBOOK.md](OPERATOR_RUNBOOK.md) (host-agnostic draft); no host run or service-supervision observation | F3 |
| G-06 | Closed in F2: `/api/health` now reads the worker and scheduler state (`stopped`, `stopping`, `idle`, `running`) instead of hardcoding `'idle'`; its top-level `status` and `503` derive from the database and both loop states, it also exposes `schedulerLastTickAt`, and both loops reset to `stopped` when stopped | — | PR-10 | `src/core/orchestrator/worker.ts`; `src/core/scheduler.ts`; `src/server/routes/health.ts`; `tests/unit/worker.test.ts`; `tests/unit/scheduler.test.ts`; `tests/api/health.test.ts` | None |
| G-07 | Closed in F1 (issue #186): the 2026-12-13 run records Factory Floor `c1716e8`, target base `0d409f3`, run `1f64430a-20d8-47f5-bd4e-eb3e314246e7`, conversation `52a95a30c02d4ef783f415437f5618eb`, and [PR #21](https://github.com/tcyber925-del/pm-pilot-todo/pull/21), open and unmerged | — | PR-02 | `docs/LIVE_MODE_ACCEPTANCE.md`; `docs/evidence/live-186/` | None |
| G-08 | Only `openhands` has a recorded live run; the other four harnesses and the model-backed judge are not exercised | Medium | PR-01/PR-02 | `docs/LIVE_MODE_ACCEPTANCE.md` “Recorded runs per live harness” and “Judge” | F1 if they are in release scope; otherwise Founder decision to exclude |
| G-09 | Closed in F0: the live acceptance record's PR #16 state was annotated with the 2026-12-10 merge at head `f2ddf4cc`; no open action remains | — | PR-01 | `docs/LIVE_MODE_ACCEPTANCE.md`; GitHub API for `tcyber925-del/pm-pilot-todo` PR #16 | None |
| G-10 | Closed in F4: the README audit sentence now states the primary rule and the narrow derived-projection carve-out, links [docs/agents/domain-invariants.md](agents/domain-invariants.md), and is guarded by `tests/unit/docs-consistency.test.ts`; PR-01 stays Partial | — | PR-01 | `README.md`; `docs/agents/domain-invariants.md`; `tests/unit/docs-consistency.test.ts` | None |
| G-11 | Check-run refresh is on-demand only; no UI, CLI, SDK, OpenAPI, or background-poller path exists | Low | PR-02/PR-03/PR-11 | `src/core/pull-requests.ts`; `src/server/routes/work-items.ts`; repository-wide search | F4 evidence procedure; do not add a poller in this release |
| G-12 | No external reviewer has signed off on the PR-04 evidence | Medium | PR-04 | This matrix's PR-04 record; the F2 record leaves every row's reviewer unassigned | F4; assign an independent reviewer |
| G-13 | No outbound destination allowlist exists; live senders target fixed provider base URLs and are gated only by `LIVE_MODE` | Low | PR-05/PR-06 | `src/core/live/senders.ts`; `src/core/live/forge.ts`; `src/core/live/judge.ts`; [F2 record](evidence/f2-security/README.md) | F4 disclose as a limitation; adding an allowlist is approval-tier and not in this release's scope |
| G-14 | PR-05 and PR-06 have no release-host observation; F2 measured in-process suites and one loopback process | High | PR-05/PR-06 | [F2 record](evidence/f2-security/README.md); `persisted-secret-scan.json` | F3, on the authorized host |

## Weakest gate and release blockers

F0 step 8: assess the five gates named by the issue.

| Gate | Evidence shape | Assessment |
|---|---|---|
| Intake | Webhook raw-byte auth, provider normalizers, deduplication, and retention are covered by `tests/unit/webhook-auth.test.ts`, `tests/unit/webhook-delivery.test.ts`, `tests/unit/intake.test.ts`, and `tests/api/webhook-endpoints.test.ts`; provider adapters are simulated | Moderate: strong local coverage, but no real provider delivery |
| Isolation | Path traversal, symlinks, `.git` poisoning, worktree escapes, environment allowlist, timeout, abort, and bwrap fail-closed are covered by `tests/unit/live-tools.test.ts`; `bwrap` was absent, so no real sandbox execution | Moderate: strong unit evidence, no host exercise |
| Tools and context | Fourteen tools, 40-step/15-minute loop, 10-minute command cap, redaction, and artifact limits are covered by `tests/unit/live-tools.test.ts`, `tests/unit/live-redaction.test.ts`, and `tests/unit/worker.test.ts` | Moderate to strong: bounded and tested, but no live provider run |
| Verification | The browser verifier is demo-only and `VERIFY` is not a default agent; a separate OpenHands conversation re-ran the recorded diff (`39 passed`) and exercised the `BLOCKED` and unavailable-harness negative cases on `22f3f61` ([record](INDEPENDENT_VERIFICATION.md)); same fleet, not a third party; a manual external-verification workflow now has a successful retained [run 49259428085](https://github.com/tcyber925-del/factory-floor/actions/runs/49259428085) with the passing log committed under `docs/evidence/live-186/external-verification-49259428085/`; PR-03 is Verified via that independently produced and retained artifact (not tamper-evident; the target shares the runner's trust), and a named-human check is optional corroboration, not a blocker; the `openhands` harness has a live runtime run on the release candidate, and PR-02's named-human check is retained but not independently distinguishable, but the other four harnesses do not have a run | **Weakest**: the code tests and the re-runs are direct, and PR-03 is Verified by the retained GitHub Actions artifact; only one harness has a live runtime run |
| Merge and review | Agent merge/approve rejection is enforced in `src/core/rbac.ts` and tested at unit, API, and E2E level with state-mutation assertions | Strongest |

**Weakest gate: verification.** The repository can prove that the demo verifier refuses to report a
pass it did not observe, and that an unavailable harness fails a run. A separate OpenHands
conversation also reproduced the recorded diff's `39 passed`, but it is the same fleet, not a third
party. Issue #184 added a manual external-verification workflow; after issue #192 added the read-only
credential path, [run 49259428085](https://github.com/tcyber925-del/factory-floor/actions/runs/49259428085)
succeeds and retains the passing log, committed under `docs/evidence/live-186/external-verification-49259428085/`.
The earlier run 49108875239 remains as history: it failed at the anonymous clone because the target
was private. The retained GitHub Actions artifact is independently produced and retained, so PR-03 is
Verified; a named-human check is optional corroboration. The
release-candidate run is
recorded for PR-02, with retained diff, harness test output, run events, and audit rows
(`docs/evidence/live-186/`). The run evidence alone was produced by the same worker, and the
repository owner posted an inspection comment on target PR #21 on 2026-12-13: "Inspected;
acceptable as PR-02 evidence at target commit a9fe7733."
([comment 7679793667](https://github.com/tcyber925-del/pm-pilot-todo/pull/21#issuecomment-7679793667)),
retained as [pr21-owner-inspection.json](evidence/live-186/pr21-owner-inspection.json). The same
account operates this agent, so the check is not independently distinguishable and PR-02 remains
Partial; a third-party or human-distinguishable check is the remaining gap. A separate local full-suite run
by the same worker corroborates the harness test output but is not independent verification, and the
target PR check surface is only partly readable. That evidence does not make PR-02 independent, and
it does not exercise a real provider intake delivery, a host `bwrap` sandbox, or the other four
harnesses. `openhands` live runtime is now recorded under PR-02; the other four harnesses and the
judge remain unproven.

**Release blockers named by the spec:** PR-04 (human authority), PR-06 (secret handling), and PR-08
(private network boundary). PR-04 is Partial until a named human reviewer signs off; its
code/test evidence is strong, but the matrix does not claim Verified without that sign-off. PR-06 is
Partial and has no host-level inspection. PR-08 is Unverified and cannot be waived by an agent or by
green general-purpose CI. PR-09 and PR-10 remain required for a release decision even though the
spec's hard-blocker list names PR-04, PR-06, and PR-08.

## Open questions

1. Which candidate host, if any, will the Founder authorize for read-only inspection?
2. Is the first release scoped to `openhands` only, with the other four harnesses and the live judge
   explicitly excluded, or must they be exercised before Go/No-Go?
3. Who is the independent reviewer for the PR-04 evidence and the final matrix?
4. Where will `FACTORY_SECRET_KEY` be stored, and who owns the restore procedure and rollback
   trigger?

## Assumptions

- `main` at `eae5535` is the baseline for F0. A later commit needs a new baseline record. The F1
  release candidate for PR-02 is `c1716e8872bd5f0f13a3af8f770b1e0e7e2f851b`; its run is recorded in
  `docs/LIVE_MODE_ACCEPTANCE.md` and `docs/evidence/live-186/`.
- A missing observation is Unverified or Not exercised, never an inferred pass.
- No implementation issue is authorized by F0 alone.
- Host inspection and mutation require a separate, explicit Founder authorization.

## Consistency check

- **Checked against:** `README.md`; `docs/FEATURE_MATRIX.md`; `docs/agents/status.md`;
  `docs/agents/commands.md`; `docs/agents/domain-invariants.md`; `docs/LIVE_MODE_ACCEPTANCE.md`;
  `docs/INDEPENDENT_VERIFICATION.md`;
  `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md`;
  `docs/superpowers/specs/2026-12-05-live-mode-design.md`;
  `docs/superpowers/specs/2026-12-10-private-release-readiness.md`;
  `docs/superpowers/plans/2026-12-10-private-release-readiness.md`; issue #152 and PR #153;
  `docs/evidence/f2-security/README.md` and its captured output (F2, issue #158).
- **Conflicts:** The live acceptance record's PR #16 state was reconciled with the 2026-12-10 merge;
  no open conflict remains for it. The README audit sentence's derived-projection omission was
  corrected in F4 and is guarded by `tests/unit/docs-consistency.test.ts`. No conflict was found
  that requires an application-code change.
- **Affected:** This matrix, `docs/INDEPENDENT_VERIFICATION.md` (pre-F4 evidence and the issue #184
  external-verification workflow and retained run), `.github/workflows/external-verification.yml`,
  `tests/unit/external-verification-workflow.test.ts`, `docs/HUMAN_AUTHORITY_MATRIX.md`, `README.md`,
  `tests/unit/docs-consistency.test.ts` (F4 wording correction), and a dated reconciliation note in
  `docs/LIVE_MODE_ACCEPTANCE.md`. The issue #186 update adds the PR-02 row, closes G-07, and records
  the 2026-12-13 run in `docs/LIVE_MODE_ACCEPTANCE.md` with evidence under
  `docs/evidence/live-186/`. No Factory Floor application code, host, network, secret, or production
  configuration was changed; the run used `c1716e8` unmodified, and the workflow held no target
  credential at that time (issue #192 later adds an optional read-only `TARGET_REPO_TOKEN` path). The
  issue #190 update keeps PR-02 Partial, retains the owner inspection
  comment, and adds the PR-02 evidence record; no target pull request was merged. The issue #194
  update records the successful external-verification run 49259428085, commits its log and
  `pip freeze` under `docs/evidence/live-186/external-verification-49259428085/`, and moves PR-03 to
  Verified because the retained GitHub Actions artifact satisfies the first branch of the matrix
  rule; a named-human check is optional corroboration. The issue #158 F2 update adds
  `docs/evidence/f2-security/` (the record, the focused-suite output, and the persisted-output
  secret scan), re-runs the PR-04 through PR-07 focused suites at `dba8723`, adds G-13 and G-14,
  and moves no criterion past Partial. No application code, host, network, secret, or production
  configuration was changed; the scan used a throwaway data directory and a non-production
  sentinel.
- **Not checked:** Candidate-host resources and exposure, backup/restore, `bwrap` and Chromium on a
  host, real provider delivery, and a fresh live run on `eae5535`. The 2026-12-13 run covers
  `c1716e8` for PR-02 only. F2 covers `dba8723` in-process plus one loopback process; it does not
  observe a release host, a real `bwrap` sandbox, or a real provider webhook delivery.
