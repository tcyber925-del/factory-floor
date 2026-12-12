# Human-authority route matrix

This record closes the PR-04 route-enumeration gap. It lists every server route that calls a
human-gate guard, the guard it calls, the minimum role, and the tests that prove the rejection and
the success path. It does **not** satisfy PR-04's independent-reviewer requirement, so PR-04 stays
**Partial**.

## How the list was derived

`GATES` in `tests/api/human-authority-matrix.test.ts` is the exercised list: one row per route,
with the source file that calls the guard. The initial list came from a one-time grep of the
source:

```bash
grep -rn "assertCanApproveSpec\|assertCanMerge\|assertHumanActor" src --include=*.ts
```

The inventory test, `human-authority matrix: the exercised gate table`, makes that a checked
invariant instead of a separate hand-written map. It scans `src` from the test file, strips block
and line comments, counts each guard call per file, and asserts that the scan equals the call-site
set derived from `GATES`. Deleting a `GATES` row fails the test, and so does adding a guard call
without a row. It cannot detect a route that should call a guard but does not; that still needs
review.

Two corrections to the list in issue #172:

- The benchmark route is
  `POST /api/app/factories/:uid/benchmarks/:suiteUid/runs/:runUid/cancel`; the issue omitted the
  `/factories/:uid` segment.
- The grep also finds `complete_task` in `src/mcp/tools/tasks.ts`. It is not a REST route, but the
  MCP HTTP transport serves it at `POST /api/v1/mcp/factory`, so it is an alternate authorization
  path for the same guard and is covered here.

This review found no route with a missing guard, a bypassable guard, or a guard that runs after a
mutation. No authorization semantics were changed.

## Matrix

Every case below is in `tests/api/human-authority-matrix.test.ts`. The table-driven suites cover:

- agent API keys in demo mode and live mode (agent rejection is mode-independent, so both are
  exercised);
- live-mode synthetic identities (demo mode intentionally allows synthetic operators, so a
  synthetic identity is not a rejection case there);
- unauthenticated requests;
- a real human at `FACTORY_USER`;
- a real human at `VIEWER`, which must fail the factory-role check, proving `FACTORY_USER` is a
  lower bound.

Each agent and synthetic rejection asserts that every row the gate can write (the work item, its
spec reviews, its questions, and its pull requests) did not change, and that the error message came
from the human guard rather than the factory-role check. The unauthenticated and `VIEWER` cases
also assert those rows are unchanged. The `FACTORY_USER` case asserts the rows the route writes,
and the merge and MCP human cases pin the conflict message or the completion effect, so the test
cannot pass on a missing pull request.

| Route | Guard | Minimum role | Agent key / synthetic identity | Unauthenticated | Real human at minimum role |
|---|---|---|---|---|---|
| `POST /api/app/work-items/:uid/approve-spec` | `assertCanApproveSpec` | `FACTORY_USER` | `403 not_authorized` | `401` | `200` — review `APPROVED`, item advances to `IMPLEMENT` |
| `POST /api/app/work-items/:uid/request-spec-changes` | `assertCanApproveSpec` | `FACTORY_USER` | `403 not_authorized` | `401` | `200` — review `CHANGES_REQUESTED`, item stays at `SPEC` |
| `POST /api/app/work-items/:uid/answer` | `assertHumanActor` | `FACTORY_USER` | `403 not_authorized` | `401` | `200` — question `ANSWERED` with `eu-west-1`, checkpoint `NONE` |
| `POST /api/app/work-items/:uid/cancel` | `assertHumanActor` | `FACTORY_USER` | `403 not_authorized` | `401` | `200` — item `CANCELLED` |
| `POST /api/app/work-items/:uid/merge` | `assertCanMerge` | `FACTORY_USER` | `403 not_authorized` | `401` | `409 conflict` — `Illegal stage transition` from `IMPLEMENT` to `COMPLETE`; PR stays `DRAFT` |
| `POST /api/v1/factory/:uid/tasks/:taskUid/cancel` | `assertHumanActor` | `FACTORY_USER` | `403 not_authorized` | `401` | `200` — task `CANCELLED` |
| `POST /api/app/factories/:uid/benchmarks/:suiteUid/runs/:runUid/cancel` | `assertHumanActor` | `FACTORY_USER` | `403 not_authorized` | `401` | `200` — benchmark run `CANCELLED` |
| `POST /api/v1/mcp/factory` (tool `complete_task`) | `assertHumanActor` | `FACTORY_USER` | tool error `not_authorized` | `401` | `200` — task `COMPLETE` from a merged PR |

The MCP transport is JSON-RPC: it answers HTTP `200` and carries a guard rejection in
`result.structuredContent.error.code`, which is the tool-level equivalent of the REST `403`. A
successful MCP call has no error object. The MCP fixture uses a merged pull request so the human
case fails if the PR row is missing; a draft PR would produce the same "no merged pull request"
conflict whether or not `prepare` created a row.

## Test names

Each row is proved by up to six tests whose names start with the route:

- `... rejects an agent key and mutates nothing` (demo and live mode)
- `... rejects a synthetic identity and mutates nothing`
- `... requires authentication`
- `... passes the guard and runs the route`
- `... rejects a VIEWER at the factory-role check`

One inventory test covers the whole table: `the exercised gate table matches the guard call sites
in src`. The file has 49 tests.

Run them with:

```bash
npx vitest run tests/api/human-authority-matrix.test.ts
```

## What this does not prove

- The tests use in-process Fastify injection and Vitest, not a deployed host.
- They prove the route-level contract only. They do not replace the named independent reviewer
  that PR-04 needs before its status can move from **Partial** to Verified.
- They do not re-test the guard unit behaviour; `tests/unit/rbac.test.ts` owns that.
- The inventory test catches a `GATES` row that no longer matches a guard call site. It cannot
  detect a route that should have a guard and does not; that case still needs human review.
