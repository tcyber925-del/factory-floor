# Private Release Readiness — Evidence Matrix

**Status:** F0 baseline reconciled; F1a live verification **blocked by #164** (synthetic-human bypass); provisional, not a release verdict

**Date prepared:** 2026-12-10; F1a record added 2026-12-11

**F0 issue:** [#156](https://github.com/tcyber925-del/factory-floor/issues/156)

**F1a issue:** [#162](https://github.com/tcyber925-del/factory-floor/issues/162) (tracker
[#157](https://github.com/tcyber925-del/factory-floor/issues/157))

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

Each criterion below carries exactly one status from this list.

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

## Document reconciliation

F0 step 2: reconcile the front-door and design documents against current code and tests.

| Document | Claim checked | Finding | F0 action |
|---|---|---|---|
| `README.md` | Quickstart, build/start, ports, live-mode gating, verification, worktree layout | Matches `package.json`, `src/shared/config.ts`, `src/core/harness/demo/index.ts`, and `docs/agents/commands.md`. One wording limit: “every mutation writes an audit row” omits the documented derived-projection carve-out. | Recorded as a low-severity wording gap. No code change. |
| `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` | §10.3 tool limits and environment, §17 human authority and secrets, §21 failure cases, §24 install checklist | Implemented seams are present: 40-step/15-minute loop and 10-minute command cap in `src/core/harness/live/tools.ts`; agent merge/approve rejection in `src/core/rbac.ts`; timeout, cancellation, stale-run, and duplicate handling in `src/core/orchestrator` and `src/core/runs.ts`; health route and production start script. No contradiction found that requires code change. | Used as the reference for the criteria below. |
| `docs/FEATURE_MATRIX.md` | Implemented/Partial/Simulated/Out-of-scope rows | Status definitions are explicit, every `Where` path exists, and the Partial/Simulated rows state their limits. “PR checks” cites `src/core/live/forge.ts` for the provider read; the refresh orchestration lives in `src/core/pull-requests.ts` and the route in `src/server/routes/work-items.ts`. The row is not false, but it does not name the on-demand entrypoint. | Recorded. The matrix is not a substitute for PR-02, PR-08, PR-09, or PR-10 proof. |
| `docs/superpowers/specs/2026-12-05-live-mode-design.md` | D1–D8: opt-in switch, no demo fallback, bounded tools, scrubbed environment, redaction, mandatory artifacts, no network in a write transaction | Matches the current implementation. `LIVE_MODE` gates `getHarness`, the judge, forge PRs, and outbound sends; the tool loop enforces the spec limits; the child environment is an allowlist. | Used as the reference for live-mode claims. |
| `docs/LIVE_MODE_ACCEPTANCE.md` | 2026-12-09 OpenHands run, other harnesses, judge, outbound, forge, gates | Run identifiers and artifacts are present and still inspectable. The record's “PR #16 is open” observation was true on 2026-12-09 but is now stale: PR #16 was merged on 2026-12-10T06:13:08Z. The record does not state which Factory Floor commit the producing instance ran. The TEST_OUTPUT artifact is explicitly not evidence. | Annotated the record with the 2026-12-10 reconciliation. See “OpenHands live run reconciliation”. |
| `docs/superpowers/specs/2026-12-10-private-release-readiness.md` | PR-01–PR-11 and the release decision rule | Criteria and vocabulary match this matrix. PR-04, PR-06, and PR-08 are named release blockers. | No change required. |
| `docs/PRIVATE_RELEASE_EVIDENCE.md` | Initial inventory | Replaced by this F0-reconciled inventory. | This file. |

No document claim was found that requires an application-code change. The material gaps are missing
host, recovery, and live-verification evidence, not false code claims.

## Release criteria inventory

F0 step 3: one canonical status per criterion. Paths are repository-relative unless linked.

F0 is status-only. The table records a status, the inspectable evidence, and the unproven part for
each criterion; it does not carry the full per-criterion record (tested commit, command or procedure,
observed result, evidence link, independent reviewer). No criterion is Verified. F1–F4 must fill
those fields for a criterion before its status moves to Verified; the PR-04 record below shows the
required shape.

| Criterion | Status | Inspectable evidence | What remains unproven |
|---|---|---|---|
| PR-01 Capability truth | **Partial** | `README.md`; `docs/FEATURE_MATRIX.md`; `docs/agents/status.md`; `docs/LIVE_MODE_ACCEPTANCE.md`; `docs/superpowers/specs/2026-12-05-live-mode-design.md`; `tests/unit/feature-matrix.test.ts`; `tests/unit/docs-consistency.test.ts`; `tests/unit/live-mode-acceptance.test.ts` | The README audit sentence omits the derived-projection carve-out. |
| PR-02 End-to-end OpenHands run | **Partial** | `docs/LIVE_MODE_ACCEPTANCE.md` “OpenHands live run (2026-12-09)”; run `b60acd4e-26ab-45da-b4bd-ffec6f3893ff`; conversation `2e325652498f4c02b51df4285b7fa259`; target commit [`b54457e1`](https://github.com/tcyber925-del/pm-pilot-todo/commit/b54457e1df52e0d5e0261aec2c6db3c1079cae9d) (an ancestor of the merged head `f2ddf4cc`); [PR #16](https://github.com/tcyber925-del/pm-pilot-todo/pull/16). F1a adds a fresh run on `3233ceb` (the F1a release candidate; SPEC and IMPLEMENT live, TRIAGE and REVIEW demo): IMPLEMENT run `e6c03a6a-1aec-4d7d-b44b-fa3110962ec3`, conversation `243521ff7d7b4f22b880760d81a84e2d`, target commit `0de1785`, [PR #20](https://github.com/tcyber925-del/pm-pilot-todo/pull/20); see “F1a live verification record”. | The 2026-12-09 record still lacks a producing SHA. F1a is one run: the target base `0d409f3` was broken (baseline exception), the PR is unmerged, and the F0 baseline `eae5535` is superseded for this record. The F1a SPEC approval was agent-issued through a synthetic HUMAN fixture and the run never received actual human review, so F1a is not compliant end-to-end evidence for PR-02's human-review part. F1a is blocked by [#164](https://github.com/tcyber925-del/factory-floor/issues/164). No named independent reviewer has signed off, so the row stays Partial. |
| PR-03 Independent verification | **Partial** | `src/core/harness/demo/verify.ts`; `tests/unit/demo-harness.test.ts` (“verify reports BLOCKED when no start command is documented, never a pass”, “verify reports BLOCKED when no real Playwright drive can run”, and the Chromium-gated “verify reports SUCCEEDED only after a real Playwright drive”); `tests/unit/worker.test.ts` (“an unavailable live harness fails with an error event…”, “fails a run when a real live harness lacks its credential”); `tests/unit/live-redaction.test.ts`. F1a adds an operator re-run (agent-authored, fresh clone) of the target's own tests on the PR head (`57 passed in 0.37s`) and a matching diff hash; see “F1a live verification record”. | The browser verifier is a demo-harness stage (`src/core/harness/demo/index.ts` maps `VERIFY` to `verify`). Default agents exclude `VERIFY` (`src/core/defaults.ts`). F1a's re-run is agent-authored, not an independent party, and no PR-03 failed, missing, or unavailable verification case is recorded. No named independent reviewer has signed off. |
| PR-04 Human authority | **Partial** | `src/core/rbac.ts` `canMerge`/`canApproveSpec`/`assertHumanActor`; `tests/unit/rbac.test.ts` “never allows agents to merge or approve specs”; `tests/api/gates.test.ts` “rejects an agent key approving a spec, and mutates nothing”, “rejects an agent key merging a pull request, and mutates nothing”, “rejects an agent key answering a gate question”, “rejects an agent key cancelling a work item”; `tests/e2e/gates.spec.ts` unauthenticated merge/approve `401` | A named independent reviewer has not signed off, so the row cannot be Verified under the matrix vocabulary. F1a enumerated and exploited an alternate path: a seeded `is_agent=0` fixture satisfies the human-only gate (G-13). A code/test fix ([#164](https://github.com/tcyber925-del/factory-floor/issues/164)) is required before release. |
| PR-05 Isolation and untrusted input | **Partial** | `src/core/harness/live/tools.ts` (40-step/15-minute loop, 10-minute command cap, environment allowlist, `bwrap` fail-closed); `tests/unit/live-tools.test.ts` (path traversal, absolute paths outside the workspace, `.git` internals, symlink escapes, poisoned `.git`, rewritten worktree `commondir`, sibling-secret read, command timeout, abort, `ALLOW_AGENT_COMMANDS`, bwrap argv, fail-closed without bwrap); `tests/unit/git-workspace.test.ts` | `bwrap` is not installed in the F0 environment, so no command actually ran inside the sandbox; the suite uses a fake `bwrap` binary and the test-only `none` seam. No hostile-repository end-to-end run on the target host. The limit is documented: without `bwrap`, `run_command` fails closed rather than running unsandboxed. |
| PR-06 Secrets and audit | **Partial** | `src/core/crypto.ts` (AES-256-GCM); `src/core/secrets.ts`; `src/shared/config.ts` `SECRET_FIELDS`; `tests/unit/secrets.test.ts`; `tests/api/secrets.test.ts`; `tests/unit/live-redaction.test.ts` (“persists a redacted provider error body and keeps every key out of the run record”, “redacts a decrypted agent secret echoed in a verdict before it is persisted”, “redacts a provider error body before throwing an AppError”, “fails closed when the run agent secret cannot be decrypted for redaction”); `tests/unit/worker.test.ts` “never leaks secret plaintext into run events, artifacts, audit rows, or SSE”; `tests/unit/outbox.test.ts`. F1a's `docs/evidence/f1a/scan.py` scans the live SQLite text columns (44 tables, including inline artifacts and thrown-error run events), no on-disk artifact directory (all artifacts are inline), the changed target files, and the server log (stdout and stderr) for every secret set for the run (five; the rest of `SECRET_FIELDS` were unset) and finds 0 occurrences; see “F1a live verification record”. | The F1a scan covers a disposable local SQLite file, no on-disk artifact directory (all artifacts are inline), the changed target files, and the server log (stdout and stderr), not a release host; no on-disk artifact exists, so the ≥256 KiB case is not covered. It reads live rows through SQLite (including committed WAL frames), not raw DB pages or freelist content, and it does not capture HTTP response payloads. The raw DB and log are not preserved. No named reviewer has signed off. |
| PR-07 Failure consistency | **Partial** | `tests/unit/runs-queue.test.ts` (stale `INPROGRESS` recovery, monotonic run events and duplicate rejection, cancelled/interrupted hand-back, terminal-run resurrection, timeout stamp, failed `VERIFY`); `tests/unit/worker.test.ts` (harness failure, unavailable harness, cancellation before and during execution, interrupt cleanup); `tests/unit/webhook-delivery.test.ts` (deduplication); `tests/unit/lifecycle.test.ts` (cancellation and terminal transitions). F1a records an unavailable-harness run (`35792d10…`) that stays `FAILED` with no artifact, commit, or PR; see “F1a live verification record”. | F1a adds one unavailable-harness case on a disposable server. No process-restart exercise on a real host, no provider-timeout case, and no duplicate live webhook delivery against a running server. No named reviewer has signed off. |
| PR-08 Private network boundary | **Unverified** | Repository defaults only: `src/shared/config.ts` (`HOST` default `127.0.0.1`, `PORT` 3000 production / 3001 development, `TRUST_PROXY` false); `README.md` and `docs/agents/commands.md` bind/exposure notes | No authorized host, bind-address, firewall, reverse-proxy, Tailscale, or public-reachability observation exists. Repository defaults are not evidence of host exposure. **Release blocker.** |
| PR-09 Persistent storage and recovery | **Unverified** | `src/shared/config.ts` (`DATABASE_URL`, `resolveDataDir`); `src/core/seed.ts`; `src/core/workspaces.ts`; `src/core/artifacts.ts`; deployment inspection identifies `data/factory.db`, `data/repos/`, `data/workspaces/`, `data/artifacts/`, `data/definitions/`, demo secret files, and the `FACTORY_SECRET_KEY` dependency | No backup procedure, restore target, SQLite integrity check, or post-restore smoke test. A backup file without a tested restore does not pass. |
| PR-10 Operability and rollback | **Partial** | `package.json` `build`/`start`; `README.md` build-and-run; `docs/agents/commands.md` production smoke; `src/server/routes/health.ts` `/api/health`; `docs/PHASE_6_ACCEPTANCE.md` records a production smoke | No selected deployment host or service supervisor; no restart, upgrade, or rollback exercise; no operator runbook. `/api/health` reports `worker` and `scheduler` as hardcoded `'idle'`, so it is not a real liveness signal for those components. |
| PR-11 Release evidence and decision | **Unverified** | [This matrix](PRIVATE_RELEASE_EVIDENCE.md) and the [plan](superpowers/plans/2026-12-10-private-release-readiness.md) | Criteria PR-01–PR-10 are not all passing, no rollback trigger or recovery owner is assigned, and no Founder decision is recorded. |

## PR-04 evidence record

No criterion is claimed Verified. PR-04 has the strongest happy-path evidence, but G-13
([#164](https://github.com/tcyber925-del/factory-floor/issues/164)) shows the same
`isAgent`/`actorType` + role check accepts a seeded non-agent fixture (and `canMerge` shares it), so
the matrix does not claim Verified until a named independent reviewer signs off and #164 lands; its
status stays Partial. The record fields are filled in here so the reviewer can check them.

| Field | Value |
|---|---|
| Criterion | PR-04 — Human authority |
| Tested commit SHA | `3c68c041cd5dbf7397b579c7a4eb7c1b330178fe` (full test run); the source code is unchanged from `eae5535` |
| Environment / host | F0 checkout, Node v24.22.3, npm 12.2.2; in-process Fastify injection and Vitest; no host deployment |
| Command or procedure | `npm test` (includes `tests/unit/rbac.test.ts` and `tests/api/gates.test.ts`); inspection of `src/core/rbac.ts` and every gate route in `src/server/routes/work-items.ts` |
| Expected result | An agent identity is rejected with `403` for spec approval and PR merge even when its API key inherits an Admin or Factory-user role; no state mutates |
| Observed result | `canMerge` and `canApproveSpec` reject `isAgent` and `actorType === 'AGENT'` before the role check; the API tests receive `403` and assert the work item and pull request are unchanged; the E2E unauthenticated calls receive `401` |
| Status | Partial — reviewer sign-off missing |
| Evidence links / artifact IDs | `tests/unit/rbac.test.ts`; `tests/api/gates.test.ts`; `tests/e2e/gates.spec.ts`; CI run [48601930942](https://github.com/tcyber925-del/factory-floor/actions/runs/48601930942) at `3c68c041cd5dbf7397b579c7a4eb7c1b330178fe`; the source code is unchanged from `eae5535` |
| Independent reviewer | Unassigned. The F0 author measured the result. Under the matrix vocabulary, a Verified row needs a named reviewer; until then this row stays Partial. |
| Known limitations / follow-up | The tests cover agent API-key inheritance and factory-role precedence. A reviewer should enumerate any other authorization path added later; F1a found one such path (G-13, [#164](https://github.com/tcyber925-del/factory-floor/issues/164)). No Verified claim is made until a named reviewer signs off. |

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
| Artifacts | DIFF `art_01M9DZW7A94XWQNE2WRWPYC0HJ`; TEST_OUTPUT `art_01M9DZW7ABR6FX6E4EC9Y1T0P4`; LOG `art_01M9DZW7AEYNB10KCF809NTHBZ` | The TEST_OUTPUT artifact was written before the extraction fix and captured a later memory command; the record already marks it not evidence. |
| Verification evidence | The conversation ran `python -m pytest -q` and reported `39 passed in 0.23s` | Self-reported by the producing agent. Factory Floor did not independently re-run the tests on the diff. This is the PR-03 gap. |
| Current code match | Nested discovery at `src/core/harness/live/openhands.ts` searches `/workspace/*/` and `/workspace/*/*/`; `observation.content` extraction and local PR adoption are present; `tests/unit/live-openhands.test.ts` covers the extractor | The three fixes described in the record are still in the tree. |
| Limitations | Only `openhands` has a recorded live run; the other four harnesses and the model-backed judge remain not exercised; forge PR opening by the server (`openForgePr`) was not exercised; the pull request was opened by an earlier harness attempt inside the sandbox, not by the final recorded run | Unchanged and still explicit |

Reconciliation note added to `docs/LIVE_MODE_ACCEPTANCE.md` on 2026-12-10: PR #16 is now merged,
and the producing Factory Floor SHA is not stated by the record.

## F1a live verification record (2026-12-11)

F1a issue: [#162](https://github.com/tcyber925-del/factory-floor/issues/162) under tracker
[#157](https://github.com/tcyber925-del/factory-floor/issues/157). This is one controlled live run
**attempt** plus one negative path, not a release verdict. **F1a is blocked by
[#164](https://github.com/tcyber925-del/factory-floor/issues/164)**: the run's SPEC approval was
agent-issued through a synthetic HUMAN fixture, so the `IMPLEMENT → REVIEW` lifecycle was enabled by
an authorization bypass. The run is retained only as an attempt, not as F1 pass evidence. The
PR-02/PR-03/PR-04/PR-06/PR-07 rows stay **Partial**. A redacted bundle is in
`docs/evidence/f1a/`.

### Compliance finding

The SPEC approval was issued by the agent operator through a seeded HUMAN-type fixture
(`usr_live162`, `is_agent=0`). That is an agent approving a spec on a human's behalf, which
`AGENTS.md` and the private-release spec forbid. The bypass is not only a documentation issue:
`assertCanApproveSpec`/`canApproveSpec` in `src/core/rbac.ts` reject agent identities and require a
`FACTORY_USER` role, but a seeded `is_agent=0` fixture with that role satisfies the spec-approval
gate (the bundle's `factory_members`/`team_memberships` rows show `usr_live162` as `ADMIN`, which
satisfies the role); the check does not distinguish synthetic/seed users from real humans.
`assertHumanActor`, which guards gate questions and cancellation, has the same
`isAgent`/`actorType`-only flaw. The whole `SPEC approved → IMPLEMENT → REVIEW` lifecycle in this
run was enabled by that bypass.
**F1a is blocked by
[#164](https://github.com/tcyber925-del/factory-floor/issues/164), which tracks the code/test fix;
this docs-only PR does not fix it.** The run is retained only as an attempt, not as F1 pass
evidence: it does not advance PR-02's human-review claim or PR-04, and a retained audit row must not
be read as real human approval. The live `openhands` IMPLEMENT run, its diff and PR #20, the operator
re-run, and the PR-07 unavailable-harness case remain useful harness/forge/failure observations, but
they do not make F1 pass. A compliant run needs a real human approval (or a workflow that does not
perform a human-only action) after #164.

### Environment and target

| Field | Value |
|---|---|
| Tested Factory Floor SHA | `3233cebe4f9ca3b3158968cae863a5cbe1ba0f14` (`main`, PR #161 merge) |
| Factory Floor mode | `DEMO_MODE=false`, `LIVE_MODE=true`; disposable SQLite at `/tmp/ff-live-162/data/factory.db`; `KEEP_WORKSPACES=false`; Node v24.22.3, npm 12.2.2 |
| Target repository | `tcyber925-del/pm-pilot-todo` (private) |
| Target base SHA | `0d409f3894b29cabab9ba09e6758748f79b20d13` (`main`) |
| Target base state | **Broken before the run.** `python -m pytest -q` at `0d409f3` fails collection with `SyntaxError: '(' was never closed` in `pm-pilot-todo/src/pm_pilot_todo/cli.py` (a dangling `stats_parser.add_argument(` from the merged stats PR #16). The live change had to complete that call. |
| Harnesses | `TRIAGE` and `REVIEW` used the demo harness (simulated). `SPEC` and `IMPLEMENT` used the live `openhands` harness. Demo stages are labelled and are not presented as live evidence. |

### Live OpenHands run

| Field | Value |
|---|---|
| Work item uid | `e31a95d0-c700-48bd-9bd1-c5ed2f0cea87` — `REVIEW` / `WAITING_ON_HUMAN` / `PR_REVIEW` |
| Factory uid | `d2dfc079-f96b-4cc3-9d5b-1f8d173f0b16` (`pm-pilot-live-162c`) |
| TRIAGE run uid | `fc2d1e9c-7e97-46af-945c-86cf2f92211e` (`demo`, `SUCCEEDED`) |
| SPEC run uid | `96370d17-c84c-476e-9fd9-652a29a0263f` (`openhands`, `SUCCEEDED`, 2026-12-11T05:01:19Z–05:03:18Z); conversation `8a2bd93c2def4c95acd5350cbf9b9026`; sandbox `5Pvk25Jsq49zR4T0qL2rwb`; no commit, no PR |
| Spec approval | `spec_reviews` row `srev_01M9HQQXNXX1EMAAEDDEKQWV4Y`, `APPROVED` by the agent operator through a seeded HUMAN-type fixture (`usr_live162`, `is_agent=0`, non-ULID id). No human performed this approval; it is not human-authority evidence, and PR-04 is not claimed. |
| IMPLEMENT run uid | `e6c03a6a-1aec-4d7d-b44b-fa3110962ec3` (`openhands`, `SUCCEEDED`, 2026-12-11T05:03:28Z–05:05:56Z) |
| IMPLEMENT conversation / sandbox | `243521ff7d7b4f22b880760d81a84e2d` / `6q9OGzzBqbF4iikDveDWj6` |
| IMPLEMENT model | `openhands/deepseek-v4.1-flash` via `https://llm-proxy.app.all-hands.dev/` (from the LOG artifact's conversation state) |
| Commit | `0de178592dc394b07cc19fb9ffc22d14250d3983`, one commit on `factory/e31a95d0-add-version-flag-to-the-pm-pilot-todo-cl` |
| Pull request | [#20](https://github.com/tcyber925-del/pm-pilot-todo/pull/20), `open`, non-draft, not merged; head `0de1785`, base `0d409f3`; 2 files, +29/−0 |
| PR creation | The OpenHands sandbox opened the ready PR; the server adopted it (`pull_request.forge_opened` audit row: `adopted: true`, `draft: false`, `from: DRAFT`, `to: OPEN`) |
| REVIEW run uid | `1451bc0e-d96f-46cc-9f9b-5f0a8cfff450` (`demo`, `SUCCEEDED`) |

Artifacts (run `e6c03a6a…`):

| Kind | Artifact id | uid | SHA-256 |
|---|---|---|---|
| DIFF | `art_01M9HQWPV05ZKWEZN8VC3GDNKG` | `4306d217-3011-4ea4-b0af-6951e0528441` | `3a52e27f752bf3ab6c49ea63cebb5540fff6310147f963aa23fb91d4338e39cc` |
| TEST_OUTPUT | `art_01M9HQWPV312Y622SDT4HWNK1V` | `0657fb51-1ad0-4be7-b5da-bdfc31f1a63b` | `5904e1047f10cfa43975a293a307954255bcba211d33ec40c8bea557f6a48a94` |
| LOG | `art_01M9HQWPV5EABPMAYEBND05B94` | `247ddabe-75ae-475d-9e97-c260153ea32c` | `dceeecf532b0c8e955882b3c0c23a54fc6f23a1a6a8cd72fd1da1d8bc805d860` |

A retry produced a second DIFF artifact, `art_01M9HQWPVYTHQ3DY47V4BQGBWA` (uid
`021fc3b8-26fd-4383-bf58-48acff449117`, same SHA-256); the table lists one row per kind, and
`docs/evidence/f1a/run-rows.json` has all four rows. The bundle also carries the `users` row
(`usr_live162`: `is_agent=0`), the two `factories` rows, the `factory_members`/`team_memberships`
rows (`ADMIN`), and the audit `actor_user_id`, so the compliance claim is inspectable without the
raw database; user emails and password hashes are omitted.

The live diff changes two target files: the CLI gains `--version`
(`action='version'`, `version=f"%(prog)s {__version__}"`) and a test asserts `pm-pilot-todo 0.1.0`
with exit 0. It also completes the dangling `stats --json` argument and adds `return 0` to
`_handle_stats`, which repairs the broken base rather than adding a new feature.

### Operator re-run (not an independent party)

The producing conversation's TEST_OUTPUT is not evidence. The F1a operator (the same OpenHands
agent, not an independent third party) re-ran the repository's own test command on a fresh clone at
the recorded PR head. This is independent of the producing conversation's self-report, but it is not
a PR-03 independent-party sign-off:

| Step | Command | Result |
|---|---|---|
| Fetch PR head | `git checkout 0de178592dc394b07cc19fb9ffc22d14250d3983` | `HEAD` equals the recorded commit |
| Target tests | `python -m pytest -q` (Python 3.13, fresh venv with `pytest`) | `57 passed in 0.37s` |
| CLI smoke | `PYTHONPATH=src python -m pm_pilot_todo --version` | `pm-pilot-todo 0.1.0`, exit 0 |
| Diff comparison | `git diff 0d409f3 0de1785` | SHA-256 `3a52e27f752bf3ab6c49ea63cebb5540fff6310147f963aa23fb91d4338e39cc`, identical to the DIFF artifact |
| Base baseline | `python -m pytest -q` at `0d409f3` | 2 collection errors (`SyntaxError`) — **baseline exception**: F1's clean-baseline prerequisite was not met; the live change repairs the base |

The GitHub PR file list (`pm-pilot-todo/src/pm_pilot_todo/cli.py` +12/−0,
`pm-pilot-todo/tests/test_cli.py` +17/−0) matches the diff. The target base was fetchable.

### Negative path: unavailable harness (PR-07)

A second work item on a factory with `specApproval: 'never'` used an `IMPLEMENT` agent whose harness
is `openai` while `OPENAI_API_KEY` is unset:

| Field | Value |
|---|---|
| Tested Factory Floor SHA | `3233ceb` (same disposable instance as the primary run) |
| Work item uid | `e213cf46-03aa-4ac1-8798-ee55e159cafd` — stays `IMPLEMENT` / `FAILED` / `NONE` |
| TRIAGE run uid | `6231d584-ff5f-4d36-beb2-07aa76816cdf` (`demo`, `SUCCEEDED`) |
| IMPLEMENT run uid | `35792d10-ff83-488b-b767-2b4937389e93` (`openai`, `FAILED`) |
| Error | `OPENAI_API_KEY is not set; configure it to run the OpenAI-compatible harness.` |
| Events | `Harness unavailable` → `run.finished` / `Run failed` |
| Artifacts / branch / commit / PR (IMPLEMENT run) | 0 / none / none / none; the TRIAGE run's 2 `FINDINGS` artifacts are not IMPLEMENT artifacts |

The negative work item's `spec_reviews` row is `APPROVED` with `resolved_by: null`; this is the
foreman auto-skip for `specApproval: 'never'`, not a human approval. The auto-skip's
`spec_review.created`/`resolved` audit rows carry `actor_user_id: usr_live162` because
`createSpecReview` uses the requester as the audit actor
(`src/core/orchestrator/gates.ts:78-93`), not because a human acted; that audit-attribution
artifact is recorded as G-14.

The failure is visible in the run row and events, no demo fallback or simulated artifact is written,
and the work item does not advance. This is the **PR-07** unavailable-harness case. It is not a
PR-03 negative *verification* case: PR-03's failed, missing, or unavailable verification case is still unrecorded.

### Reconciliation and secret scan

- Work item, runs, spec review, PR row, and audit rows agree: `TRIAGE → SPEC → SPEC (awaiting
  approval) → IMPLEMENT → REVIEW (awaiting PR review)`; the PR row is `OPEN` with the forge check
  `adopted #20`; the run rows carry the commit and PR id above. The `pull_request.opened` audit row
  is the local placeholder (`number: 1`, `url: null`, `status: DRAFT`); `pull_request.forge_opened`
  records the adopted PR #20. The two rows are expected, not a disagreement.
- Secret scan: `docs/evidence/f1a/scan.py` was run against the disposable SQLite file (44 tables,
  all text columns, which includes inline artifacts under 256 KiB and thrown-error run events), the
  on-disk artifact directory when it exists (it is absent for this run; all artifacts are inline),
  the server log (`/tmp/ff-live-162/server.log`, 24,801 bytes, captured with `2>&1`, so stderr
  `console.error` output is included; `nohup: ignoring input` is a stderr line), and the two changed
  target files at the PR head (`src/pm_pilot_todo/cli.py`, `tests/test_cli.py`; the scan records
  flattened basenames `src_pm_pilot_todo_cli.py`, `tests_test_cli.py`). It reads live SQLite rows
  through the WAL (not raw database pages or freelist content) and hashes the main DB plus the
  WAL/SHM sidecars, so deleted or rolled-back secret text is not covered. The script is evidence
  tooling outside CI and is not linted by the repository. The scan covered every secret value that
  was set for this run: `OPENHANDS_API_KEY`, `GITHUB_TOKEN`,
  `OH_GIT_CREDENTIAL_ACCESS_TOKEN_GITHUB`, `SESSION_SECRET`, and `FACTORY_SECRET_KEY`.
  The scan reads the values from the environment at scan time; the F1a scan was run with the same
  five values set for the run, so a credential rotated or unset before a rerun would not be scanned.
  `src/shared/config.ts` `SECRET_FIELDS` is the full repository set; the unset fields had no value to
  leak, and `OH_GIT_CREDENTIAL_ACCESS_TOKEN_GITHUB` is an extra OpenHands variable outside
  `SECRET_FIELDS`. `FACTORY_API_KEY` and `FACTORY_SESSION` (client credentials outside
  `SECRET_FIELDS`) were unset. The `secrets` table had 0 rows (the bundle records `secrets_count: 0`),
  so no per-agent or per-factory secret was configured; the scan covers environment credentials
  only. The script verifies its `SECRET_FIELDS` mirror against `src/shared/config.ts` and fails if
  the mirror drifts or the config is absent or unparseable. HTTP response payloads were not
  separately captured; the persisted run events, artifacts (including `artifact.created` audit rows),
  audit rows, and server log were scanned. Occurrences: 0 for each. The
  on-disk artifact directory is absent (all 13 artifacts are inline, max 20,318 bytes; `file_artifacts=0`), so the scan does
  not cover a ≥256 KiB on-disk artifact case. The raw DB and log are not preserved; the redacted
  bundle (scan script, output, and audit/run-event rows) is in `docs/evidence/f1a/`. The output
  records the DB, log, and target-file paths with SHA-256 and the unset secret names. A reproduction
  can pin the DB and its WAL/SHM sidecars with
  `EXPECT_DB_SHA256`/`EXPECT_WAL_SHA256`/`EXPECT_SHM_SHA256`; without them the output prints
  `db_sha256_unpinned`.
- F1a branch gates (`npm run typecheck && npm run lint && npm test && npm run build`):
  `typecheck`, `lint`, `test` (1344 tests in 96 files), and `build` all exited 0.

### Limitations and non-claims

- Only `SPEC` and `IMPLEMENT` were live; `TRIAGE` and `REVIEW` were the demo harness. No demo output
  is presented as live evidence.
- The target base `0d409f3` is broken; the live change repairs a pre-existing syntax error in
  addition to adding `--version`. PR #20 is a repair-plus-feature change, not a clean feature-only
  diff. **Baseline exception:** F1's clean-baseline prerequisite was not met.
- The F1a-tested release candidate is `3233ceb`, not the F0 baseline `eae5535`. This record
  supersedes the F0 baseline assumption for F1a; a new baseline entry is needed for any later commit.
- The operator re-run is agent-authored (the same OpenHands agent), not an independent third party.
  It is independent of the producing conversation's self-report but does not satisfy PR-03's
  independent-party requirement.
- One live run and one PR-07 negative case. No PR-03 failed, missing, or unavailable verification case is recorded.
  No named independent reviewer has signed off, so PR-02/03/06/07 stay **Partial**.
- The scan covers a disposable local SQLite file (including inline artifacts and thrown-error run
  events), no on-disk artifact directory (all artifacts are inline), the changed target files, and the server
  log (stdout and stderr), not a release host; no on-disk artifact exists, so the ≥256 KiB case is not covered. PR-06 stays **Partial**.
- The disposable SQLite file and server log under `/tmp/ff-live-162/` are not preserved. The record
  and the redacted bundle in `docs/evidence/f1a/` capture the identifiers, scan script, scan output,
  and audit/run rows, but not the raw DB, server log, target diff, or agent transcript. The target
  repository is private, so those raw surfaces are not committed.
- The SPEC approval was agent-issued through a synthetic HUMAN fixture. The run is non-compliant for
  the human-approval step and does not advance PR-02's human-review claim or PR-04.
- Earlier attempts in this session opened target PRs #17, #18, and #19. They were closed without
  merging; they are not evidence and are not part of the record above.
- The target PR #20 is open and unmerged. This record does not merge it and does not push to the
  target `main`.

### F1 rerun after #164

F1 cannot pass on the current attempt. The rerun needs:

1. [#164](https://github.com/tcyber925-del/factory-floor/issues/164) merged, with a regression test
   that a seeded/synthetic user cannot satisfy `assertCanApproveSpec`/`canApproveSpec` on the
   approval path (and `assertHumanActor` on the gate-question/cancel paths), plus `canMerge`.
2. A real human spec approval, or a workflow that does not perform a human-only action.
3. A clean target baseline; the current `0d409f3` is broken, so PR #20 is repair-plus-feature.
4. A PR-03 failed, missing, or unavailable verification case.
5. A release-host secret scan (raw pages/WAL/freelist and HTTP response payloads) with a retained
   redacted bundle.
6. A named independent reviewer sign-off for PR-02/03/04/06/07.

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
| Health check | `GET /api/health` returns `status`, `db`, `worker`, `scheduler`, harness probes, and `time`; it returns `503` when the database check fails. `worker` and `scheduler` are hardcoded `'idle'`, so they are not liveness signals. | `src/server/routes/health.ts`; `tests/api/health.test.ts` |
| Ports and bind | Production `PORT` defaults to 3000, development to 3001; `HOST` defaults to `127.0.0.1`; `APP_URL` must match the served origin; `TRUST_PROXY` defaults to false | `src/shared/config.ts`; `docs/agents/commands.md` |
| Known unknowns | Host identity, OS, CPU/RAM/disk, firewall, Tailscale or other private access, reverse proxy/TLS, service supervision, `bwrap` presence, Chromium presence, backup tooling, restore target, and where `FACTORY_SECRET_KEY` is stored | Not inspected. Requires the Founder to authorize a candidate host for read-only inspection. |

Repository defaults are not evidence of host exposure. `HOST=127.0.0.1` is a default, not a
demonstration that the deployed instance is loopback-only.

Following the supported path without `DEMO_MODE=false`, `SESSION_SECRET`, and
`FACTORY_SECRET_KEY` produces demo mode, not the private release. `LIVE_MODE=true` is additionally
required for live harness execution.

## Known-gap register

F0 step 7: prioritized gaps, each mapped to a criterion and a phase or a Founder decision.

| ID | Gap | Severity | Criterion | Evidence | Proposed phase / decision |
|---|---|---|---|---|---|
| G-01 | No candidate host authorized or inspected, so private network exposure is unknown | Critical | PR-08 | No host observation; only repository defaults | F3; **Founder decision** on candidate host and read-only authorization |
| G-02 | No backup or restore exercise; no tested restore path for SQLite, artifacts, or the secret key | High | PR-09 | Persistent components identified; no procedure or run | F3 |
| G-03 | Live independent verification is not demonstrated; the OpenHands run's tests were self-reported and its TEST_OUTPUT artifact is not evidence | High | PR-03 | `docs/LIVE_MODE_ACCEPTANCE.md`; `src/core/harness/demo/index.ts`; `src/core/defaults.ts` | F1, then F2 negative case |
| G-04 | No host-level evidence that `bwrap` is installed and actually contains commands; the F0 environment lacks it | High | PR-05 | `tests/unit/live-tools.test.ts` fake-bwrap and fail-closed tests; `which bwrap` absent | F2/F3 |
| G-05 | No upgrade, rollback, restart, or service-supervision exercise; no operator runbook | High | PR-10 | No deployment artifact or runbook in the repository | F3 |
| G-06 | `/api/health` hardcodes `worker` and `scheduler` to `'idle'` | Medium | PR-10 | `src/server/routes/health.ts` | F2/F3; make the signal truthful before relying on it |
| G-07 | The 2026-12-09 OpenHands run does not record the producing Factory Floor SHA and did not run on the release candidate | Medium | PR-02 | `docs/LIVE_MODE_ACCEPTANCE.md` | F1 re-run on the release candidate |
| G-08 | Only `openhands` has a recorded live run; the other four harnesses and the model-backed judge are not exercised | Medium | PR-01/PR-02 | `docs/LIVE_MODE_ACCEPTANCE.md` “Recorded runs per live harness” and “Judge” | F1 if they are in release scope; otherwise Founder decision to exclude |
| G-09 | Closed in F0: the live acceptance record's PR #16 state was annotated with the 2026-12-10 merge at head `f2ddf4cc`; no open action remains | — | PR-01 | `docs/LIVE_MODE_ACCEPTANCE.md`; GitHub API for `tcyber925-del/pm-pilot-todo` PR #16 | None |
| G-10 | The README audit sentence does not mention the documented derived-projection carve-out | Low | PR-01 | `README.md`; `docs/agents/domain-invariants.md` | F4 documentation correction |
| G-11 | Check-run refresh is on-demand only; no UI, CLI, SDK, OpenAPI, or background-poller path exists | Low | PR-02/PR-03/PR-11 | `src/core/pull-requests.ts`; `src/server/routes/work-items.ts`; repository-wide search | F4 evidence procedure; do not add a poller in this release |
| G-12 | No external reviewer has signed off on the PR-04 evidence | Medium | PR-04 | This matrix's PR-04 record | F4; assign an independent reviewer |
| G-13 | A seeded `is_agent=0` fixture that holds at least a `FACTORY_USER` role satisfies the human-only spec-approval and merge gates; `assertCanApproveSpec`/`canApproveSpec`, `canMerge`, and `assertHumanActor` do not distinguish synthetic/seed users from real humans | High | PR-04 | `src/core/rbac.ts` `assertCanApproveSpec`/`canApproveSpec`, `canMerge`, `assertHumanActor`; F1a “Compliance finding” | Fix in [#164](https://github.com/tcyber925-del/factory-floor/issues/164); do not use the F1a approval as human-authority evidence |
| G-14 | The foreman auto-skip writes `spec_review.created`/`resolved` audit rows with `actor_user_id` set to the requester, so the audit log reads as a user action when no user acted | Low | PR-04 | `src/core/orchestrator/gates.ts` (`createSpecReview`); `src/core/orchestrator/worker.ts:677,692` (callers) | Distinguish auto-skip in the audit actor or action |

F1a update (2026-12-11): F1a adds a new run on `3233ceb` but does not close G-07 — the 2026-12-09
record still lacks its producing SHA. G-03 has an agent-authored operator re-run and a PR-07
unavailable-harness case, but PR-03's failed, missing, or unavailable verification case is still
unrecorded. Both stay open until a named independent reviewer signs off; G-08 is unchanged because
only `openhands` has a successful live run. The F1a run is blocked by
[#164](https://github.com/tcyber925-del/factory-floor/issues/164) (see “Compliance finding”). The F1a
evidence is in “F1a live verification record” and `docs/evidence/f1a/`.

## Weakest gate and release blockers

F0 step 8: assess the five gates named by the issue.

| Gate | Evidence shape | Assessment |
|---|---|---|
| Intake | Webhook raw-byte auth, provider normalizers, deduplication, and retention are covered by `tests/unit/webhook-auth.test.ts`, `tests/unit/webhook-delivery.test.ts`, `tests/unit/intake.test.ts`, and `tests/api/webhook-endpoints.test.ts`; provider adapters are simulated | Moderate: strong local coverage, but no real provider delivery |
| Isolation | Path traversal, symlinks, `.git` poisoning, worktree escapes, environment allowlist, timeout, abort, and bwrap fail-closed are covered by `tests/unit/live-tools.test.ts`; `bwrap` was absent, so no real sandbox execution | Moderate: strong unit evidence, no host exercise |
| Tools and context | Fourteen tools, 40-step/15-minute loop, 10-minute command cap, redaction, and artifact limits are covered by `tests/unit/live-tools.test.ts`, `tests/unit/live-redaction.test.ts`, and `tests/unit/worker.test.ts` | Moderate to strong: bounded and tested; F1a adds a live SPEC/IMPLEMENT run |
| Verification | The browser verifier is demo-only; `VERIFY` is not a default agent. F1a is blocked by [#164](https://github.com/tcyber925-del/factory-floor/issues/164) (synthetic-human bypass) and re-ran the target's own tests at the PR head (agent-authored); it recorded a PR-07 unavailable-harness case, but no PR-03 failed, missing, or unavailable verification case and no independent-party sign-off | **Weakest** |
| Merge and review | Agent merge/approve rejection is enforced in `src/core/rbac.ts` and tested at unit, API, and E2E level with state-mutation assertions | Strongest on the happy path; G-13 ([#164](https://github.com/tcyber925-del/factory-floor/issues/164)) shows a seeded non-agent fixture can approve and merge, so not Verified |

**Weakest gate: verification.** The repository can prove that the demo verifier refuses to report a
pass it did not observe, and that an unavailable harness fails a run. F1a adds an operator re-run of
the target's own tests on the PR head and a matching diff hash, which is stronger than the 2026-12-09
self-report. The attempt is blocked by
[#164](https://github.com/tcyber925-del/factory-floor/issues/164), so it does not count as F1
evidence. It still does not prove PR-03: the re-run is agent-authored, no independent party has
signed off, and no failed, missing, or unavailable verification case is recorded. That is exactly the failure mode
PR-03 exists to prevent.

**Release blockers named by the spec:** PR-04 (human authority), PR-06 (secret handling), and PR-08
(private network boundary). PR-04 is Partial; F1a found an alternate authorization path (G-13), so a
code/test fix ([#164](https://github.com/tcyber925-del/factory-floor/issues/164)) is required, and a
named independent reviewer must sign off before the row can be Verified. PR-06 is Partial and has no
host-level inspection. PR-08 is Unverified and cannot be waived by an agent or by green
general-purpose CI. PR-09 and PR-10 remain required for a release decision even though the spec's
hard-blocker list names PR-04, PR-06, and PR-08.

## Open questions

1. Which candidate host, if any, will the Founder authorize for read-only inspection?
2. Is the first release scoped to `openhands` only, with the other four harnesses and the live judge
   explicitly excluded, or must they be exercised before Go/No-Go?
3. Who is the independent reviewer for the PR-04 evidence and the final matrix?
4. Where will `FACTORY_SECRET_KEY` be stored, and who owns the restore procedure and rollback
   trigger?

## Assumptions

- `main` at `eae5535` is the baseline for F0. F1a tested `3233ceb`, so that SHA is the release
  candidate for this record and the F0 baseline is superseded; any later commit needs a new baseline
  record.
- The target base `0d409f3` was broken, so F1's clean-baseline prerequisite was not met. This is
  recorded as a baseline exception, not treated as a pass.
- A missing observation is Unverified or Not exercised, never an inferred pass.
- No implementation issue is authorized by F0 alone.
- Host inspection and mutation require a separate, explicit Founder authorization.

## Consistency check

- **Checked against:** `README.md`; `docs/FEATURE_MATRIX.md`; `docs/agents/status.md`;
  `docs/agents/commands.md`; `docs/agents/domain-invariants.md`; `docs/LIVE_MODE_ACCEPTANCE.md`;
  `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md`;
  `docs/superpowers/specs/2026-12-05-live-mode-design.md`;
  `docs/superpowers/specs/2026-12-10-private-release-readiness.md`;
  `docs/superpowers/plans/2026-12-10-private-release-readiness.md`; issue #152 and PR #153.
- **Conflicts:** The live acceptance record's PR #16 state was reconciled with the 2026-12-10 merge;
  no open conflict remains for it. The README audit sentence is imprecise about the
  derived-projection carve-out. No conflict was found that requires an application-code change.
- **Affected:** This matrix, a dated reconciliation note in `docs/LIVE_MODE_ACCEPTANCE.md`, and the
  F1a live-verification record added 2026-12-11. No application code, host, network, secret, or
  production configuration was changed.
- **Not checked:** Candidate-host resources and exposure, backup/restore, `bwrap` and Chromium on a
  host, real provider delivery, and a live run on `eae5535`. F1a ran on `3233ceb`; a later commit
  needs a new record.
