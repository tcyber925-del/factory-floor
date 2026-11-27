---
name: parallel-issue-fleet
description: This skill should be used when the user asks to "run multiple agents in parallel", "spin up workers for several issues", "orchestrate a coordinator and workers", "dispatch one conversation per issue", "run issues in parallel in OpenHands Cloud", "fan out GitHub issues to agents", or wants several coding tasks worked at the same time with separate branches and sandboxes. Also use when a coordinator conversation must launch, monitor, review, or clean up worker conversations.
---

# Parallel Issue Fleet

Run one coordinator conversation that dispatches several worker conversations, each working a
different issue in parallel with its own sandbox and its own branch.

## What Cloud actually provides

Verified on `app.all-hands.dev` (agent-server 1.62.0):

| Capability | Status |
|---|---|
| Separate sandbox per conversation | Yes, by default (`NO_GROUPING`) |
| Genuinely parallel conversations | Yes, no serialization gate |
| Coordinator launches workers | Yes, **only through the Cloud REST API** |
| Coordinator reviews a worker's diff | Yes, `GET .../{id}/git/diff` |
| Attach to an existing sandbox | Yes, `sandbox_id` — **costs no quota** |
| Resume a paused sandbox | Yes, `POST /api/v1/sandboxes/{id}/resume` — **costs no quota** |
| Worktree per conversation on Cloud | **No** — no `worktree` field in the Cloud schema |
| Worktree per conversation on agent-server | Yes, `worktree: true` — but those conversations get no LLM credentials |
| Built-in child-conversation tool | **No** — not in the tool list |
| `GET /api/conversations/{id}/children` | **405** — does not exist on Cloud |
| `isolation: "worktree"` children | Agent Canvas only, not direct Cloud |

The daily quota counts **sandboxes created**, not conversations. Deleting a sandbox does not refund
it; only the daily reset clears it. This is why fallback mode (one sandbox, many worktrees) exists.

Do not reach for `task_tool_set` as a substitute. Sub-agents run in the **same** sandbox and the
**same** workspace as their parent, so they give neither a separate branch nor a separate
filesystem.

## Prerequisites

Check these before dispatching anything. Each one has silently broken a run.

1. `OPENHANDS_API_KEY` is set. The coordinator sandbox already holds it as a secret.
2. **Quota headroom.** A launch with no quota returns HTTP 200 with
   `status: "ERROR"`, `detail: "Usage limit reached..."`, and `app_conversation_id: null`.
   No worker is created. `dispatch` checks `/api/quota/status` first and, when nothing remains,
   automatically switches to shared-sandbox fallback (see 2b) instead of failing. Verify with
   `--dry-run` before planning a fleet.
3. The repository has commits on the base branch. A repo with no `HEAD` produces a broken
   workspace.
