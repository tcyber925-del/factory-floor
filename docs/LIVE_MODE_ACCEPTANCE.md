# Live Mode Acceptance — Evidence for the Wave 6 Claims

> Provenance: measured on 2026-12-08 on branch `issue/135-live-mode-acceptance`, based on
> `main` at `d8ed313c1f75651d8440808ec4edb99fdb4b8082` (Node v24.22.3, npm 12.2.2). Every
> result below was run for this record; nothing is inferred from a design document or a unit
> test that uses a stubbed transport. The OpenHands probe row and the fifth live harness were
> added on 2026-12-09. The OpenHands live run was recorded on 2026-12-09 against
> `tcyber925-del/pm-pilot-todo`; see "OpenHands live run (2026-12-09)". The F1 release-candidate
> run was recorded on 2026-12-13 on `main` at `c1716e8872bd5f0f13a3af8f770b1e0e7e2f851b`; see
> "OpenHands release-candidate run (2026-12-13, F1 PR-02)". The rest is the 2026-12-08 record.

This record is the Wave 6 acceptance record for live mode (#117, #135). It states what was
actually exercised, what was not, and why. A claim is only marked **recorded** when this run
produced the row or artifact it describes. Everything else is marked **not exercised** with the
measured reason. No simulated or stubbed result is presented as a live run.

The record does not claim Wave 6 is fully proven. The harness-run and model-judge claims remain
open until an operator with the missing credentials records them; this environment could only
prove the GitHub outbound path and the gates.

## Verdict

| Claim | Status | Evidence |
|---|---|---|
| One recorded run per live harness, with artifact ids and the commit it ran against | **Partially recorded** | `openhands` produced a live IMPLEMENT run against `tcyber925-del/pm-pilot-todo`: conversation `2e325652498f4c02b51df4285b7fa259`, commit `b54457e1df52e0d5e0261aec2c6db3c1079cae9d`, and a non-draft pull request that was open on 2026-12-09. A second `openhands` run on 2026-12-13 ran on Factory Floor `c1716e8` and produced pull request #21. The other four harnesses produced no run. See "Recorded runs per live harness", "OpenHands live run (2026-12-09)", and "OpenHands release-candidate run (2026-12-13, F1 PR-02)". |
| One judge result produced by a model, with the scorer and run ids | **Not exercised** | `OPENAI_API_KEY` is unset, so the live judge never left the deterministic path. No scorer id, run id, or result id is claimed. See "Judge". |
| One `SENT` and one `FAILED` outbox row, with the redacted error | **Recorded** | GitHub comment sender: `obx_01M9BA7VC9QJY085BZYWMGY7BC` (`SENT`) and `obx_01M9BA7W7BFJC2J04RPRRJG89T` (`FAILED`, `GitHub rejected the comment with status 404: Not Found`). See "Outbound". |
| Every gate command's result stated as measured | **Recorded** | `typecheck`, `lint`, `test`, `build`, and `test:e2e` were run on this branch. See "Gates". |
| Anything that could not be exercised for want of a credential is recorded as not exercised, with the reason | **Recorded** | Credentials and CLIs are listed in "Environment"; each missing capability names the probe's own reason. |

The honest summary is that this environment could exercise the outbound sender and the gates, and
could not exercise a model. That is the result; it is not a pass for the harness or judge claims.

## Environment

Measured with `LIVE_MODE=true` and the ambient environment. Secret values were never printed,
stored in this file, or written to a repository path. The guard scans for the known provider token
shapes; that scan is a heuristic, not a proof that an unrecognized credential shape is absent.

| Input | State | Read by |
|---|---|---|
| `GITHUB_TOKEN` | set | Live forge push/PR and the GitHub comment sender |
| `OPENAI_API_KEY` | unset | `openai` harness, live judge, credential probe |
| `OPENAI_MODEL` | unset | `openai` harness |
| `ANTHROPIC_API_KEY` | unset | `anthropic` harness, credential probe |
| `ANTHROPIC_MODEL` | unset | `anthropic` harness |
| `OPENHANDS_API_KEY` | set | `openhands` harness, credential probe |
| `SLACK_BOT_TOKEN` | unset | Slack outbound sender |
| `claude` on `PATH` | absent | `claude-code` harness |
| `codex` on `PATH` | absent | `codex` harness |

The probe was run through the same functions the worker uses (`getHarness(...).isAvailable()` and
`probeJudge()`), not by inspecting the code:

```json
{
  "openai": {
    "available": false,
    "reason": "OPENAI_API_KEY is not set; configure it to run the OpenAI-compatible harness."
  },
  "anthropic": {
    "available": false,
    "reason": "ANTHROPIC_API_KEY is not set; configure it to run the Anthropic harness."
  },
  "claude-code": {
    "available": false,
    "reason": "The `claude` binary is not on PATH; install Claude Code and make sure `claude` is executable on PATH."
  },
  "codex": {
    "available": false,
    "reason": "The `codex` binary is not on PATH; install the Codex CLI and make sure `codex` is executable on PATH."
  },
  "openhands": {
    "available": true
  },
  "judge": {
    "available": false,
    "reason": "OPENAI_API_KEY is not set; configure it to run the live judge."
  }
}
```

One control request was made to the only reachable OpenAI-compatible host. A POST to
`https://models.github.ai/inference/chat/completions` returned HTTP 200 with
`content-type: text/plain` and the body `OK` for a plain prompt, a tools request, and a
`response_format: json_object` request. It is a stub, not a model, so it was not used as evidence
and no harness or judge run was attempted against it.

## Recorded runs per live harness

The `openhands` harness produced recorded runs on 2026-12-09 and 2026-12-13; the other four
harnesses produced no run. The "Commit it ran against" column stays `none` for those four on
purpose; filling it would invent a result.

| Harness | Status | Reason measured | Artifact ids | Commit it ran against |
|---|---|---|---|---|
| `openai` | **Not exercised** | `OPENAI_API_KEY` and `OPENAI_MODEL` are unset; the probe returns unavailable. | none | none |
| `anthropic` | **Not exercised** | `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL` are unset; the probe returns unavailable. | none | none |
| `claude-code` | **Not exercised** | The `claude` binary is not on `PATH`; the probe returns the install remediation. | none | none |
| `codex` | **Not exercised** | The `codex` binary is not on `PATH`; the probe returns the install remediation. | none | none |
| `openhands` | **Recorded** (2026-12-09, 2026-12-13) | Live IMPLEMENT run `b60acd4e-26ab-45da-b4bd-ffec6f3893ff` on 2026-12-09; live IMPLEMENT run `1f64430a-20d8-47f5-bd4e-eb3e314246e7` on 2026-12-13. Both target `tcyber925-del/pm-pilot-todo`. | 2026-12-09: `art_01M9DZW7A94XWQNE2WRWPYC0HJ` (DIFF), `art_01M9DZW7ABR6FX6E4EC9Y1T0P4` (TEST_OUTPUT; not evidence), `art_01M9DZW7AEYNB10KCF809NTHBZ` (LOG). 2026-12-13 primary: `art_01M9QTK9QC91EM4RRG9X4DZW8Z` (DIFF), `art_01M9QTK9QFQX2JEM2AM9N157R8` (TEST_OUTPUT), `art_01M9QTK9QGJW1FBDK73NS7HK2Z` (LOG); a fourth DIFF `art_01M9QTK9RDMZ0C37N149KHXAGV` duplicates the primary diff. | `b54457e1df52e0d5e0261aec2c6db3c1079cae9d` (2026-12-09), `a9fe7733c88e2d0599950f9110845f6a2ea2a2ed` (2026-12-13) |

### OpenHands live run (2026-12-09)

The run used the same worker and API path as production, with `LIVE_MODE=true` and a factory whose
only IMPLEMENT agent declared `harness: "openhands"`. The work item was placed at IMPLEMENT with an
approved spec so the run exercised the harness, not the demo lifecycle.

- Target repository: `https://github.com/tcyber925-del/pm-pilot-todo`
- Run: `b60acd4e-26ab-45da-b4bd-ffec6f3893ff` (`SUCCEEDED`, 2026-12-09T18:06:42Z to 18:08:30Z)
- Conversation: `2e325652498f4c02b51df4285b7fa259`; sandbox: `4pZ0NJ7MUSXvprHSViYbP5`
- Branch: `factory/6ff57103-add-a-stats-subcommand-to-the-cli`
- Commit: `b54457e1df52e0d5e0261aec2c6db3c1079cae9d`
- Pull request: #16, `OPEN`, `isDraft: false` (`https://github.com/tcyber925-del/pm-pilot-todo/pull/16`)
- Local PR row: `pr_01M9DZ959GRE9DD8NTMCA5THPH`, number 16, status `OPEN`, URL recorded
- Tests: the conversation ran `python -m pytest -q` and reported `39 passed in 0.23s`
- Artifacts: DIFF `art_01M9DZW7A94XWQNE2WRWPYC0HJ`, TEST_OUTPUT `art_01M9DZW7ABR6FX6E4EC9Y1T0P4`, LOG `art_01M9DZW7AEYNB10KCF809NTHBZ`

The first attempt (`3e7b9025-1b66-4ebe-bbe2-786d4b809e62`) failed before evaluation: the harness
searched only `/workspace/*/` and missed the OpenHands mount at `/workspace/project/<repo>`, so its
base-ref command ran against `/workspace/project`. The second attempt
(`546986d5-e011-4e97-80bb-57cc260b0e26`) succeeded after that fix. The final attempt above added
the last test and produced the recorded row. PR #16 was created by an earlier harness attempt at
2026-12-09T17:41:08Z; the final recorded run at 18:06:42Z–18:08:30Z added commit `b54457e1` to that
same PR.

Three live defects were found and fixed in the same change:

1. Nested sandbox repository discovery: search one level below `/workspace` as well as directly
   under it.
2. Cloud test-output extraction: read `observation.content` text blocks and
   `observation.command` when the action is not in the event list.
3. Local PR adoption: when a live harness already opened the pull request, carry its URL and
   number into the local row and mark it `OPEN` instead of leaving a `DRAFT` row and re-pushing
   the branch.

The TEST_OUTPUT artifact from this run was written before defect 2 was fixed; it captured a later
memory command. It is listed for completeness but is not used as acceptance evidence; the
conversation itself records `39 passed in 0.23s`. The extractor is now covered by
`tests/unit/live-openhands.test.ts`. At the 2026-12-09 observation, the target pull request #16 was
open and non-draft; it had not been merged.

Reconciled 2026-12-10 (F0, issue #156): the observation above describes the 2026-12-09 state. The
target pull request #16 was merged on 2026-12-10T06:13:08Z at head
`f2ddf4cc21d71abe34f3badbf9b97d8b44b1497a`. The tested commit
`b54457e1df52e0d5e0261aec2c6db3c1079cae9d` is an ancestor of that merged head (4 commits behind),
not the final merged state. This record does not state the Factory Floor commit of the producing
instance; the 2026-12-08 base was `d8ed313c1f75651d8440808ec4edb99fdb4b8082`, and the OpenHands
fixes landed through PRs #148 and #149. The `39 passed` result is the producing conversation's
report, not an independent Factory Floor verification.

The harness implementations and their evidence contract are covered by unit tests against
stubbed transports, which passed in the gate: `tests/unit/live-openai.test.ts`,
`tests/unit/live-anthropic.test.ts`, `tests/unit/live-cli.test.ts`,
`tests/unit/live-openhands.test.ts`, and `tests/unit/live-tools.test.ts`. Those tests prove the
code paths; they are not a recorded live run and are not counted as one here.

### OpenHands release-candidate run (2026-12-13, F1 PR-02)

This is the F1 run for issue #186 and the PR-02 evidence in
[docs/PRIVATE_RELEASE_EVIDENCE.md](PRIVATE_RELEASE_EVIDENCE.md). It is the first recorded live
OpenHands run whose producing Factory Floor commit is recorded and whose target pull request is
still open. An inspection comment from the repository owner on target PR #21 at commit `a9fe7733`
is retained as [pr21-owner-inspection.json](evidence/live-186/pr21-owner-inspection.json), but the
same account operates this agent, so the check is not independently distinguishable. PR-02 remains
Partial; a third-party or human-distinguishable check is the remaining gap. The run evidence itself
was produced by the same worker.

- Factory Floor release candidate: `c1716e8872bd5f0f13a3af8f770b1e0e7e2f851b` (`main`). The
  server started from that checkout before this record changed any file.
- Runtime: `LIVE_MODE=true`, `DEMO_MODE=false`, `HOST=127.0.0.1`, `PORT=3100`, a file database
  under `data/live-186/`, and one real operator (`is_synthetic=0`). The instance bound only to
  loopback.
- Target repository: `tcyber925-del/pm-pilot-todo`, base branch `main`, base SHA
  `0d409f3894b29cabab9ba09e6758748f79b20d13`.
- Intake: work item `c6686517-9b3d-4766-9da8-ca7d6336a16b`, source `MANUAL`, created through
  the product's work-item route. The route queued the TRIAGE run.
- Task prompt: "In tcyber925-del/pm-pilot-todo, add one focused unit test to the target's
  `test_cli.py` for the `list --json` command on an empty store, following the existing test
  style. The test must assert that the JSON output is `{"tasks": []}`. Do not change production
  behavior. Run `.venv/bin/python -m pytest -q` and report the exact result. Create the worker
  branch, commit the change, push it, and open a non-draft pull request against main. Do not
  merge the pull request and do not push to main."
- TRIAGE: run `8bec15b3-aba5-4954-8468-fde523384b00`, harness `demo`, `SUCCEEDED`. The factory
  setting `specApproval` was `never`, so the foreman routed straight to IMPLEMENT and the product
  recorded spec review `srev_01M9QTG3N0HCK7SH7N9T8AEWNM` as `APPROVED` with the reason "Spec
  skipped by foreman decision". The committed `spec-review.json` row records `status: APPROVED`,
  `requested_by` operator user `usr_01M9QTDD09CXR8M09HDNRT8QJW`, `resolved_by: null`, and
  `comment: "Spec skipped by foreman decision (§8.5)."` The `audit-rows.json` detail omits that
  reason. The row is attributed to the operator user, but `resolved_by` is null and the comment
  records a foreman decision, so the evidence alone is not a human spec approval. An audit-only view
  still sees the operator user as the actor; `spec-review.json` is the mitigating record. This was a
  foreman decision, not a human approval.
- IMPLEMENT: run UUID `1f64430a-20d8-47f5-bd4e-eb3e314246e7` (ULID
  `run_01M9QTG3NDRMEAJAJQMM6SXF4W`, recorded in [runs.json](evidence/live-186/runs.json) and
  `run-events.json`), harness `openhands`, `SUCCEEDED`,
  2026-12-13T13:46:54.728Z to 13:48:40.200Z, commit
  `a9fe7733c88e2d0599950f9110845f6a2ea2a2ed`.
- Conversation: `52a95a30c02d4ef783f415437f5618eb`; sandbox: `3nryPNRcCuQWZJ8NBhSHDk`.
- Branch: `factory/c6686517-add-a-list-json-empty-store-unit-test`.
- REVIEW: run `da515b28-38b6-4be0-90d9-c247b2ba8069`, harness `demo`, `SUCCEEDED`. The committed
  REVIEW artifacts report `Changed files: 2` and `Findings: None`; `review-tests.txt` says `No test
  command configured.` The REVIEW DIFF is identical to the IMPLEMENT diff (sha256
  `80abbeb4972617db63503a5b9ec2f4f01e6c3f3c7be7acfab9d5b468401f9440`). The REVIEW run therefore did
  not independently test the added behavior. REVIEW still marked the work item `SUCCEEDED` because
  the demo review harness reported no findings and had no test command configured; it did not
  compare the diff against the prompt or run tests. That is a limitation of the run, not a pass for
  instruction adherence, and the REVIEW label is a workflow stage, not verification. The work item
  then moved to
  `WAITING_ON_HUMAN` at checkpoint `PR_REVIEW`, and attention item `att_01M9QTKBH7R6M8CDJ6KV6Z8F7G`
  was created. That is the human review gate; no human merged the pull request.
- Pull request: #21, `OPEN`, `isDraft: false`, `merged: false`, `mergeable: true`, head
  `a9fe7733c88e2d0599950f9110845f6a2ea2a2ed`, base
  `0d409f3894b29cabab9ba09e6758748f79b20d13`
  ([pull/21](https://github.com/tcyber925-del/pm-pilot-todo/pull/21)).
- Local PR row: `pr_01M9QTK9RFVJW5Y2RC1CWKPR6Q`, status `OPEN`, checks
  `[{"name":"forge","status":"success","summary":"adopted #21"}]`.
- Artifacts: DIFF `art_01M9QTK9QC91EM4RRG9X4DZW8Z` (sha256
  `80abbeb4972617db63503a5b9ec2f4f01e6c3f3c7be7acfab9d5b468401f9440`), TEST_OUTPUT
  `art_01M9QTK9QFQX2JEM2AM9N157R8` (sha256
  `ed6b78bded09a3110a895108e1fa367637a260a2bb541f0ec24520ca8bc0e008`; the committed copy
  [harness-test-output.txt](evidence/live-186/harness-test-output.txt) adds one trailing newline, so
  it is 377 bytes with sha256
  `5939fea605a62ea1edd0d0c8670db6285febfd3f96d236870c794a8cd45783bd`, and
  [implement-artifacts.json](evidence/live-186/implement-artifacts.json) records both), LOG
  `art_01M9QTK9QGJW1FBDK73NS7HK2Z` (sha256
  `f8ec1cc5569d000769fb98f24ab1486f8241da54a340e12eed508db99362f858`), and the orchestrator's
  second DIFF `art_01M9QTK9RDMZ0C37N149KHXAGV`. The committed copies are
  [implement-diff.patch](evidence/live-186/implement-diff.patch),
  [harness-test-output.txt](evidence/live-186/harness-test-output.txt),
  [run-events.json](evidence/live-186/run-events.json),
  [audit-rows.json](evidence/live-186/audit-rows.json),
  [runs.json](evidence/live-186/runs.json),
  [spec-review.json](evidence/live-186/spec-review.json),
  [implement-artifacts.json](evidence/live-186/implement-artifacts.json),
  [review-artifacts.json](evidence/live-186/review-artifacts.json),
  [review.md](evidence/live-186/review.md),
  [review-tests.txt](evidence/live-186/review-tests.txt),
  [review-diff.patch](evidence/live-186/review-diff.patch),
  [pr.json](evidence/live-186/pr.json),
  [target-pr-checks.json](evidence/live-186/target-pr-checks.json),
  [target-base-cli-excerpt.txt](evidence/live-186/target-base-cli-excerpt.txt),
  [target-base-syntax-error.txt](evidence/live-186/target-base-syntax-error.txt), and
  [review-evidence-manifest.json](evidence/live-186/review-evidence-manifest.json).
- Verification: the harness TEST_OUTPUT artifact records `1 passed in 0.01s` for the new
  `test_list_json_empty_store`. A separate local full-suite run at the pull-request head, made by
  the same worker after the Factory Floor run, recorded `57 passed in 0.35s`
  ([separate-local-pytest.txt](evidence/live-186/separate-local-pytest.txt)). It corroborates the
  harness output but is not independent verification. The target PR check surface is recorded in
  [target-pr-checks.json](evidence/live-186/target-pr-checks.json): the commit status list is
  empty, the check-runs API returns 403, and the head SHA has zero workflow runs, so GitHub CI is
  not corroboration.
- Named-human check (retained, not independently distinguishable): the repository owner
  `tcyber925-del` posted an inspection comment on target PR #21 created 2026-12-13T20:28:57Z:
  "Inspected; acceptable as PR-02 evidence at target commit a9fe7733."
  ([comment 7679793667](https://github.com/tcyber925-del/pm-pilot-todo/pull/21#issuecomment-7679793667)),
  retained as [pr21-owner-inspection.json](evidence/live-186/pr21-owner-inspection.json). The comment
  reports `author_association: OWNER`, but the same account operates this agent, so its provenance is
  not independently established. PR-02 remains Partial; a third-party or human-distinguishable check
  is the remaining gap. The run evidence above was produced by the same worker and is not independent
  verification.
- Run event sequence: `created`, `run.started`, "OpenHands conversation requested", "OpenHands
  conversation finished", three `artifact` rows, and `run.finished`
  ([run-events.json](evidence/live-186/run-events.json)).
- Audit rows: `work_item.created`, `run.created`/`run.claimed`/`run.started`/`run.finished` for
  TRIAGE, IMPLEMENT, and REVIEW; `spec_review.created` and `spec_review.resolved`; nine
  `artifact.created` rows (`implement-artifacts.json` lists the four IMPLEMENT artifacts;
  `review-artifacts.json` lists the three REVIEW artifacts, also committed as `review.md`,
  `review-tests.txt`, and `review-diff.patch`; `audit-rows.json` is the full inventory of all nine
  rows: two TRIAGE, four IMPLEMENT, and three REVIEW);
  `work_item.transitioned` from TRIAGE to IMPLEMENT, from IMPLEMENT to
  REVIEW, and from REVIEW to REVIEW (the last sets the `PR_REVIEW` checkpoint); `pull_request.opened`
  creates the local draft row (`number: 1`, `url: null`, status `DRAFT`), then
  `pull_request.forge_opened` adopts the harness pull request as #21 and moves it from `DRAFT` to
  `OPEN`; and `attention.created` for `PR_REVIEW`
  ([audit-rows.json](evidence/live-186/audit-rows.json)).
- Target defect and behavior change: the committed
  [target-base-cli-excerpt.txt](evidence/live-186/target-base-cli-excerpt.txt) and
  [target-base-syntax-error.txt](evidence/live-186/target-base-syntax-error.txt) are post-run
  reproductions, not Factory Floor run artifacts; they reproduce the base `cli.py` failure at
  `0d409f3` (`SyntaxError: '(' was never closed`) and record `git rev-parse HEAD` plus a clean
  `git status` at that SHA. Their SHA-256 and byte sizes are in
  [review-evidence-manifest.json](evidence/live-186/review-evidence-manifest.json). The diff
  contains the new test plus a parser repair that adds the `stats --json` flag and a `return 0`
  exit path. That is a production behavior change, and the task prompt asked for no production
  change. The only new target test covers `list --json`; the added `stats --json` flag and `return 0`
  exit path have no new test, and the target has no CI, so the new behavior is unverified. The
  pre-change failure is a post-run reproduction, not a run artifact; the run's own pre-change log
  is not committed, so the claim that the diff contains no other production change is supported by
  the diff, not by a run-captured before/after.
- Factory Floor gate on this branch: `npm run typecheck`, `npm run lint`, `npm test` (1495 tests
  in 101 files), `npm run build`, and `CI=1 npm run test:e2e` (41 tests) all passed.
- Secret check: no value of `OPENHANDS_API_KEY`, `GITHUB_TOKEN`,
  `OH_GIT_CREDENTIAL_ACCESS_TOKEN_GITHUB`, `SESSION_SECRET`, `FACTORY_SECRET_KEY`, or the
  operator password appears in the database text columns, run events, artifacts, the server log,
  or the committed evidence files; a scan for common provider token shapes also returned none.
- Commands used (secret values redacted):

```bash
export LIVE_MODE=true DEMO_MODE=false HOST=127.0.0.1 PORT=3100 \
  DATABASE_URL=file:./data/live-186/factory.db \
  SESSION_SECRET=<redacted> FACTORY_SECRET_KEY=<redacted> \
  OPENHANDS_API_KEY=<redacted> GITHUB_TOKEN=<redacted>
npm run operator:create -- --email live-186@example.com --name "Live Operator 186" --role ADMIN --team live186
npm start
# login, create the factory and its GitHub repository row, add the openhands IMPLEMENT agent,
# set specApproval=never, then create the work item through POST /api/app/factories/:uid/work-items
curl -s -X POST "$BASE/api/app/factories/$FACTORY_UID/work-items" -H "Cookie: $SESSION" \
  -H 'content-type: application/json' --data @work-item.json
# poll GET /api/app/runs/:uid and GET /api/app/work-items/:uid
curl -s "$BASE/api/app/runs/1f64430a-20d8-47f5-bd4e-eb3e314246e7" -H "Cookie: $SESSION"
```

The instance is not a production host and was stopped after the run. The target pull request is
left open as the evidence; this record does not merge it.

The `openhands` harness delegates the whole task to one OpenHands Cloud app conversation
(`src/core/harness/live/openhands.ts`), polls the start task and the conversation under the shared
15-minute cap, then reads the diff, commit, test output, and pull request from the conversation's
sandbox. Each recorded run adds the conversation id, the commit SHA, and the non-draft pull
request URL to this table.

Both `openhands` runs provide those rows: a terminal `runs` row with the harness id, a non-null
`commit_sha`, and the `DIFF`, `TEST_OUTPUT`, and `LOG` rows in `artifacts` (the worker persists
them through `createArtifact`, `src/core/artifacts.ts`). The other four harnesses would add the
same rows once their credentials or CLIs exist.

### F1a merged-build rerun (2026-12-15, issue #196)

This is the final F1a run. It is recorded in
[docs/evidence/f1a-rerun/merged-15c7416/](evidence/f1a-rerun/merged-15c7416/README.md) and is
acceptance-ready.

- Factory Floor: `15c7416` (`main`, merge of PR #212).
- Target: `tcyber925-del/pm-pilot-todo`, `main`
  `bd7047861e528dc65931ee7634012aaa7560a543`.
- Work item: `cf813c3a-96d2-4cd8-997d-2c63225ca128`, source `MANUAL`, factory
  `fac_01M9WBNMVGNMYHTHENN209AQH8`.
- Task prompt: add a `--version` flag to the `pm-pilot-todo` CLI that prints the package name and
  version, add a focused test, and keep existing commands and behavior unchanged.
- Human SPEC approval: `srev_01M9XDF70J8FQSYRQQ1BPMDVHK`, `APPROVED`, requested and resolved by
  `usr_01M9WBN0NFJSCMT394K770BBV4` (`Live Operator 196`, `is_synthetic=0`) at
  `2026-12-15T17:57:14.185Z`. The product records the approval as a human action; no login or
  session artifact is retained.
- SPEC PR: #26, created as a draft, then closed and its branch deleted before implementation.
- IMPLEMENT: run `4a8adf0c-cd16-479f-a29a-fd9fa123b82b`, harness `openhands`, `SUCCEEDED`,
  `2026-12-15T17:57:14.430Z` to `17:59:24.208Z`, commit
  `d7c06df063cd629c3b2da3e104925909dcfa6e08`, conversation
  `48ebc509a0db4e0793466fda5225debc`.
- Pull request: #27, `OPEN`, `isDraft=false`, `MERGEABLE`, head `d7c06df`, base `main`, unmerged.
- Local PR row: `e1bc1672-7f85-43eb-9ecf-57ee59f3a59d`, number 27, `status=OPEN`, check
  `adopted #27`.
- Stale-link audit: `pull_request.forge_link_stale` for closed #26, then
  `pull_request.forge_opened` for #27 with `adopted: true`, `from: DRAFT`, `to: OPEN`.
- Artifacts: DIFF `art_01M9XDQTTPNRNS6PBC0E16QGFS` (sha256
  `866c3b7f6ffbd24353865acc67a1abcfb2c332d645d64443187468e2687c6d63`), TEST_OUTPUT
  `art_01M9XDQTTX3Z657FAEE0N74W60` (sha256
  `734f3c4df601f8ccffc1b3111b9e7cec7a1582dd11fb1365ac5b6afe80a1d358`; records
  `57 passed in 0.26s` and the manual `--version` checks), LOG
  `art_01M9XDQTV21Q24Q5H4H9G5CR98` (sha256
  `61651fc8bacce72a967423859117004ab10b6508b95f2be7afd63427369d75bb`), and the second DIFF
  `art_01M9XDQTW1A6R2M1W696BA37MD`.
- Independent verification: target baseline `bd70478` -> `56 passed`; fresh clone at `d7c06df` ->
  `57 passed`; `pm-pilot-todo --version` -> `pm-pilot-todo 0.1.0`, exit 0. The independent diff
  SHA-256 matches the DIFF artifact.
- Negative path: work item `c9312901-1328-4345-a438-bebb047693c7` in factory
  `fac_01M9WDQSRB5TV3E82B369MGZ1M`; run
  `f1f55306-4e86-48f1-a798-8b8cfb046cb2`, harness `openai`, `FAILED` with
  `OPENAI_API_KEY is not set; configure it to run the OpenAI-compatible harness.` No commit, no PR,
  no demo fallback. Its `spec_review` row is an automatic skip, not a human approval.
- Gate on `15c7416`: typecheck 0, lint 0, `npm test` 102 files / 1532 tests passed, build 0.
- Limitations: TRIAGE/SPEC/REVIEW are demo stages; REVIEW runs no test command (#205); the demo SPEC
  still lists unrelated affected files (#206); the OpenHands harness log still says
  `pull request: none` (#203), while the server-side adoption records #27; the adopted row has
  `first_review_at=null` (#213); target #27 is left open and unmerged; the human SPEC approval is a
  real human action but not a third-party check of the target PR, so PR-02 remains Partial.

## Judge

**Not exercised.** The live judge runs only when `LIVE_MODE=true` and the scorer has a `model`
(`scorerUsesLiveJudge`, `src/core/scorers.ts`). It then calls the OpenAI-compatible chat
completions API through `src/core/live/judge.ts`, which requires `OPENAI_API_KEY`. That key is
unset, so every scorer stayed on the deterministic judge and no model-produced verdict exists.

- Scorer id: none claimed.
- Run id: none claimed.
- Result id: none claimed.
- Classification, score, and reasoning: none claimed.

The judge's persistence, redaction, and failure domains are covered by
`tests/unit/live-judge.test.ts` and `tests/unit/live-redaction.test.ts`, which passed in the gate
against stubbed transports. They are not a model-produced verdict and are not counted as one here.

## Outbound

This is the one live capability the environment could exercise. Two real GitHub API calls were
made through the production selection and recording path — `selectSender` from
`src/core/live/senders.ts`, then `recordOutbound` from `src/core/outbox.ts` — against
`tcyber925-del/factory-floor`. The rows were written to a scratch in-memory SQLite database by a
one-off script; the durable evidence is the comment URL and the measured row output below.

| Row | Provider | Status | Error stored | Evidence |
|---|---|---|---|---|
| `obx_01M9BA7VC9QJY085BZYWMGY7BC` | `github` | `SENT` | `null` | [issue #135 comment 7524723889](https://github.com/tcyber925-del/factory-floor/issues/135#issuecomment-7524723889) |
| `obx_01M9BA7W7BFJC2J04RPRRJG89T` | `github` | `FAILED` | `GitHub rejected the comment with status 404: Not Found` | A send to issue `999999999`, which does not exist |

Measured output (`measuredAt` `2026-12-08T17:11:53.463Z`):

```json
{
  "sent": {
    "id": "obx_01M9BA7VC9QJY085BZYWMGY7BC",
    "status": "SENT",
    "error": null,
    "conversationId": "conv_01M9BA7W76A265FT8G78NVGS6P"
  },
  "failed": {
    "id": "obx_01M9BA7W7BFJC2J04RPRRJG89T",
    "status": "FAILED",
    "error": "GitHub rejected the comment with status 404: Not Found",
    "conversationId": "conv_01M9BA7WFMY25H15682WE5F9VQ"
  }
}
```

The `FAILED` error is the stored, redacted form: `recordOutbound` runs the caught error through
`redact(message, [token])` before persisting it (`src/core/outbox.ts`); the outbound body itself is
persisted verbatim. The token does not appear in the row, the message metadata, or this file, and
the guard scans for the known provider token shapes. The Slack sender was **not exercised**
because `SLACK_BOT_TOKEN` is unset; the provider-specific senders and the selection rules are
covered by `tests/unit/live-senders.test.ts` and `tests/unit/outbox.test.ts`.

The one-off script and its in-memory database are not committed, so the `FAILED` row and its
stored error cannot be re-derived from this repository. That is a reproducibility limit of this
record. The `SENT` row is externally verifiable at the comment URL.

## Forge pull requests

**Not exercised.** `forgePrEnabled` (`src/core/live/forge.ts`) needs live mode, a token, a
`GITHUB` code forge, and an https GitHub clone URL. The token is present, and the seed writes
clone URLs of the form `https://github.com/acme/<name>.git` (`src/core/seed.ts`). Those name
repositories this environment does not own: a live attempt would send the token to a third-party
repository and push a branch there. The only safe target would be this repository, which would
mean pushing a branch and opening an extra pull request outside this issue's scope. The local
path remains the behaviour, which is why the feature matrix keeps the GitHub row Partial.

The 2026-12-09 and 2026-12-13 OpenHands runs each opened a pull request from the sandbox; the
local row adopted its URL, number, and `OPEN` status. That exercises the harness's own forge tool,
not `openForgePr` in `src/core/live/forge.ts`; the server-side push/open path remains not
exercised.

## Gates

Every command below was run on this branch after the record and its guard test were added. Exit
codes and counts are the measured output, not a summary from an earlier phase.

| Command | Result |
|---|---|
| `npm run typecheck` | exit 0, no diagnostics |
| `npm run lint` | exit 0, no warnings |
| `npm test` | exit 0, **1263 tests in 95 files**, all passed |
| `npm run build` | exit 0; Vite built `dist/web`, then `tsc --noEmit` passed |
| `npm run test:e2e` | exit 0, **41 passed** (1.2 m) |

`npm run build` also runs `tsc --noEmit`. The E2E command ran the Playwright suite with the
repository's own `playwright.config.ts`; the browser was installed with
`npx playwright install chromium` (Chromium 1254) for this run.

### 2026-12-09 follow-up gates

After the OpenHands live run and the three fixes above, the same commands were run again:

| Command | Result |
|---|---|
| `npm run typecheck` | exit 0, no diagnostics |
| `npm run lint` | exit 0, no warnings |
| `npm test` | exit 0, **1314 tests in 96 files**, all passed |
| `npm run build` | exit 0; Vite built `dist/web`, then `tsc --noEmit` passed |

`npm run test:e2e` was not rerun for this follow-up; the 2026-12-08 result above remains the
latest E2E measurement.

The record is guarded by `tests/unit/live-mode-acceptance.test.ts`: it checks that this file
exists, that every cited path under `src/`, `tests/`, `docs/`, `fixtures/`, `schemas/`, `sdk/`,
`scripts/`, or `.github/` resolves, that the five harness ids and the judge section are present,
and that the outbox ids keep their `obx_` shape. It does not assert that the gates passed, so a
failing gate is still visible in the command output.

## What is still needed

To turn the **not exercised** rows into recorded runs, an operator with the credentials runs the
acceptance again with:

- `OPENAI_API_KEY` and `OPENAI_MODEL` set, for the `openai` harness and the live judge.
- `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL` set, for the `anthropic` harness.
- `claude` or `codex` installed on `PATH`, for the two CLI harnesses.
- The `openhands` row is recorded (2026-12-09 and 2026-12-13); no further credential is needed for
  that row.
- `SLACK_BOT_TOKEN` set, for the Slack outbound row.
- A repository the operator owns, with an https GitHub clone URL, for the server-side forge path.

Until then this record says the four remaining harness rows and the judge claim are unproven in
this environment. The outbound claim is proven for GitHub and unproven for Slack.
