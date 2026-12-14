# PR-03 verification record (separate OpenHands conversation)

**Date:** 2026-12-13 (updated 2026-12-14 for issue #194)

**Worker identity:** a separate OpenHands conversation on branch
`issue/182-independent-verification`, conversation
`091f833bae294772b56597f8b525b220`. This is the same OpenHands fleet as the producing agent, not a
third party. It did not produce the 2026-12-09 OpenHands run. PR-03's technical claim is supported by
this conversation's evidence and by a passing retained external-verification run
([run 49259428085](https://github.com/tcyber925-del/factory-floor/actions/runs/49259428085)), which
GitHub Actions independently produced and retained. That satisfies the first branch of the matrix
rule, so PR-03 is Verified via that artifact (not tamper-evident; the target shares the runner's
trust); a named human or third-party check is optional corroboration, not a blocker. A named
human sign-off is still required for PR-04, whose criterion is human authority. Issue
[#184](https://github.com/tcyber925-del/factory-floor/issues/184)
added a manual external-verification workflow; the retained run
[49108875239](https://github.com/tcyber925-del/factory-floor/actions/runs/49108875239) failed at the
anonymous clone because the target repository is private (section 3). Issue #192 added an optional
read-only `TARGET_REPO_TOKEN` clone path, and run 49259428085 now succeeds and retains the passing log
(section 3).

**Scope of issue [#182](https://github.com/tcyber925-del/factory-floor/issues/182):** the acceptance
is to record the verification attempt and its evidence. Issue #194's retained GitHub Actions run
later supplied the independently produced and retained evidence, so PR-03 is Verified via that
artifact (not tamper-evident; the target shares the runner's trust).

**Factory Floor candidate:** `22f3f61123122409214173fd6654d8a0453ef576` (`origin/main` when this
branch was cut). The pre-F4 branch changed four documentation files (`AGENTS.md`, `README.md`,
`docs/INDEPENDENT_VERIFICATION.md`, and `docs/PRIVATE_RELEASE_EVIDENCE.md`) and no code, so the code
exercised below is `22f3f61`. This PR adds a workflow, its guard test, and documentation on
`issue/184-external-verification-artifact`; it does not change product code.

**Target repository:** `https://github.com/tcyber925-del/pm-pilot-todo`

**Target commit:** `b54457e1df52e0d5e0261aec2c6db3c1079cae9d`; merged head
`f2ddf4cc21d71abe34f3badbf9b97d8b44b1497a`

**Environment:** Local separate-conversation re-run at Factory Floor `22f3f61`: Node v24.22.3,
npm 12.2.2, Python 3.13.15. Retained CI run 49259428085 at Factory Floor `d565b8d` used Python
3.12.16 on the GitHub Actions runner. Playwright Chromium headless shell
158.0.8127.18 was installed with `npm run setup:browsers`; the demo verifier used the system
`/usr/bin/chromium` 156.0.8078.129.

**Environment limits:** no host access, no deployment, no live provider credential, and no
`LIVE_MODE` run against a provider. `bwrap` is not installed, so no command ran inside the live
sandbox. The clone lives in `/tmp/pm-pilot-verify` and is not committed. Nothing was changed in
`pm-pilot-todo` and no external side effect was produced.

## 1. Target commit and ancestry

```console
$ git clone --quiet https://github.com/tcyber925-del/pm-pilot-todo /tmp/pm-pilot-verify
$ cd /tmp/pm-pilot-verify
$ git checkout --quiet b54457e1df52e0d5e0261aec2c6db3c1079cae9d
$ git rev-parse HEAD
b54457e1df52e0d5e0261aec2c6db3c1079cae9d
$ git cat-file -t b54457e1df52e0d5e0261aec2c6db3c1079cae9d
commit
$ git merge-base --is-ancestor b54457e1df52e0d5e0261aec2c6db3c1079cae9d f2ddf4cc21d71abe34f3badbf9b97d8b44b1497a
$ echo $?
0
$ git rev-list --count b54457e1df52e0d5e0261aec2c6db3c1079cae9d..f2ddf4cc21d71abe34f3badbf9b97d8b44b1497a
4
$ git show -s --format='%H %ci %s' b54457e1df52e0d5e0261aec2c6db3c1079cae9d
b54457e1df52e0d5e0261aec2c6db3c1079cae9d 2026-12-09 18:07:46 +0000 Add stats --json test for store containing only a done task
```

The commit exists, is a commit object, and is an ancestor of the merged head, four commits behind
it. This matches the 2026-12-09 record.

The tested commit has no `AGENTS.md`. The test instructions used below come from `AGENTS.md` at
`96e190654e0d20c57f2c66924d1050c6906efc34`, which is an ancestor of the merged head but not of the
tested commit. That commit documents:

```sh
python3 -m venv .venv
.venv/bin/pip install -e . pytest
.venv/bin/python -m pytest -q
```

The package layout and the `pyproject.toml` `[tool.pytest.ini_options] pythonpath = ["src"]`
setting are unchanged between the tested commit and that `AGENTS.md`, so the command applies.

## 2. Independent re-run of the recorded diff

```console
$ cd /tmp/pm-pilot-verify
$ python3 -m venv .venv
$ .venv/bin/python -m pip install --quiet --upgrade pip
$ .venv/bin/pip install -e . pytest
Successfully installed iniconfig-2.3.1 packaging-26.4 pluggy-1.7.0 pm-pilot-todo-0.1.0 pygments-2.21.0 pytest-9.2.0
$ .venv/bin/python --version
Python 3.13.15
$ .venv/bin/python -m pytest -q
.......................................                                  [100%]
39 passed in 0.23s
```

A second run of the same command produced:

```console
$ .venv/bin/python -m pytest -q
.......................................                                  [100%]
39 passed in 0.20s
```

**Observed counts:** 39 passed, 0 failed, 0 errors. This reproduces the producing conversation's
reported `39 passed in 0.23s` exactly. The suite was re-run by a separate conversation in the same
OpenHands fleet on the exact tested commit. This is an additional record, not third-party
corroboration; the retained GitHub Actions run 49259428085 is the independent evidence that
satisfies the first branch of the matrix rule.

## 3. External CI verification artifact (issue #184)

Issue #184 asked for an independently produced, retained CI artifact: a manual GitHub Actions
workflow that re-runs the recorded diff at the pinned commit and uploads the test log. The workflow
is [`.github/workflows/external-verification.yml`](../.github/workflows/external-verification.yml).
It is `workflow_dispatch` only, requests `contents: read`, and reads at most the optional read-only
`TARGET_REPO_TOKEN` repository secret (see below). Its inputs default to the recorded target
(`tcyber925-del/pm-pilot-todo`), commit
(`b54457e1df52e0d5e0261aec2c6db3c1079cae9d`), expected ancestor
(`f2ddf4cc21d71abe34f3badbf9b97d8b44b1497a`), and test command (`python -m pytest -q`).

**Optional read-only credential (issue #192).** A private target can be cloned when the repository
secret `TARGET_REPO_TOKEN` is set. Use a fine-grained token limited to the target repository with
only `Contents: read`; add it under Settings → Secrets and variables → Actions as
`TARGET_REPO_TOKEN`. The workflow passes it to the clone step and to the separate redaction step,
and to no step that runs target code. The clone reads it through a `GIT_ASKPASS` helper
that reads the token from the environment, so it never appears in the clone URL or a command line.
The helper is deleted when the clone script exits (and again by the step after the timeout). A first
`always()` step, `Clear stale external verification state`, removes the secure directory, target
checkout, venv, upload stage, marker, log, pip-freeze, and install log before setup, so a persistent
runner cannot carry stale state into a run. A
separate `always()` step, `Redact the external verification log`, runs after the clone and before the
summary and artifact. It replaces the literal token with `<redacted>` using Python, never echoes the
token, and writes `$RUNNER_TEMP/external-verification.redacted` only when the log exists. On any
redaction error it overwrites the log with `log withheld: redaction failed` and leaves the marker
absent. The clone log and the askpass helper live under a `0700` directory, and the log is created
owner-only (`umask 077`) because it can hold the token until redaction. A hard SIGKILL on a
persistent runner can leave the helper or log behind, so the workflow assumes an ephemeral runner.
The target still shares the runner's user. The summary and artifact
fail closed: without the marker the summary says the log was withheld, and the upload stage copies
only `pip-freeze.txt`. The install and test steps scrub `TARGET_REPO_TOKEN` and
`GIT_ASKPASS` along with the other variables. When the secret is absent the clone is anonymous, as
before, and a failed clone appends guidance to the log. Run 49259428085 dispatched with the read-only
credential and succeeded, retaining the passing log (below).

The workflow clones `https://github.com/<repo>.git` anonymously by default (or with the optional
`TARGET_REPO_TOKEN` through `GIT_ASKPASS`) into `$RUNNER_TEMP`, checks out the
pinned SHA, requires `git merge-base --is-ancestor <sha> <expected_ancestor>`, and rejects a
dispatch whose `repo`, `sha`, `expected_ancestor`, or `test_command` differs from the recorded
values, so the inputs are a visible interface rather than a way to change the evidence. It installs
the target plus pytest into an isolated venv and runs the test command with `GITHUB_TOKEN`,
`ACTIONS_RUNTIME_TOKEN`, the OIDC request tokens, and the runner's `GITHUB_ENV`, `GITHUB_PATH`,
`GITHUB_OUTPUT`, `GITHUB_STEP_SUMMARY`, and `GITHUB_STATE` file-command variables removed from the
target's direct process. The scrub uses absolute `/usr/bin/env`, `/bin/sh`, `/usr/bin/tee`, and
`/usr/bin/timeout`, so the target cannot hijack those lookups through the venv PATH. That scrub is
defense-in-depth, not a sandbox: the target still shares the runner, can enumerate `$RUNNER_TEMP`, and
can rewrite the log or poison the venv before `pip freeze`.
The target is trusted only as the user's pinned repository; the log is not tamper-evident. A
container or separate job with output staged outside the target's writable area would be stronger.
This workflow does not do that. The earlier anonymous runs could not clone the private target, and
run 49259428085 now clones it with the read-only `TARGET_REPO_TOKEN`, but that credential is for the
target, not a sandbox; an untested container step would not improve the retained evidence. The step
summary escapes the copy of the log it renders, which prevents accidental markdown or HTML in that
copy. It does not prevent a target from writing
to the runner's file-command files directly: they live under `$RUNNER_TEMP`, and the scrub only
removes their environment variables. The step summary embeds at most the last 60 KB of the log at a
UTF-8 character boundary and marks a truncated copy; the artifact keeps the full log. It writes the
command, SHA, Python version, and test output to `external-verification.log` and the step summary,
and uploads the log plus `pip freeze` as the `external-verification-log` artifact for 90 days. The
clone, install, and test steps each have a step timeout and an inner `/usr/bin/timeout -k 10` that
fires first, so a hung step is killed before the step timeout and the script can still close the log
fence and write the exit status. Their step timeouts sum to 13 minutes inside the 15-minute job
budget, leaving room for the summary and artifact upload.
`tests/unit/external-verification-workflow.test.ts` guards the manual-only trigger, read-only
permissions, all four pinned inputs and their validation before the clone, the anonymous clone path,
the optional `TARGET_REPO_TOKEN` clone path (clone-step-only credential use, `GIT_ASKPASS`
creation and removal, no token in the URL, separate `always()` redaction step, `<redacted>`
replacement, withheld-on-error message, marker gate on the summary and artifact, missing-secret
guidance), the clone log fence, `set +e` ordering before the clone and install timeouts, one shared
scrub list applied to the install and test steps, clone/install/test timeouts and log closure, the
job budget, the bounded step summary, and artifact retention.

The target install is not version-pinned (`pip install -e . pytest`); `pip freeze` records what was
actually installed, so each run is auditable but not fully reproducible. The separate conversation's
local re-run used Python 3.13.15, while the workflow pins Python 3.12; the retained CI run
49259428085 used 3.12.16, matching the pin. The logs record the actual versions, so the difference
between the local re-run and the CI run is auditable.

The workflow was dispatched from the pull-request branch eleven times: at `5f8c45b` (run
`49091466403`, the run the review questioned), at `56bd471` (run `49093607534`), at `0478e77` (run
`49094569993`), at `39a1fc3` (run `49095585584`), at `7209322` (run `49096596899`), at `ee11b3c`
(run `49098429519`), at `6e8afcd` (run `49099376194`), at `c42c6e4` (run `49100209440`), at
`68bf453` (run `49103692874`), at `3e037bb` (run `49107744921`), and at `05d523e`, the last commit
touching the workflow (run `49108875239`). The documented default-branch restriction did not block
any dispatch in this repository. The commit after `05d523e` changes only the docs; PR #185's head CI
run covers the final head. A later dispatch from `main` at `d565b8d`, after issue #192 merged the
read-only credential path, is the passing run recorded below. The run at `05d523e` is retained as
history:

| Item | Observed value |
|---|---|
| Run | [External verification run 49108875239](https://github.com/tcyber925-del/factory-floor/actions/runs/49108875239) |
| Event / branch / workflow commit | `workflow_dispatch` / `issue/184-external-verification-artifact` / `05d523ebdf19b61a37f666f95181070698c41c9d` |
| Conclusion | `failure` at `Clone the target and verify the pinned SHA`; the install and test steps were skipped, and the summary and upload steps ran so the log was retained |
| Artifact | `external-verification-log` (id `16674405808`, 561 bytes), created 2026-12-13T12:21:33Z, expires 2027-03-13T12:21:24Z (90 days) |

The PR review questioned whether a `workflow_dispatch` run can exist when the workflow file is not
on the default branch. The retained run is the direct record; a reviewer can confirm it through the
run and artifact links above, or with the two API calls below. The transcript is a convenience, not
the only evidence. The run's `event` and `head_branch` fields are server-assigned; the workflow file
on the branch cannot set them. The API returns for the retained run `49108875239`:

```console
$ curl -s -H "Authorization: Bearer $GITHUB_TOKEN" \
    https://api.github.com/repos/tcyber925-del/factory-floor/actions/runs/49108875239 \
  | jq '{event, head_branch, head_sha, status, conclusion}'
{
  "event": "workflow_dispatch",
  "head_branch": "issue/184-external-verification-artifact",
  "head_sha": "05d523ebdf19b61a37f666f95181070698c41c9d",
  "status": "completed",
  "conclusion": "failure"
}
$ curl -s -H "Authorization: Bearer $GITHUB_TOKEN" \
    https://api.github.com/repos/tcyber925-del/factory-floor/actions/runs/49108875239/artifacts \
  | jq '.artifacts[] | {name, size_in_bytes, expires_at}'
{
  "name": "external-verification-log",
  "size_in_bytes": 561,
  "expires_at": "2027-03-13T12:21:24Z"
}
```

The workflow file is absent from `b2ceebb`; the run's `event` and `head_branch` fields, plus the
artifact, are the direct evidence that the dispatch and retention happened. The earlier run
`49091466403` (at `5f8c45b`) returns the same event and branch fields.

The retained log records the exact blocker and now closes the fenced block on the failure path:

```console
$ git clone https://github.com/tcyber925-del/pm-pilot-todo.git
+ GIT_TERMINAL_PROMPT=0
+ git clone --quiet https://github.com/tcyber925-del/pm-pilot-todo.git /home/runner/work/_temp/external-verification-target
fatal: could not read Username for 'https://github.com': terminal prompts disabled
clone or ancestry check failed with exit status 128
```

`tcyber925-del/pm-pilot-todo` is private: an unauthenticated
`GET https://api.github.com/repos/tcyber925-del/pm-pilot-todo` returns `404`, and an anonymous clone
cannot prompt for credentials on a runner. That run was dispatched before the optional credential
existed, and the workflow then held no target credential, so it could not clone the target. It stays
in this record as history: it records a blocked clone, not a passing re-run. The workflow now
supports the optional read-only `TARGET_REPO_TOKEN` described above, and run `49259428085` dispatched
with it and passed.

### Passing run 49259428085

Issue [#192](https://github.com/tcyber925-del/factory-floor/issues/192) added the optional
read-only credential, and issue [#194](https://github.com/tcyber925-del/factory-floor/issues/194)
records the first successful retained run. It was dispatched from `main` at `d565b8d`, the merge of
PR #193, which closed issue #192.

| Item | Observed value |
|---|---|
| Run | [External verification run 49259428085](https://github.com/tcyber925-del/factory-floor/actions/runs/49259428085) |
| Event / branch / workflow commit | `workflow_dispatch` / `main` / `d565b8d6ab71fd10726cc79c85eef2a65fae303b` (attempt 1) |
| Conclusion | `success`; the clone, install, and test steps ran and the summary and upload steps retained the log |
| Artifact | `external-verification-log` (id `16737592460`, 2,337 bytes zipped), created 2026-12-14T09:56:06Z, expires 2027-03-14T09:55:52Z (90 days) |
| Target | `tcyber925-del/pm-pilot-todo` at `b54457e1df52e0d5e0261aec2c6db3c1079cae9d`, an ancestor of `f2ddf4cc21d71abe34f3badbf9b97d8b44b1497a` |
| Command / result | `python -m pytest -q` on Python 3.12.16 → `39 passed in 0.23s` |
| Log | `external-verification-49259428085.txt`, 10,676 bytes, SHA-256 `d650a28e7aae800404ef4e5bda74ca8212402f5efba316516ceae826f1795bb9` |
| Pip freeze | `pip-freeze.txt`, 195 bytes, SHA-256 `171b1cd81a6526b779451a5015bb49d39f153c03d96761bb9e02bb484d811ed5` |
| Token scan | no `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`, `x-access-token`, `Authorization`, `Bearer`, or `TARGET_REPO_TOKEN` marker |

The exact log and `pip freeze` are committed byte-for-byte under
[`docs/evidence/live-186/external-verification-49259428085/`](evidence/live-186/external-verification-49259428085/);
the log uses the sanctioned `.txt` evidence filename, and its bytes and SHA-256 are
unchanged. The run, artifact, target, command, result, byte lengths, SHA-256 values, and token-scan
result are in
[`external-verification-49259428085.json`](evidence/live-186/external-verification-49259428085.json).
`tests/unit/external-verification-workflow.test.ts` guards the run record and the committed hashes.
The artifact is independently produced and retained by GitHub Actions, and it records a passing
re-run. That satisfies the first branch of the matrix rule, so PR-03 is Verified via that artifact
(not tamper-evident; the target shares the runner's trust). A named human or third-party check is
optional corroboration, not a blocker.

## 4. Factory Floor negative verification case

The negative cases were run on the Factory Floor candidate `22f3f61`.

### Demo verifier reports BLOCKED

```console
$ npx vitest run tests/unit/demo-harness.test.ts -t "verify reports BLOCKED" --reporter=verbose
 ✓ tests/unit/demo-harness.test.ts > demo harness > verify reports BLOCKED when no start command is documented, never a pass 49ms
 ✓ tests/unit/demo-harness.test.ts > demo harness > C2: verify reports BLOCKED when no real Playwright drive can run 584ms
 Test Files  1 passed (1)
      Tests  2 passed | 22 skipped (24)
```

Both cases assert `status === 'BLOCKED'` and `error === 'verification unavailable'`. The second
case starts a process that never serves the documented URL, so the verifier cannot drive the app
and refuses to report a pass.

### Unavailable live harness fails the run

```console
$ npx vitest run tests/unit/worker.test.ts -t "unavailable live harness" --reporter=verbose
 ✓ tests/unit/worker.test.ts > orchestrator worker > an unavailable live harness fails with an error event instead of throwing out of the worker 73ms
 Test Files  1 passed (1)
      Tests  1 passed | 26 skipped (27)
```

```console
$ npx vitest run tests/unit/worker.test.ts -t "real live harness lacks its credential" --reporter=verbose
 ✓ tests/unit/worker.test.ts > orchestrator worker > fails a run when a real live harness lacks its credential 78ms
 Test Files  1 passed (1)
      Tests  1 passed | 26 skipped (27)
```

The first asserts the run is `FAILED` with a `Harness unavailable` error event and a run error
instead of an exception escaping the worker. The second sets `LIVE_MODE=true` without
`OPENAI_API_KEY`; the real harness probe reports unavailable, the run is `FAILED`, and the error
detail names `OPENAI_API_KEY`. No provider request is made.

### Positive control

```console
$ npx vitest run tests/unit/demo-harness.test.ts -t "verify reports SUCCEEDED" --reporter=verbose
 ✓ tests/unit/demo-harness.test.ts > demo harness > C2: verify reports SUCCEEDED only after a real Playwright drive 1039ms
 Test Files  1 passed (1)
      Tests  1 passed | 23 skipped (24)
```

With a real app and Chromium present, the verifier reaches `SUCCEEDED` and produces a
`SCREENSHOT` artifact. A pass is therefore not unconditional: the BLOCKED cases above are not
passing by accident.

## 5. Full repository gate on the candidate

The gate was run in the working clone at `/workspace/project/factory-floor`; the commands below are
self-contained from a fresh clone at the code SHA.

```console
$ git clone --quiet https://github.com/tcyber925-del/factory-floor /tmp/factory-floor-verify
$ cd /tmp/factory-floor-verify
$ git checkout --quiet 22f3f61123122409214173fd6654d8a0453ef576
$ npm ci
$ npm run typecheck
$ echo $?
0
$ npm run lint
$ echo $?
0
$ npm test
 Test Files  100 passed (100)
      Tests  1477 passed (1477)
   Duration  386.38s (tests 87%, import 12%, transform 1%)
$ npm run build
✓ built in 4.90s
$ echo $?
0
$ npx playwright test tests/e2e/gates.spec.ts --reporter=list
  ✓  1 [chromium] › tests/e2e/gates.spec.ts:29:1 › approving the spec advances the item and opens a pull request (4.6s)
  ✓  2 [chromium] › tests/e2e/gates.spec.ts:47:1 › a viewer sees no gate controls (3.2s)
  ✓  3 [chromium] › tests/e2e/gates.spec.ts:63:1 › the gate endpoints require a session, not just a request (19ms)
  3 passed (12.3s)
```

`npm run build` runs `vite build && tsc --noEmit`. All five checks exited 0.

Issue #184 re-ran the gate on `issue/184-external-verification-artifact` at the PR #185 head with the
workflow and its guard test added: `npm run typecheck` exit 0, `npm run lint` exit 0, `npm test`
**1490 tests in 101 files** all passed, `npm run build` exit 0, and `npx playwright test
tests/e2e/gates.spec.ts --reporter=list` **3 passed**. The added files are a workflow, its guard
test, and documentation; no product code changed on this branch.

The PR's final-head CI run is the CI record for this branch; see the checks on
[PR #185](https://github.com/tcyber925-del/factory-floor/pull/185). The product-code gate was run
locally at `22f3f61`, and this branch adds a workflow, its guard test, and documentation; no product
code changed, so the code result does not change.

## Conclusion

The separate-conversation re-run and the negative cases are recorded evidence on the tested versions:

- the recorded target diff's suite was re-run by a separate OpenHands conversation at `b54457e1` and
  reproduced `39 passed in 0.23s` (repeat: `39 passed in 0.20s`);
- the demo verifier returns `BLOCKED`, never a pass, when the start command or a real browser drive
  is unavailable;
- a run whose live harness is unavailable or lacks its credential ends `FAILED` with an error
  event rather than appearing successful;
- the candidate passes typecheck, lint, 1477 tests, build, and the gates E2E spec;
- an external-verification workflow run is retained as
  [run 49259428085](https://github.com/tcyber925-del/factory-floor/actions/runs/49259428085) with
  the `external-verification-log` artifact; it succeeded, re-ran the pinned target diff, and
  retained `39 passed in 0.23s`. The earlier
  [run 49108875239](https://github.com/tcyber925-del/factory-floor/actions/runs/49108875239) stays
  as history: it failed at the anonymous clone because the target repository is private.

**Status: PR-03 is Verified via the retained GitHub Actions artifact; the log is not tamper-evident.**
The artifact is independently produced and retained, satisfying the first branch of the matrix rule. A
named-human check is optional corroboration, not a blocker. The exact log and `pip freeze` are
committed under `docs/evidence/live-186/external-verification-49259428085/`. The earlier blocked run
is history. A self-authored shell transcript, or a log the same conversation saves itself, is not
sufficient on its own; this run is independently produced and retained by GitHub Actions.

**Limitations:** this PR-03 record did not exercise live-harness runtime. `openhands` live runtime is
now recorded under PR-02; the other four harnesses and the judge remain unproven. The browser
verifier is a demo-harness stage and default agents exclude `VERIFY`. The negative cases are
in-process and make no provider request. This is a separate OpenHands conversation's
record; it is the same fleet, not a third party. The external-verification run and artifact are
produced by GitHub Actions and the retained run passes, so PR-03 is Verified via that artifact (not
tamper-evident; the target shares the runner's trust); a named-human check is optional corroboration,
not a blocker. PR-02 has a
recorded run and a retained owner inspection comment on target PR #21 at commit `a9fe7733`
([comment 7679793667](https://github.com/tcyber925-del/pm-pilot-todo/pull/21#issuecomment-7679793667),
[pr21-owner-inspection.json](evidence/live-186/pr21-owner-inspection.json)), but the same account
operates this agent, so the check is not independently distinguishable. PR-02 remains Partial and a
third-party or human-distinguishable check is the remaining gap. PR-04's named-human sign-off remains
open.