4. Every issue has a distinct file scope. Sandboxes stop filesystem collisions, not semantic ones.
5. **Every issue states what "done" means.** Without written acceptance criteria the coordinator
   reviews a diff against its own reading of the issue — the same reading the worker made, so an
   ambiguous issue passes review twice. See [Readiness](#1a-readiness--run-triage-first).

## The workflow

### 1. Plan

Build a dependency graph over the issues. Keep only issues whose file scope does not overlap.
Order dependent issues in separate waves; parallel work is for independent issues only.

Record the plan in a ledger file, not in conversation memory. The script keeps
`.fleet/ledger.json`.

### 1a. Readiness — run triage first

Recommended, and **required when an issue has no written acceptance criteria**. The fleet still
runs on a well-specified issue with no triage, but it loses its only independent check.

The `github-issue-triage` station rewrites the issue body. When the issue is ready it appends a
marker block containing markdown sections:

```markdown
<!-- openhands-ai-triage:start -->
## OpenHands AI triage

### Scope
<what the change covers>

### Non-goals
<what it deliberately excludes>

### Acceptance Criteria
- [ ] <criterion>
- [ ] <criterion>

<!-- triage-source:<sha256 of the inputs> -->
<!-- openhands-ai-triage:end -->
```

When it is **not** ready, no marker block is written. Instead it posts an issue **comment** with a
`### Decision needed` heading listing the open questions, and withholds the `ready-for-dev` label.

Its contract is strict: `ready` requires `criteria` and no `questions`; `decision_needed`
requires `questions` and no criteria. Readiness is therefore binary: either the marker block is
present or it is not.

Gate the plan on it. The marker block is the reliable signal; `ready-for-dev` is only applied when
the deployment has configured an `authorized-writers` triage policy, so do not depend on the label
alone:

- **Dispatch only issues carrying the `openhands-ai-triage:start` block.** Where the label exists,
  that is `ready-for-dev`.
- **Never dispatch an issue whose latest triage comment says `### Decision needed`.** Its
  questions are unanswered, so a worker would guess. Answer them, let triage re-run, and dispatch
  once it produces the block.
- **Review against the `### Acceptance Criteria` list, not your own reading of the issue.**
  This is the point of triage: it is an *independent* source of truth. In review, a diff that
  satisfies the issue text but not the criteria is a failed diff.

The station is a separate catalog automation with its own schedule; this skill does not create
it. Set it up with the `software-factory` or `openhands-automation` skill. It is LLM-backed, so
budget for it: a `*/5` schedule is 288 runs a day. Hourly is usually enough.

Do not make triage a hard dependency. Gating every dispatch on a polling station couples a
burst workflow to a scheduler, and a triage outage then blocks the fleet silently.

### 2. Dispatch

One worker per issue. `dispatch` builds a self-contained brief, because a worker cannot see the
coordinator's history:

```bash
python3 scripts/fleet.py dispatch --repo owner/name --issue 101 --slug document-parsing --base main
```

**The fleet is capped at 4 provisioned workers by default.** `dispatch` refuses with exit 7 once
that many are in flight; override per run with `--max-workers N`.

The cap counts provisioned workers that have not been deleted. It is a ceiling on *reviewable*
work, not on quota: the coordinator must read every diff, and past four the review stops being
real. Delete finished workers to free slots:

```bash
python3 scripts/fleet.py delete --conv <id>
```

A launch that never provisioned does not consume a slot — there is no sandbox to review or
delete, so counting it would wedge the ledger after a few failures with nothing addressable to
clear. Failed launches are caught by the quota pre-check instead.

`selected_branch` is the **base the worker clones onto**. It does not create the issue branch.
The prompt instructs the worker to create `issue/101-document-parsing` and to verify
`git rev-parse --abbrev-ref HEAD` before editing.

Preview the exact payload without launching:

```bash
python3 scripts/fleet.py dispatch --repo owner/name --issue 101 --slug x --dry-run
```

`dispatch` polls the start task for up to `--wait` seconds (default 45, or 120 in fallback mode)
and exits non-zero with `ok: false` when the worker never provisions. A launch returns
`status: WORKING` *before* it is provisioned; quota failures arrive seconds later as `ERROR`.
Never treat `WORKING` as success.

### 2b. When quota is gone: share one sandbox

The daily cap counts **sandboxes**, not conversations. Attaching a conversation to an existing
sandbox costs no quota, so the fleet can keep working after the cap is reached by sharing one
sandbox and giving each worker its own git worktree.

`dispatch` switches to this automatically when `/api/quota/status` reports nothing remaining. Force
it, or pin a specific sandbox, with:

```bash
python3 scripts/fleet.py dispatch --repo owner/name --issue 101 --slug x --fallback
python3 scripts/fleet.py dispatch --repo owner/name --issue 101 --slug x --sandbox-id <id>
```

`--sandbox-id` resumes the sandbox if it is paused. Resume does **not** consume quota, so this is
the escape hatch when the cap is hit. Find candidates with:

```bash
python3 scripts/fleet.py sandboxes --status PAUSED
```

In fallback mode the script:

1. picks a RUNNING sandbox, or resumes a PAUSED one;
2. creates `<worktree-root>/<project>-<branch>` via `git worktree add -B <branch>`, cloning the
   repo first when the sandbox does not already have it;
3. sends a brief that names the worktree and requires `cd <worktree>` as the first action;
4. records `mode: "shared-sandbox"`, `worktree_path`, and `base_repo` in the ledger.

Override the worktree location with `FLEET_WORKTREE_ROOT` (default `/workspace/fleet-worktrees`).

**`cd` is an instruction, not enforcement.** A worker that ignores it writes to the shared
checkout and can corrupt another worker's work. Always verify after a run:

```bash
python3 scripts/fleet.py verify-isolation            # every shared-sandbox worker
python3 scripts/fleet.py verify-isolation --conv <id>
```

`verify-isolation` checks both directions and exits **11** when the shared checkout was modified:

| Field | Meaning |
|---|---|
| `isolated` | `true` when no base repo shows stray changes |
| `base_repo_leaks` | base repos a worker polluted — the failure this check exists to catch |
| `untouched_worktrees` | worktrees with no changes; usually a worker that wrote elsewhere |
| `worktrees[].changed` | whether that worker actually modified its own worktree |

A worker's own worktree being clean after a run is suspicious, not reassuring: it usually means
the work landed somewhere else.

Fallback trades container isolation for filesystem isolation. Prefer one sandbox per worker when
quota allows it, because a shared sandbox also shares installed tooling, ports, and process state.

### 3. Verify isolation

Never trust that the request produced isolation. Read it back:

```bash
python3 scripts/fleet.py status
```

`status` reports `sandbox_collisions`. Any non-empty value means two workers share a filesystem:
stop and fix the placement before continuing. This is not hypothetical. One conversation was
observed sharing a sandbox created eight days earlier while `sandbox_grouping_strategy` read
`NO_GROUPING`. The setting expresses intent, not enforcement.

Poll until workers reach a terminal state:

```bash
python3 scripts/fleet.py status --wait --timeout 1800
```

`status --wait` exits 0 even when the timeout expires with workers still running; read `workers[].status` rather than trusting the exit code. Exit 0 means the poll completed, not that the fleet finished.

### 4. Review

Read each worker's changes over HTTP. Never enter a worker's sandbox to review it:

```bash
python3 scripts/fleet.py diff --conv <conversation_id>            # whole changeset
python3 scripts/fleet.py diff --conv <id> --path src/parse.ts     # one file
```

Review against the issue's `### Acceptance Criteria` list from its triage block when it has one (see
[Readiness](#1a-readiness--run-triage-first)). Those criteria are independent of the worker's
reading, which is what lets review catch a misread issue rather than confirm it. When there is no
triage block, say so in the report: the review then rests on your own reading, and that limitation
belongs in the record.

`diff` reads `git/changes`, which needs no parameters and returns `[{status, path}, ...]`.
`git/diff` requires a `path`; the script only calls it when one is given. A `404`
(`Conversation ... is not reachable`) means the sandbox is stopped — wait or relaunch, and do not
read it as "no changes".

**`git/diff` has been returning 502** with an HTML error page while `git/changes` answers
normally. `diff --path` therefore degrades instead of failing: it exits 0 with `degraded: true`,
`changes` filtered to the requested file, and `all_changes` holding the full listing. When you see
`degraded`, the file *contents* are unavailable — read the patch from the worker's pull request.
Only client errors (4xx) still exit 5, because those mean the request itself was wrong.

Send corrections without blocking on a busy worker:

```bash
python3 scripts/fleet.py followup --conv <id> --message "Add a test for the empty-input case."
```

### 5. Integrate

Merge one pull request at a time, in dependency order, re-running tests after each merge. Merge
is a human action. The script deliberately has no merge command.

### 6. Clean up

```bash
python3 scripts/fleet.py delete --conv <id>   # one worker
python3 scripts/fleet.py delete --all         # every worker in the ledger
```

Deletion removes the sandbox and the worktree but **leaves remote branches** behind. Delete
`issue/<n>-*` branches yourself once a PR is merged or abandoned.

## Rules that prevent real damage

- **Assert `sandbox_id` differs** between every pair of workers before handing out issues.
- **Keep the fleet at 4 or fewer** unless there is a reason to raise it. The cap exists because
  review, not provisioning, is the bottleneck.
- **Never give two workers the same branch.** Branch collisions produce force-push races.
- **Never merge automatically.** Require passing verification and explicit approval.
- **Scope the coordinator's key.** The coordinator holds `OPENHANDS_API_KEY`, which can delete
  and patch any conversation in the account. Treat a prompt-injected issue body as able to
  reach that key.
- **Verify, do not assume.** A launch that returns `WORKING` can still become `ERROR`. Always
  re-read status.

## Additional Resources

### Reference files

- **`references/cloud-api.md`** — endpoints, payloads, status codes, and observed quirks.
- **`references/prompts.md`** — coordinator and worker prompts, ready to adapt.

### Scripts

- **`scripts/fleet.py`** — `dispatch`, `status`, `diff`, `followup`, `delete`, `list`.
  Stdlib only; prints JSON. `dispatch` enforces `--max-workers` (default 4) and a quota
  pre-check.
