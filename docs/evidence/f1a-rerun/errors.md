# F1a rerun — live run evidence and defects

Date: 2026-12-15 (local run clock)
Factory Floor: `70b9ae8d2687b2e41141588b36769513f3f1f04b`
Target: `tcyber925-del/pm-pilot-todo` at `bd7047861e528dc65931ee7634012aaa7560a543`

Status: this run was superseded by the merged-build rerun in
[merged-15c7416/README.md](merged-15c7416/README.md). The final run is acceptance-ready. The
defects below are retained as history; their current status is in "Final merged-build rerun".

## Live run evidence

- Work item: `ce5de871-5568-4eaa-b599-bd20bcce55d3` (`wi_01M9WBP8VZ1J2WKEJB5ZYSCX0B`)
- SPEC run: `23a7ddd3-8d4e-47e7-a13a-ed5f11b9c7d2`; demo harness
- SPEC review: `srev_01M9WBTJEKE6RK80AV2VF71HKF`
  - Approved by `usr_01M9WBN0NFJSCMT394K770BBV4` (`ada@acme.dev`, display name
    `Live Operator 196`, `isSynthetic=0`, `actorType=USER`) at
    `2026-12-15T08:35:53.608Z`.
  - The approval was a real human click in the UI. The UI only exposes demo accounts, so the
    operator was bound to the `ada@acme.dev` button; see defect F1A-E1.
- IMPLEMENT run: `2d8fbe3d-c038-4144-8d9a-8033cfd14ec4`; harness `openhands`
  - Started `2026-12-15T08:35:53.842Z`, finished `2026-12-15T08:37:47.845Z`, status `SUCCEEDED`
  - Commit `029199ab7ddaf898f463ac3413187274eb5f0909`
  - OpenHands conversation `de8419326b714f408f8a74252a53f9ed`; sandbox
    `3WilJGBYbmDKiko8BtCJeT`; model `openhands/deepseek-v4.1-flash`
  - Artifacts: `art_01M9WDKHN59R8RGVTG5T6Y1AZC` (DIFF), `art_01M9WDKHN7RMRV5PVX7E7DADNY`
    (TEST_OUTPUT), `art_01M9WDKHN993VY7JFWNYXPJ3ZD` (LOG),
    `art_01M9WDKHP1KQVD8Q5MG4F2HDV8` (second DIFF)
- Target PR: https://github.com/tcyber925-del/pm-pilot-todo/pull/24
  - `OPEN`, not draft, `MERGEABLE`, head `029199ab7ddaf898f463ac3413187274eb5f0909`,
    base `main`, created `2026-12-15T08:37:27Z`
  - Factory Floor's local PR row still says #23 and links the closed spec PR; see F1A-E6.
- REVIEW run: `5db10bf2-a919-4b83-8c26-821fc08d8b5e`; demo harness; review artifact
  `art_01M9WDKJ956JKN7NAEWPB4VHJK` says `Findings: None`; review test artifact
  `art_01M9WDKJ97QQWEHPY701GS4ZYF` says `No test command configured.`

## Negative path

A separate factory (`Negative Path 196`, `63e4a47d-c4b7-4a76-b91f-e64a746ecee5`) was created with
`specApproval=never` and an IMPLEMENT agent whose harness was `openai` without
`OPENAI_API_KEY`. Work item `c54d0ad8-4209-4d78-b4f7-b6c4bdd29829` routed straight to
IMPLEMENT. Run `7f7aa2f4-5d1b-4ee9-94ee-16fd4079fd9b`:

- `status=FAILED`, `harness=openai`, no commit, no PR
- Error: `OPENAI_API_KEY is not set; configure it to run the OpenAI-compatible harness.`
- Run events: `Harness unavailable` then `Run failed`; work item stayed
  `IMPLEMENT / FAILED / NONE`.
- No demo fallback occurred; the failure is visible in the work item and run event log.

## Independent target verification

Target baseline (`origin/main` = `bd70478`): `python3 -m pytest -q` -> `56 passed`.
PR #24 head (`029199a`): `python3 -m pytest -q` -> `58 passed`; focused version tests
`python3 -m pytest -q tests/test_cli.py -k version` -> `2 passed, 38 deselected`.
`pip install -e .` in a clean venv, then `pm-pilot-todo --version` ->
`pm-pilot-todo 0.1.0`, exit 0. `python3 -m compileall -q src tests` -> ok.
`git diff --check origin/main...HEAD` -> clean. The PR diff SHA-256
`9a3a1ac756741bed24c6373a37f8fea222c0eff8d509a7f2619c9dac34ab5eec` exactly matches the
Factory Floor DIFF artifact.

