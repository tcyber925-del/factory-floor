# F1a live rerun — merged build `eb8b42e`

This is the F1a evidence for issue #196 on the merged `a80e148` build plus the
worktree-lifecycle fixes in PR #239. It records a real human SPEC approval, a
clean target baseline, a live OpenHands implementation, a clean review with the
configured tests, and a negative path that visibly fails.

## Result

F1a is acceptance-ready on the merged build `eb8b42e` (merge of PR #239 on
`a80e148`). PR #239 is merged; agents did not merge it. The target PR #29 is
merged at `87ada0f`. The factory work item is `COMPLETE`; the human review was
approved and the target PR merged.

- Factory Floor: `eb8b42e` (`main`, merge of PR #239); base `a80e148`; code commits `b098734`, `34fae5e`, `02dddee`
- Target: `tcyber925-del/pm-pilot-todo`, baseline
  `bd7047861e528dc65931ee7634012aaa7560a543`; test config `4ce8f00` on `main`
  (a tracked `factory.config.json`, added as test setup)
- Work item: `6736eb9e-9876-4542-b9ad-93e489d135ee`
- SPEC run: `a353ba15-94a6-45bb-9256-b5c2dea13760`, harness `openhands`,
  `SUCCEEDED`, commit `9888da648f5f40893be74137ee9c80d811ffc791`
- Target PR: [#29](https://github.com/tcyber925-del/pm-pilot-todo/pull/29),
  `MERGED` at `87ada0f868da2be4c9d08ef249f669095eeab865`, head `35da81c`;
  the factory's last run commit `50f248f5b9ab40996fea50095a14889efac9c1ac`;
  base `main`
- Final IMPLEMENT run: `05103316-c88a-4b13-b8b7-bdb28102afc9`, harness
  `openhands`, `SUCCEEDED`, commit `50f248f5b9ab40996fea50095a14889efac9c1ac`
- REVIEW run: `729d7c69-326d-40ac-a20b-10cf8ae8832c`, harness `demo`,
  `SUCCEEDED`, `61 passed`, no findings
- Local PR row: number 29, `status=OPEN`, URL #29

## Human gate

The SPEC was approved by the operator user `usr_01MA7TXP40ZCV2KQNAP800QXYH`
(`F1A Live Operator`, `f1a-operator@example.com`, `is_synthetic=0`) at
`2026-12-19T20:17:19.406Z`. The approval row is
`srev_01MA7VPWK84CX2PJ0YC1GNFN2Y`, `status=APPROVED`, with both `requested_by`
and `resolved_by` set to that user. The worker did not call the approval route
or substitute a synthetic fixture.

The operator signed in through the live email/password form. The approve-spec
request returned 200. The F1A-E1 login defect from the earlier evidence does not
recur on this build.

The PR review was approved by the human operator on `2026-12-18` (the
conversation record) and recorded as a work item message
`conv_01MA8MEGASGEC6HD1XJWKWGNYJ` (`USER`, posted through the operator session).
The human merged the target PR at `87ada0f`; the factory work item moved to
`COMPLETE`.

## Implementation and review

The first IMPLEMENT attempt, `f3fcd9e2-2f08-490e-a923-539907e6a96e`, failed
with `workspace setup failed` because the kept SPEC worktree was still checked
out on the worker branch. The retry,
`fd95cfa8-1307-4afd-8550-5d9e436f3fdf`, succeeded with commit
`37a332af4e2add39f01a3ceafd48e9c9577e89e1`. Two revision runs followed:
`86921e4c-2a74-4133-bce5-af173422d492` (commit
`61604258b5626d13ef41ecd7b23e6a114a482b1e`) and
`05103316-c88a-4b13-b8b7-bdb28102afc9` (commit
`50f248f5b9ab40996fea50095a14889efac9c1ac`). The extra revisions came from the
review loop described below, not from a failed harness.

A later IMPLEMENT run, `f0c00e4e-c463-41db-871d-e93e78ca7b00`, failed with
`The OpenHands IMPLEMENT run left HEAD at its starting commit; a new commit is
required.` The implementation was already complete at that point, so the run
correctly refused to claim a change. It is not the negative-path evidence.

The first three REVIEW runs (`f39eca51-7929-4b4f-80dc-d4394555c6ef`,
`6ac65b87-eb1a-4753-8ba7-d71d6e74d07c`, `4e08622f-8883-424a-91b9-3d9090e4dbb4`)
blocked with `no test command is configured`. The demo REVIEW reads
`factory.config.json` from the base commit, not from the branch worktree, so an
untracked local config was invisible. Target `main` now tracks the config at
`4ce8f00`; the fourth REVIEW run, `729d7c69-326d-40ac-a20b-10cf8ae8832c`,
succeeded with:

```
$ /workspace/project/factory-floor/data/f1a-a80e148/repos/pm-pilot-todo/.venv/bin/python -m pytest -q
.............................................................            [100%]
61 passed in 0.37s
```

The review artifact says `Review clean`, `Changed files: 3`, `Findings: None`.
This is an improvement over the earlier evidence, where the demo REVIEW ran no
test command (F1A-E9).

## Independent verification

A detached worktree at the factory run's `50f248f` ran `pytest -q` -> **61
passed**. The merged target main `87ada0f` ran **62 passed**. The version check
on the merged target printed `pm-pilot-todo 0.1.0` with exit 0:

```
$ PYTHONPATH=src .venv/bin/python -m pm_pilot_todo --version
pm-pilot-todo 0.1.0
$ echo $?
0
```

The factory run's diff at `50f248f` is three files, `+182/-0`: the spec document
`docs/factory/6736eb9e-spec.md`, `src/pm_pilot_todo/cli.py`, and
`tests/test_cli.py`. The target PR head `35da81c` adds a test commit, and the
merged target main `87ada0f` is three files, `+194/-0`. The spec document is in
the diff because the factory was configured with `specPullRequest: true`;
F1A-E5 remains the tracking issue for that design.

## Negative path

Work item `c2f1f63d-67e6-4aa9-b389-65c0a89bc524` routed straight to IMPLEMENT
with an `openai` agent and no `OPENAI_API_KEY`. Run
`4c9caff1-f0d9-4a5f-8423-000150fe1fa8`:

- `status=FAILED`, harness `openai`, no commit, no PR
- Error: `OPENAI_API_KEY is not set; configure it to run the OpenAI-compatible harness.`
- No demo fallback occurred
- The work item stayed `IMPLEMENT / FAILED / NONE`

## Gate

On the merged build `eb8b42e`:

- `npm run typecheck` — 0
- `npm run lint` — 0
- `npm test` — **105 files / 1694 tests passed**
- `npm run test:e2e` — **45 passed** (Playwright, Chromium)

The full unit suite includes the three new worker tests: the kept IMPLEMENT
worktree is detached before REVIEW, an untracked factory config is copied into
a new worktree, and a config-copy failure keeps the run alive. All three tests
fail without their fix.

## Limitations

- TRIAGE and REVIEW used the demo harness. SPEC and IMPLEMENT used OpenHands.
- The demo REVIEW reads the test command from the base commit. The target main
  now tracks `factory.config.json`; an untracked local config is still ignored
  by design, so the config must stay tracked.
- The factory work item is `COMPLETE`; the human PR review was approved and the
  target PR #29 was merged at `87ada0f` by the human. Agents did not merge.
- The target branch `factory/6736eb9e-add-a-version-flag-to-the-pm-pilot-todo`
  remains on the remote after the merge; delete it if desired.
- The spec document is in the target diff (`specPullRequest: true`); F1A-E5
  remains open.
- The target has no CI; local tests are the record.
- The run-time OpenHands key lived in `/tmp/f1a.env`, which was removed after
  the run. The current server reports the harness as unavailable; the run
  artifacts in the database are the record. No secret values are in this
  evidence.
- The human SPEC approval is a real operator login and click. The PR review
  approval is the operator's explicit decision, recorded as a work item
  message; it is not a third-party check of the target PR.
