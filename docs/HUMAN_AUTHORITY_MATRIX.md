# Human-authority route matrix

This record closes the PR-04 route-enumeration gap. It lists each server route that currently
calls a human-gate guard (the exercised `GATES` list), the guard it calls, the minimum role, and
the tests that prove the rejection and the success path. It also states what those tests do not
prove. It does **not** satisfy PR-04's independent-reviewer requirement, so PR-04 stays
**Partial**.

## How the list was derived

`GATES` in `tests/api/human-authority-matrix.test.ts` is the exercised list: one row per call
site, with the source file that calls the guard. The initial list came from a one-time grep of the
source:

```bash
grep -rn "assertCanApproveSpec\|assertCanMerge\|assertHumanActor" src --include=*.ts
```

The inventory test, `human-authority matrix: the exercised gate table`, makes that a checked
invariant instead of a separate hand-written map. It walks `src` from the test file, strips block
and line comments, counts each guard call per file, and asserts that the count map equals the
call-site map derived from `GATES`. Deleting a `GATES` row fails the test, and so does adding a
guard call without a row.

The scan proves only that the exercised table matches the guard calls it can see:

- It is count-based per file, not a parse. It matches the text `guard(`, so a call hidden in a
  string or built from a dynamic name would not be counted correctly (no such call exists in
  `src` today).
- It excludes `src/core/rbac.ts`, where the three guards are defined; counting the definitions
  would otherwise inflate the call-site map.
- It sees only guards that are already called. It cannot detect a route that should call a guard
  but does not, so a new unguarded route still needs review.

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
  exercised). The key is created from the seeded `ADMIN` (`ada@acme.dev`); no `FACTORY_USER`-owned
  agent key is exercised, so the case proves an `ADMIN`-owned agent key cannot pass;
- live-mode synthetic identities (demo mode intentionally allows synthetic operators, so a
  synthetic identity is not a rejection case there);
- unauthenticated requests;
- a real human at `FACTORY_USER`;
- a real human at `VIEWER`, which must fail the factory-role check, proving `FACTORY_USER` is a
  lower bound.

Each agent and synthetic rejection compares a before/after snapshot of the rows that route can
write, and asserts that the error message came from the human guard rather than the factory-role
check. For the seven REST work-item and task routes and the MCP `complete_task` tool, the snapshot
covers the work item's `stage`, `status`, and `checkpoint`, its spec reviews (`id`, `status`,
`comment`), its questions (`id`, `status`, `answer`), and its pull requests (`id`, `status`). The
benchmark-cancel route snapshots only the benchmark run's `status`. Audit rows and run events are
not in any snapshot, so a rejection that wrote only one of those rows would not be caught. The
unauthenticated and `VIEWER` cases assert the same snapshots are unchanged. The `FACTORY_USER` case
asserts the rows the route writes, and the merge and MCP human cases pin the conflict message or
the completion effect, so the test cannot pass on a missing pull request.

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
conflict whether or not `prepare` created a row. The human case completes a work item that is
still at `TRIAGE` and already has a merged pull request. It proves authorization on the tool path,
not the normal delivery path (`IMPLEMENT` → `REVIEW` → merge → `COMPLETE`).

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
- The rejection snapshots cover the columns listed above only. They do not cover audit rows or run
  events, and the benchmark route snapshot covers the run status only.
