# End-to-end workflow reference

Use this checklist with `SKILL.md` and `references/prompts.md`. `SKILL.md` explains why each step
exists; this file is the order and the hand-off points.

## 0. Preflight

- `OPENHANDS_API_KEY` is set in the coordinator.
- `fleet.py dispatch --dry-run` for the first issue; confirm quota.
- For every issue, run the readiness gate and record the source:

  ```bash
  gh api "repos/<owner>/<repo>/issues/<n>" -q .body > /tmp/issue.md
  python3 .agents/skills/parallel-issue-fleet/scripts/fleet.py readiness --body /tmp/issue.md
  ```

  Exit 0 is dispatchable. `source: "triage"` is an independent check; `source: "written"` is
  not, because the worker read the same text. A `ready: false` result is the only hard stop.
- Build the dependency graph and waves. Parallelise only file-disjoint, dependency-free issues.
- Record the plan in `.fleet/ledger.json` through `dispatch`.

## 1. Dispatch one worker per issue

- `fleet.py dispatch --repo <owner/name> --issue <n> --slug <slug> --base <base>`.
- Own sandbox is the default. Confirm every worker has a different `sandbox_id`.
- If quota is exhausted, `--fallback` shares one sandbox and creates one worktree per worker.
  The brief requires `cd <worktree>` first, but `cd` is an instruction, not enforcement.
- Keep the fleet at four provisioned workers unless `--max-workers` says otherwise.
- The worker brief carries the issue, the acceptance criteria, the branch, the repository rules
  (`AGENTS.md`), the verification commands, the non-draft PR requirement, and the
  no-merge/no-force-push constraints.

## 2. Verify isolation

- `fleet.py status`; `sandbox_collisions` must be empty.
- For shared-sandbox workers, `fleet.py verify-isolation` (exit 11 means a base repo was
  modified).
- Never enter a worker's sandbox to review it.

## 3. Review

- `fleet.py diff --conv <id>` for the whole changeset, `--path` for one file. A
  `degraded: true` result means file contents are unavailable; read the patch from the PR.
- Review against the issue's acceptance criteria. If `readiness.source == "written"`, say in
  the report that the criteria were not independently established.
- Run the repository's full gate yourself in a clean checkout: typecheck, lint, test, build.
  Do not rely on the worker's report alone. For UI or browser work, run the repository's E2E
  target as well.
- Check CI and the advisory `review` check. A green `opencode-review` run does not by itself
  prove a review was posted; look for a bot comment newer than the head, or the `review`
  check result.

## 4. Rerun a fix in the same worker sandbox

- Send corrections with `fleet.py followup --conv <id> --message "<finding>"`.
- Reuse the same conversation and sandbox. Do not create a replacement worker and do not edit
  the worker's branch yourself.
- Keep the message non-empty. A message read from a file under `/tmp` can be lost across a
  container reset, and `send-message` still returns success. Pass the text inline and assert
  its length before sending.
- After sending, confirm `execution_status: running`. If it is `finished` immediately, read the
  stored `MessageEvent` text; an empty message makes the agent repeat its final response.
- Re-review the new head and rerun the gate.

## 5. Integrate

- Merge is a human action; the coordinator must not merge. Merge one PR at a time, in
  dependency order, and re-run the gate after each merge.
- Unblock the next wave only after the dependency is merged.

## 6. Clean up after merge

- Own-sandbox worker: `fleet.py delete --conv <id>` removes the conversation, its sandbox, and
  its worktree.
- Shared-sandbox worker: `fleet.py delete --conv <id>` removes only the conversation. Remove
  the worktree in the shared sandbox explicitly (`git worktree remove <path>`), then
  `git worktree prune`. Do not delete a sandbox another worker still uses.
- Delete the remote `issue/<n>-*` branch once the PR is merged or abandoned.
- `fleet.py delete --all` clears every ledger worker; it does not delete remote branches.
- Free slots only after the diff has been reviewed and the worker is no longer needed.

## Rules

- Never merge. Never force-push. Never give two workers the same branch.
- Never review by entering a worker's sandbox.
- Never dispatch an issue with no acceptance criteria and no triage block.
- Never rely on conversation memory for worker state; use the ledger.
