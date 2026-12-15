# F1a live rerun — merged build `15c7416`

This is the acceptance evidence for issue #196. It records a controlled live run on the merged
release candidate, a real human SPEC approval, a clean target baseline, and a negative path that
visibly fails.

## Result

F1a is acceptance-ready on this build.

- Factory Floor: `15c7416` (`main`, merge of PR #212)
- Target: `tcyber925-del/pm-pilot-todo`, `main` `bd7047861e528dc65931ee7634012aaa7560a543`
- Target PR: [#27](https://github.com/tcyber925-del/pm-pilot-todo/pull/27), `OPEN`,
  `isDraft=false`, head `d7c06df063cd629c3b2da3e104925909dcfa6e08`, base `main`, unmerged
- Work item: `cf813c3a-96d2-4cd8-997d-2c63225ca128`
- IMPLEMENT run: `4a8adf0c-cd16-479f-a29a-fd9fa123b82b`, harness `openhands`, `SUCCEEDED`
- Conversation: `48ebc509a0db4e0793466fda5225debc`
- Local PR row: `e1bc1672-7f85-43eb-9ecf-57ee59f3a59d`, number 27, `status=OPEN`, URL #27

## Human gate

The SPEC was approved by the operator user `usr_01M9WBN0NFJSCMT394K770BBV4`
(`Live Operator 196`, `is_synthetic=0`) at `2026-12-15T17:57:14.185Z`. The approval row is
`srev_01M9XDF70J8FQSYRQQ1BPMDVHK`, `status=APPROVED`, with both `requested_by` and `resolved_by`
set to that user. The worker did not call the approval route or substitute a synthetic fixture.
The product records the approval as a human action: `resolved_by` is the operator user and
`is_synthetic=0`. The retained evidence does not include a browser session or login artifact, so
the human-gate claim rests on the product's recorded review row and user row, not on a captured
login trace.

## Stale-link path

The SPEC stage created draft PR #26. It was closed and its branch deleted before implementation.
The local PR row still pointed at #26 when the IMPLEMENT run started. The audit trail shows the
reconciliation:

- `pull_request.forge_link_stale` for #26, state `closed`
- `pull_request.forge_opened` for #27, `adopted: true`, `from: DRAFT`, `to: OPEN`
- local row number 27, `status=OPEN`, check `adopted #27`

This is the first run where a closed spec PR was cleared and a clean implementation PR was adopted
without a spec file in the target diff.

## Independent verification

The target baseline `bd70478` passed `56` tests. A fresh clone at PR head `d7c06df` passed `57`
tests, and `pm-pilot-todo --version` printed `pm-pilot-todo 0.1.0` with exit 0. The independent
`git diff origin/main...HEAD` SHA-256 matches the IMPLEMENT DIFF artifact exactly:

```
866c3b7f6ffbd24353865acc67a1abcfb2c332d645d64443187468e2687c6d63
```

The target diff is two files, `+25/-0`: `src/pm_pilot_todo/cli.py` and `tests/test_cli.py`.
No spec file is in the diff.

## Negative path

A separate factory (`Negative Path 196`, `63e4a47d-c4b7-4a76-b91f-e64a746ecee5`) has
`specApproval=never` and an IMPLEMENT agent with harness `openai` and no `OPENAI_API_KEY`.
Work item `c9312901-1328-4345-a438-bebb047693c7` routed straight to IMPLEMENT and failed:

- Run `f1f55306-4e86-48f1-a798-8b8cfb046cb2`, `status=FAILED`, harness `openai`
- Error: `OPENAI_API_KEY is not set; configure it to run the OpenAI-compatible harness.`
- No commit, no PR, no demo fallback
- Work item stayed `IMPLEMENT / FAILED / NONE`
- Its `spec_review` row is an automatic skip (`APPROVED`, `resolved_by: null`, comment
  "Spec skipped by foreman decision (§8.5)."), not a human approval

## Gate

On `15c7416`:

- `npm run typecheck` — 0
- `npm run lint` — 0
- `npm test` — **102 files / 1532 tests passed**
- `npm run build` — 0

## Limitations

- TRIAGE, SPEC, and REVIEW used the demo harness. Only IMPLEMENT used OpenHands.
- The REVIEW stage still runs no configured test command; independent tests are the record
  (issue #205).
- The demo SPEC still lists unrelated affected files; the implementation prompt is the source of
  truth (issue #206).
- The OpenHands harness log still says `pull request: none`; the orchestrator adopted #27 by branch
  on the server side (issue #203). The local PR row is correct, so this run does not depend on the
  harness log.
- `first_review_at` is null for the adopted #27 row even though its status is `OPEN`; this affects
  review-stage metrics, not the F1a consistency claim (issue #213).
- Target PR #27 is left open and unmerged as evidence. The target has no CI, so local tests are the
  record.
- The human SPEC approval is a real human action recorded by the product, but it is not a
  third-party check of the target PR. PR-02 in `docs/PRIVATE_RELEASE_EVIDENCE.md` therefore remains
  Partial; this run does not claim otherwise.
- No secret values were found in the committed evidence.