Target CI: no `.github/workflows`; GitHub Actions runs for the head SHA = 0. `gh pr checks`
returns 403 (`Resource not accessible by integration`); the commit-status endpoint returns
`pending` with 0 statuses. CI is therefore **Not exercised**; local tests are the record.
Target main is unchanged at `bd70478`; PR #24 is unmerged.

## Factory Floor gates (from `70b9ae8`)

- `npm run typecheck` -> 0
- `npm run lint` -> 0
- `npm test` -> **1505 tests / 101 files passed**
- `npm run build` -> 0
- Focused human-gate tests (`tests/api/gates.test.ts`, `tests/api/operator.test.ts`,
  `tests/unit/auth.test.ts`, `tests/api/auth.test.ts`) -> **59 passed**
- Docs guard tests are included in `npm test` (`tests/unit/docs-consistency.test.ts`).
- `npm run test:e2e` -> **Not exercised** for this evidence unit.

## Defects found

| ID | Severity | Defect | Observed evidence | Proposed issue |
| --- | --- | --- | --- | --- |
| F1A-E1 | High | Live login UI has no email/password form and always shows the demo banner/account picker. | `src/web/routes/Login.tsx` hardcodes `demoUsers` and password `factory`; `DemoBanner` is unconditional. The operator's email/password produced `Invalid email or password`; we had to bind the operator to the `ada@acme.dev` button to log in. | "Live mode: add an operator email/password login path and hide demo UI" |
| F1A-E2 | High | Public HTTPS origin rejected as cross-origin because `APP_URL` was `http://localhost:12000`. | Approve SPEC returned `Cross-origin request rejected`; `src/server/plugins/security.ts` compares `Origin` to `APP_URL`. Restarting with the public URL fixed it; foreign origin still 403. | "Derive/validate APP_URL for hosted deployments and support trusted proxy origins" |
| F1A-E3 | High | Agent PATCH cannot switch from a model to a harness. | `PATCH .../agents/agt_01M9WDQSRD25QERPY31KJ8F9SN` with `{"model":"","harness":"openhands"}` -> HTTP 500 `internal_error`; server log: `CHECK constraint failed: model is null or harness is null` at `src/server/routes/factory-config.ts:702`. | "Allow clearing an agent model when setting a harness (PATCH validation + DB check)" |
| F1A-E4 | Medium | Missing repo checkout is reported as a git spawn failure, not an actionable provisioning error. | First two SPEC runs: `workspace setup failed`; server output showed `spawnSync git ENOENT` because `data/live-196/repos/pm-pilot-todo` did not exist. No auto-clone. | "Return an actionable error when the factory repo cache is missing; optionally auto-clone" |
| F1A-E5 | Medium | Demo SPEC stage commits a spec file and opens a draft PR in the target repo. | Spec run created `docs/factory/ce5de871-spec.md` and PR #23. The spec's affected files were `AGENTS.md` and `.factory/profile.md`, not the CLI/test files. We closed #23 and deleted its branch before implementation. | "SPEC stage should produce an artifact, not a target-repo commit/PR (or mark the PR closed)" |
| F1A-E6 | High | PR linkage goes stale when a spec PR is closed and a new PR is opened on the same branch. | Actual PR #24 (`029199a`, OPEN, non-draft) exists, but `pull_requests` row `pr_01M9WBTG03BKSMRGP0PRQ1AMBH` says number 23, URL #23, status DRAFT, check `opened #23`; audit `pull_request.updated` says `number=23`, `forgeNumber=null`. | "Reconcile closed PRs and refresh number/URL/status when a new PR is opened on the same branch" |
| F1A-E7 | High | OpenHands harness does not detect the PR it created. | `agent.log` says `pull request: none` / `remote branch: adopted`, while target PR #24 exists at the same head SHA. The orchestrator therefore had no URL/number to write. | "Discover the PR by branch/head SHA after an OpenHands run and record its URL/number" |
| F1A-E8 | Medium | `TEST_OUTPUT` artifact is not test output. | IMPLEMENT `test-output.txt` contains shell commands appending to `.openhands/memory/MEMORY.md`, not pytest output; REVIEW `review-tests.txt` says `No test command configured.` | "Capture the actual test command stdout/stderr in TEST_OUTPUT; keep agent memory writes separate" |
| F1A-E9 | Medium | Demo REVIEW reports `Findings: None` without running tests. | `review.md`: `Changed files: 2`, `Findings: None`; `review-tests.txt`: `No test command configured.` The review is simulated; independent tests were required. | "Make the review stage run the configured test command and fail closed when none is configured" |
| F1A-E10 | Medium | Demo SPEC quality is poor: affected files and validation are unrelated to the task. | Spec artifact lists `AGENTS.md` and `.factory/profile.md`; validation says "configured test command passes" while no test command is configured. | "Validate SPEC affected files against the target repo; don't approve a spec with no test command" |
| F1A-E11 | Low | No retry path for a failed run; follow-ups mutate the title/source. | After `workspace setup failed`, recovery used follow-up runs; title became `Follow-up on Follow-up on ...` and source `FOLLOWUP`. | "Add an explicit retry/re-dispatch action for failed runs" |

