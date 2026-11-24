# OpenHands Cloud API — fleet endpoints

Verified against `https://app.all-hands.dev` on 2026-11-22, agent-server `1.62.0-python`.

## Authentication

Every request carries the account API key:

```
X-Session-API-Key: $OPENHANDS_API_KEY
```

The coordinator's sandbox already holds `OPENHANDS_API_KEY`, `GITHUB_TOKEN`, and
`OH_GIT_CREDENTIAL_ACCESS_TOKEN_GITHUB` as secrets. No extra credential plumbing is needed to
drive the fleet from inside a conversation.

Note the naming collision: the same header name is used with a **per-sandbox**
`session_api_key` when calling an agent-server directly. Those keys are not interchangeable.
Cloud rejects a sandbox key; an agent-server rejects the account key.

## Launch a worker

```
POST /api/v1/app-conversations
```

```json
{
  "initial_message": {
    "role": "user",
    "content": [{"type": "text", "text": "<self-contained brief>"}],
    "run": true
  },
  "selected_repository": "owner/name",
  "selected_branch": "main",
  "title": "issue #101: document-parsing",
  "trigger": "openhands_api"
}
```

Returns a **start task**, not a conversation:

```json
{"id": "<start_task_id>", "status": "WORKING", "app_conversation_id": null, "sandbox_id": null}
```

The conversation id and sandbox id appear only after provisioning. Poll for them.

Useful request fields: `selected_repository`, `selected_branch`, `additional_repositories`,
`require_all`, `title`, `llm_model`, `agent_profile_id`, `plugins`, `secrets`, `tags`,
`parent_conversation_id`, `agent_type`.

`selected_branch` selects the base the worker clones onto. It does not create a branch.

## Poll a start task

```
GET /api/v1/app-conversations/start-tasks?ids=<start_task_id>
```

Returns a **bare JSON array** (not wrapped in `items`). Each row carries `status`, `detail`,
`app_conversation_id`, `sandbox_id`, `agent_server_url`.

Statuses observed: `WORKING`, `ERROR`. Treat `ERROR`, `FAILED`, `CANCELLED`, `COMPLETED`,
`FINISHED` as terminal.

## Read conversations

```
GET /api/v1/app-conversations?ids=<id>            # one or more, wrapped in items
GET /api/v1/app-conversations/search?limit=40     # recent, wrapped in items
GET /api/v1/app-conversations/count
```

Each conversation exposes `id`, `title`, `sandbox_id`, `status`, `created_at`, `updated_at`.

`sandbox_id` is the isolation check. Compare it across workers.

## Inspect work

```
GET /api/v1/app-conversations/{id}/git/changes                    # whole changeset
GET /api/v1/app-conversations/{id}/git/diff?path=<file>[&ref=]    # one file
GET /api/v1/app-conversations/{id}/files
GET /api/v1/app-conversations/{id}/file?file_path=<path>
GET /api/v1/app-conversations/{id}/download
```

`git/changes` takes no required parameters and returns the whole changeset as
`[{status, path}, ...]`. This is the review primitive.

`git/diff` **requires** `path`; omitting it returns 422 with
`loc: ["query","path"], msg: "Field required"`. Optional `ref` diffs against a ref, and
optional `repository` picks a non-primary repo by folder name.

Both returned **404** (`Conversation ... is not reachable`) when the conversation's sandbox was
stopped. Treat 404 as "no live workspace", not "no changes".

## Message a worker

```
POST /api/v1/app-conversations/{id}/send-message
```

```json
{"role": "user", "content": [{"type": "text", "text": "..."}], "run": true}
```

`role` is constrained to `"user"`. `run` defaults to `true`.

A message to a **busy** conversation can hold the request open indefinitely; an observed call
to a running conversation returned no HTTP response within 15s. For busy workers use the queue:

```
POST /api/v1/conversations/{id}/pending-messages
```

## Lifecycle

```
PATCH  /api/v1/app-conversations/{id}
DELETE /api/v1/app-conversations/{id}
POST   /api/v1/app-conversations/{id}/switch_profile
POST   /api/v1/app-conversations/{id}/switch_acp_model
```

`DELETE` returned 200 and removed the sandbox and worktree. **Branches are not deleted.**

## Failures worth recognising

| Symptom | Meaning |
|---|---|
| `status: "ERROR"`, `detail: "Usage limit reached..."`, `app_conversation_id: null` | No quota. Nothing was created. |
| `405` on `GET /api/conversations/{id}/children` | Children do not exist on Cloud |
| `422` with `loc: ["query","path"]` on `git/diff` | `path` is required; use `git/changes` for the whole set |
| `404` `Conversation ... is not reachable` | Sandbox stopped or id wrong |
| `000` / no response on `send-message` | Worker busy; queue with `pending-messages` |

A launch returning `status: "WORKING"` is **not** success. Quota failures appear as `WORKING`
first and become `ERROR` seconds later. Always poll the start task before reporting a worker as
running.

## Agent-server endpoints (different host, different key)

These exist inside a sandbox and require that sandbox's `session_api_key`:

```
POST /api/conversations/{id}/children     # isolation: "worktree" | "shared"
POST /api/conversations/{id}/fork
```

Worktree children were verified working from a repo-backed parent: the child received
`isolation: "worktree"` and a directory under `/tmp/conversation-worktrees/<child-id>/<repo>`,
on branch `openhands/<child-uuid>`.

Two traps:

- The base is the **remote default branch**, not the parent's HEAD. A parent on
  `feat/x @ 060d901` produced a child at `main @ 58fc7fc`, twice.
- The worktree root defaults to `/tmp`, a different device from `/workspace`. Worktrees there
  do not survive a restart.

A parent whose workspace has no commit silently receives `isolation: "shared"` instead. Always
read the returned `isolation` field.

Use these only on Agent Canvas or when a worktree is genuinely needed. On direct Cloud, separate
sandboxes already provide the isolation.
