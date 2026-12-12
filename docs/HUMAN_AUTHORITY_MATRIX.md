# Human-authority route matrix

This record closes the PR-04 route-enumeration gap. It lists every server route that calls a
human-gate guard, the guard it calls, the minimum role, and the tests that prove the rejection and
the success path. It does **not** satisfy PR-04's independent-reviewer requirement, so PR-04 stays
**Partial**.

## How the list was derived

The list comes from the source, not from a hand-maintained list:

```bash
grep -rn "assertCanApproveSpec\|assertCanMerge\|assertHumanActor" src --include=*.ts
```

Two corrections to the list in issue #172:

- The benchmark route is
  `POST /api/app/factories/:uid/benchmarks/:suiteUid/runs/:runUid/cancel`; the issue omitted the
  `/factories/:uid` segment.
- The grep also finds `complete_task` in `src/mcp/tools/tasks.ts`. It is not a REST route, but the
  MCP HTTP transport serves it at `POST /api/v1/mcp/factory`, so it is an alternate authorization
  path for the same guard and is covered here.

No route was found with a missing guard, a bypassable guard, or a guard that runs after a
mutation. No authorization semantics were changed.

## Matrix

Every case below is in `tests/api/human-authority-matrix.test.ts`. The four table-driven suites
cover agent API keys, live-mode synthetic identities, unauthenticated requests, and a real human at
the minimum role. Each agent and synthetic rejection asserts that every row the gate can write
(the work item, its spec reviews, its questions, and its pull requests) did not change, and that
the error message came from the human guard rather than the factory-role check. The unauthenticated
suite also asserts those rows are unchanged.

| Route | Guard | Minimum role | Agent key / synthetic identity | Unauthenticated | Real human at minimum role |
|---|---|---|---|---|---|
| `POST /api/app/work-items/:uid/approve-spec` | `assertCanApproveSpec` | `FACTORY_USER` | `403 not_authorized` | `401` | `200` — review approved, item advances to `IMPLEMENT` |
| `POST /api/app/work-items/:uid/request-spec-changes` | `assertCanApproveSpec` | `FACTORY_USER` | `403 not_authorized` | `401` | `200` — review marked `CHANGES_REQUESTED` |
| `POST /api/app/work-items/:uid/answer` | `assertHumanActor` | `FACTORY_USER` | `403 not_authorized` | `401` | `200` — question answered |
| `POST /api/app/work-items/:uid/cancel` | `assertHumanActor` | `FACTORY_USER` | `403 not_authorized` | `401` | `200` — item moves to `CANCELLED` |
| `POST /api/app/work-items/:uid/merge` | `assertCanMerge` | `FACTORY_USER` | `403 not_authorized` | `401` | `409 conflict` — item is at `IMPLEMENT`, so the transition to `COMPLETE` is refused |
| `POST /api/v1/factory/:uid/tasks/:taskUid/cancel` | `assertHumanActor` | `FACTORY_USER` | `403 not_authorized` | `401` | `200` — task moves to `CANCELLED` |
| `POST /api/app/factories/:uid/benchmarks/:suiteUid/runs/:runUid/cancel` | `assertHumanActor` | `FACTORY_USER` | `403 not_authorized` | `401` | `200` — benchmark run moves to `CANCELLED` |
| `POST /api/v1/mcp/factory` (tool `complete_task`) | `assertHumanActor` | `FACTORY_USER` | tool error `not_authorized` | `401` | tool error `conflict` — no merged pull request |

The MCP transport is JSON-RPC: it answers HTTP `200` and carries the guard's `not_authorized` code
in `result.structuredContent.error.code`, which is the tool-level equivalent of the REST `403`.

## Test names

Each row is proved by four tests whose names start with the route:

- `... rejects an agent key and mutates nothing`
- `... rejects a synthetic identity and mutates nothing`
- `... requires authentication`
- `... passes the guard to the route's own validation`

Run them with:

```bash
npx vitest run tests/api/human-authority-matrix.test.ts
```

## What this does not prove

- The tests use in-process Fastify injection and Vitest, not a deployed host.
- They prove the route-level contract only. They do not replace the named independent reviewer
  that PR-04 needs before its status can move from **Partial** to Verified.
- They do not re-test the guard unit behaviour; `tests/unit/rbac.test.ts` owns that.