## Tracking issues

- F1A-E1: #197
- F1A-E2: #198
- F1A-E3: #199
- F1A-E4: #200
- F1A-E5: #201
- F1A-E6: #202
- F1A-E7: #203
- F1A-E8: #204
- F1A-E9: #205
- F1A-E10: #206
- F1A-E11: #207

## Remediation status

- F1A-E1 / F1A-E2: PR #209 (open, CI green). Live email/password form, `GET /api/app/config`,
  `TRUSTED_ORIGINS`, and a production loopback-`APP_URL` startup warning.
- F1A-E6 / F1A-E7: PR #208 (open, CI green). Closed-PR reconciliation and recorded
  `gh pr list` failures.
- The remaining defects #199–#207 are open and unassigned to a fix PR.
- No fix is merged, so the F1a acceptance claim still requires a fresh run on the merged build.

## Limitations

- TRIAGE, SPEC, and REVIEW used the demo harness. Only IMPLEMENT used OpenHands. The live
  evidence is the IMPLEMENT run and target PR #24; the demo review is not independent.
- The human approval used the demo account button because the live login UI has no
  email/password form. The session user is non-synthetic and the click was human, but the
  account identity is a local demo email (`ada@acme.dev`), not the operator's real email.
- The Factory Floor work-item PR link is wrong (#23). Review the actual target PR #24 directly
  until F1A-E6 is fixed.
- No secret values were found in the persisted DB artifacts or the run data directory.

## Final merged-build rerun (`15c7416`)

The final run is recorded in [merged-15c7416/README.md](merged-15c7416/README.md). It used the
merged PR #212 build, a real human SPEC approval, target `bd70478`, and target PR #27. The negative
path failed visibly with `OPENAI_API_KEY is not set`.

Defect status after the rerun:

| ID | Status after `15c7416` |
| --- | --- |
| F1A-E1, F1A-E2 | Fixed by PR #209. API login with the operator email/password succeeded through the public origin; the UI login path was not separately captured. |
| F1A-E3 | Still open (#199). The negative factory was created harness-only, which bypasses the PATCH path; this run does not verify #199. |
| F1A-E4 | Not exercised; the repo cache was present. |
| F1A-E5 | Still open (#201). A spec PR is still created; this run closed #26 and deleted its branch before implementation. |
| F1A-E6 | Fixed by PR #208 and verified. The audit cleared closed #26 and adopted #27; the local row is #27 `OPEN`. |
| F1A-E7 | Still open (#203). `agent.log` says `pull request: none`; the server-side forge adoption is what records #27. The local link is correct. |
| F1A-E8 | Observed fixed in this run: `test-output.txt` contains the pytest command and `57 passed`. Issue #204 remains open for formal closure. |
| F1A-E9 | Still open (#205). REVIEW used the demo harness and ran no test command. |
| F1A-E10 | Still open (#206). The demo SPEC still lists unrelated affected files. |
| F1A-E11 | Still open (#207). |
| F1A-E12 | New in the first merged-build run; fixed by PR #212 and verified here. The local row stayed `DRAFT` while PR #25 was non-draft. |
| F1A-E13 | New in this run; low. The adopted #27 row has `first_review_at=null`; review-stage metrics skip it. Tracked as #213. |

The acceptance-relevant rows are consistent: work item `cf813c3a-96d2-4cd8-997d-2c63225ca128`,
IMPLEMENT run `4a8adf0c-cd16-479f-a29a-fd9fa123b82b`, target PR #27, local PR row
`e1bc1672-7f85-43eb-9ecf-57ee59f3a59d`, and the full audit window (including `spec_review.*` and
`run.*`) all agree. The negative work item's `spec_review` row is an automatic skip, not a human
approval. The remaining open defects
are limitations outside the F1a acceptance criteria; they are not evidence of a failed run.


## Candidate `a80e148` + PR #239

The new rerun is recorded in
[candidate-a80e148-pr239/README.md](candidate-a80e148-pr239/README.md). It uses
the merged `a80e148` build plus the worktree fixes in PR #239, a real operator
login and SPEC approval, and a REVIEW that ran the tracked pytest command
(61 passed). The target PR #29 is open and unmerged; the human PR review is
approved and recorded as a work item message.
