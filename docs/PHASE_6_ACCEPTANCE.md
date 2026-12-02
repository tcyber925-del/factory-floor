# Phase 6 Acceptance — Developer Surface

Phase 6 makes the factory programmable: a documented `/api/v1` surface, an OpenAPI document with a
Scalar reference, a Factory MCP server exposing 20 tools over HTTP and stdio, a `factory` CLI, and
TypeScript and Python SDKs. This record states what shipped, how it is verified, and what is
deliberately absent.

Landed on `main` as sixteen PRs, each merged with a merge commit. The close-out wave the issue
named is #69, #68, #72, #73, and #75 (Tasks 6, 8, 10, 9, 11); the v1 surface and MCP transport
landed earlier in the same phase:

| PR | Scope | Merge commit |
|---|---|---|
| #46 | Plan: Phase 6 developer surface | `3244d3b` |
| #49 | Plan amendment: route run creation through `dispatchNextRun` | `37f10a9` |
| #48 | Task 1: v1 envelope and factory surface, API-key auth parity | `b667f2c` |
| #55 | Task 2: v1 tasks | `bb7cb27` |
| #56 | Task 3: v1 agent runs | `1409763` |
| #58 | Task 4: v1 schedules over automation schedules | `5d25e38` |
| #57 | Task 5: v1 measurement and inbox | `2607454` |
| #59 | Task 5 follow-up: paginate the inbox, unify the v1 cost rows | `18c4747` |
| #63 | Task 7: MCP transport and discovery tools | `e42b477` |
| #64 | Review debt (#62): bound inbox paging, retry refused task dispatch, schedule audit tests | `545bcfb` |
| #65 | Review debt A: index, trim, and page the agent surface | `999a4e9` |
| #69 | Task 6: OpenAPI document and Scalar docs | `478e4fd` |
| #68 | Task 8: the remaining twelve MCP tools | `cb75828` |
| #72 | Task 10: TypeScript SDK | `5a4d65e` |
| #73 | Task 9: the `factory` CLI | `7ccb53f` |
| #75 | Task 11: Python SDK | `9ad43f0` |

`git log --merges --oneline aed8565..HEAD` also lists the branch merges of `main` into feature
branches (`310abdf`, `8586e7b`, `c054ecd`, `c703fdd`, `eff4afd`, `4ae7cfa`, `28c3b26`); those are
not PRs.

**#73 needed one extra commit, `88b20ab`.** Merging `main` into `issue/70-cli` left a duplicate
`include` key in `vitest.config.ts`. That both failed `typecheck` with TS1117 and silently stopped
`tests/cli` from running, because the second `include` replaced the first. `88b20ab` merged the
keys (commit message: `fix(test): merge the duplicate vitest include keys left by the main
merge`).

Plan: `docs/superpowers/plans/2026-11-30-developer-surface.md`.
Spec: `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` (§13.2, §13.3,
§13.4, §14.1–§14.2, §17.3, §21.4, §22, §24, §26).

## Scope delivered

**No new tables.** Four migrations add indexes only, because v1 list paging filters and sorts on
columns the app routes did not page on:

| Migration | Index |
|---|---|
| `0008_v1_pull_requests_factory_idx.sql` | `pull_requests (factory_id, created_at DESC)` |
| `0009_v1_tasks_factory_created_idx.sql` | `work_items (factory_id, created_at DESC, id DESC)` |
| `0010_v1_runs_factory_created_idx.sql` | `runs (factory_id, created_at DESC, id DESC)` |
| `0011_v1_inbox_user_created_idx.sql` | `attention_items (user_id, created_at DESC, id DESC)` |

`src/db/schema.ts` gains the matching `index(...)` declarations; a diff of that file adds no
`sqliteTable` call. `tests/unit/db.test.ts` checks each migration applies and, for the run index,
that the run-list query plan uses it.

**The v1 envelope.** `src/server/routes/v1/envelope.ts` holds `encodeCursor`/`decodeCursor`
(base64url of `{ createdAt, id }`), `parseListQuery` (default `limit` 50, clamped to 1–100), and
`listResponse` (fetches `limit + 1` rows and returns `{ data, next_cursor }`). A malformed,
empty, or repeated cursor is rejected with `400 invalid_request`; it is never ignored.

**`/api/v1` routes** — the served document contains **37 paths and 44 operations**, with 22
component schemas and the tags Factories, Factory files, Inbox, MCP, Measurement, Runs, Schedules,
and Tasks:

| Area | Routes |
|---|---|
| Factory | `GET /factory`, `GET /factory/{uid}`, `POST /factory/{uid}/runs`, `GET /factory/{uid}/pull-requests` |
| Tasks | list/create, get/patch/delete, `cancel`, `dispatch`, `task-by-run`, `task-by-conversation` |
| Agent | runs list/create/detail, `followups`, `interrupt`, `cancel`, `timeline`, `models`, `environments` |
| Schedules | list/create, get/update/delete, `pause`, `resume` over `automation_schedules` |
| Measurement | `metrics`, run `scores`, scorer list and `dispatch`, four `costs/*` routes |
| Inbox | `GET /factory-inbox`, notifications `read`/`unread` |
| Factory files | the three existing `/factory-files/schemas` routes |

Every route authenticates through `app.authenticate`; there is no second auth mechanism.
Factory-scoped routes authorize through `app.authorizeFactory`, while the caller-scoped routes
(agent runs, models, environments, and the inbox) filter rows to the factories and attention items
the caller can see. `POST /factory/{uid}/runs` takes only `{ prompt, title? }`, never an agent, and
starts the run with `dispatchNextRun`; when the dispatcher refuses, the route answers
`409 feature_not_available` with `details.work_item_uid`.

**API keys.** Creation, revocation, hashed storage, `last_used_at`, and `Bearer` authentication
already existed; Task 1 verified them and added no mechanism. A v1 caller may use `Authorization:
Bearer wf_...` or the `wf_session` cookie. A revoked or unknown key answers
`401 authentication_required`.

**OpenAPI and Scalar.** `src/server/openapi.ts` holds the document and registers
`@scalar/fastify-api-reference`. `GET /api/openapi.json` serves it; `GET /api/docs` serves an HTML
page that loads the locally bundled Scalar script from `/api/docs-assets/js/scalar.js` with
telemetry off, so the reference needs no network access.

**Factory MCP.** `src/mcp/server.ts` builds the server; tools live in `src/mcp/tools/{factories,
teams,connections,tasks,foreman}.ts`. The endpoint is `POST /api/v1/mcp/factory` (stateless
Streamable HTTP; one server and transport per request, so one caller's auth cannot leak into
another) and the stdio entry is `npm run mcp` / `factory mcp`. All 20 §14.2 tools are registered:
`list_factories`, `get_factory_file_schema`, `validate_factory_files`, `create_factory`,
`list_teams`, `create_team`, `join_team`, `get_team_funding_status`, `list_forge_repositories`,
`list_tracker_scopes`, `start_connection`, `get_connection_status`, `list_tasks`, `search_task`,
`get_task`, `send_task`, `complete_task`, `message_foreman`, `get_conversation`,
`list_notification_routes`. A tool failure returns `isError: true` with the same
`{ error: { code, message, details } }` body as the HTTP surface.

**CLI.** `src/cli/index.ts` and `src/cli/client.ts` give `factory` seven verbs — `run`, `runs`,
`tasks list`, `validate`, `import`, `export`, `mcp` — with exit codes 0 (ok), 1 (usage), 2
(validation), 3 (API unreachable), and `--verbose` for a stack trace.

**SDKs.** `src/sdk/client.ts` is a dependency-free TypeScript client (`factories`, `tasks`, `runs`,
`scorers`, `schemas`, `metrics`) whose failures are typed `FactoryApiError`. `sdk/python` is a
synchronous `httpx` client over `factories`, `tasks`, `runs`, `scorers`, `metrics`, and
`schemas`, raising
`FactoryApiError(code, message, status)`.

## Deviations from the plan

Recorded because the plan's stated shape and the delivered behaviour differ. Each is deliberate
unless stated otherwise.

- **The OpenAPI document is hand-written, not generated with `@fastify/swagger`.** Plan Task 6 and
  the Tech Stack section say `@fastify/swagger` builds the contract from route schemas. The
  delivered `src/server/openapi.ts` writes the document explicitly, which keeps descriptions,
  examples, and the three corrections below under direct control. The risk — a route that exists
  but is undocumented, or a documented route that was removed — is guarded by a set-equality test
  (`tests/api/openapi.test.ts`, "documents exactly the `/api/v1` routes the app registers") that
  walks `app.printRoutes({ commonPrefix: false })` and compares methods and paths both ways. The
  `@fastify/swagger` dependency was therefore never taken. Three npm packages were added —
  `@scalar/fastify-api-reference` (the `/api/docs` page), `commander` (the CLI),
  `@modelcontextprotocol/sdk` (MCP transports) — and the Python SDK adds `httpx` plus a `pytest`
  test extra.
- **MCP tools are in-process database adapters, not HTTP clients.** The plan's Architecture section
  says tools call the HTTP surface "except where the tool must read schema documents". In the
  delivered code, the CLI is an HTTP client, but MCP tools run inside the process against the
  database. They reuse the shared authorization helpers defined in `src/core/access.ts`
  (`requireFactoryAccess`, `resolveFactoryAccess`, `listFactoryAccess`), imported and wrapped by
  `src/mcp/tools/shared.ts`, so a tool cannot reach a factory the caller cannot see, and mutations
  go through the core functions that write audit rows. The benefit is no self-HTTP hop and no
  second auth path; the cost is that the "cannot bypass RBAC" guarantee rests on every tool using
  those helpers rather than on the HTTP router.
- **The CLI's `import` and `export` use `/api/app` routes.** No v1 definition route exists, so
  these two verbs call `PUT /api/app/factories/{uid}/definition` and
  `GET /api/app/factories/{uid}/definition/export`. Measured verb split (7 verbs): `run`, `runs`
  and `tasks` are v1 HTTP clients; `import` and `export` are `/api/app` HTTP clients; `validate`
  parses the definition tree locally with no server call; `mcp` starts the stdio server, which
  talks to the database directly. The plan's wording (repeated in the issue) that "five of seven
  verbs are v1 clients" overstates it: five are HTTP clients, and three of those five use v1.
- **The MCP transport defaults the `Accept` and `Content-Type` headers.** The MCP Streamable HTTP
  transport requires `Accept: application/json, text/event-stream` and a JSON content type, and
  answers 406/415 otherwise. `src/mcp/transport-http.ts` fills those headers in when a plain
  JSON-RPC client omits them, rather than rejecting the request before it reaches a tool.

## Documented divergences from the design text

Three places where `/api/v1` deliberately corrects earlier prose. Each is stated in the OpenAPI
operation's description and asserted by `tests/api/openapi.test.ts` ("states the three corrections
to the earlier design text"), so a future edit cannot silently drop the note.

- **`DELETE` on a task cancels, it does not delete.** A terminal task has nothing left to cancel,
  so `DELETE /api/v1/factory/{uid}/tasks/{taskUid}` is an idempotent 200 no-op that returns the
  task. An active task answers `409 conflict` and must be cancelled at
  `POST /api/v1/factory/{uid}/tasks/{taskUid}/cancel`, which also flags its active runs. There is
  no hard delete in the domain.
- **The run list omits `prompt`.** `GET /api/v1/agent/runs` returns run summaries without the
  prompt; at 20,000 characters per run a full page would be several megabytes. The prompt is on
  the detail route, `GET /api/v1/agent/runs/{runId}`.
- **The timeline and the environment list use the list envelope.** `GET
  /api/v1/agent/runs/{runId}/timeline` and `GET /api/v1/agent/environments` both answer
  `{ data, next_cursor }` rather than a bare array. Environments are ordered by `id` because the
  table has no `created_at` column, so an order-by-creation rule from the design text cannot be
  implemented as written.

## Automated checks

All commands run from the repository root. Every number below was measured on 2026-12-01 on branch
`issue/76-phase-6-record`, based on `main` at `9ad43f0` (the merge of PR #75).

| Check | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | exit 0 |
| Lint | `npm run lint` | exit 0, no diagnostics |
| Unit + API tests | `npm test` | 79 files, 984 tests passing (323.59 s) |
| Production build | `npm run build` | exit 0; 2,636 modules; `dist/web/index.html` 0.39 kB (gzip 0.26 kB), CSS 25.42 kB (gzip 6.01 kB), JS 1,576.61 kB (gzip 493.77 kB) |
| Python SDK | `pip install -q httpx pytest && python3 -m pytest sdk/python/tests -q` | `4 passed in 2.95s` |
| CLI help | `npm run cli -- --help` | exit 0; lists 7 commands plus `help` |
| Production smoke | `PORT=3000 APP_URL=http://localhost:3000 npm start`, then the three `curl`s below | `/api/health` 200 (`status: ok`, `db: ok`); OpenAPI starts `{"openapi":"3.1.0"`; `/api/docs` 200 |
| End-to-end | `npx playwright test -c playwright.config.local.ts`¹ | 40 tests passing (1.5 m) |

¹ There is no Playwright browser bundle on this host, so the suite ran against the system Chromium
with a config created inside the repo and deleted afterwards (it is not part of the diff):

```ts
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({
  ...base,
  use: {
    ...base.use,
    launchOptions: { executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] },
  },
});
```

Everything else — test directory, reporter, projects, and web servers — comes from the tracked
`playwright.config.ts`. A config placed in `/tmp` does not work: `webServer.command` resolves
relative to the config's directory, so `npm run dev:api` exits 254.

The production smoke printed:

```
{"status":"ok","db":"ok","worker":"idle","scheduler":"idle","demoMode":true,"harnesses":{"demo":"available","openai":"unavailable","anthropic":"unavailable","claude-code":"unknown","codex":"unknown"},"time":"2026-12-01T14:03:33.852Z"}
{"openapi":"3.1.0","info":{"title":"Factory Floor API","version":"1.0.0","description":"JSON over HTTP for the v1 developer surface of Factory Floor.\n\nAuthenticate with an API key (`Authorization: B
```

The OpenAPI line above is the first 200 bytes; `curl … | head -c 200` also prints a
`curl: (23) Failure writing output to destination` warning because `head` closes the pipe early.
`/api/docs` answered 200, and its bundled script `/api/docs-assets/js/scalar.js` answered 200 with
4,718,272 bytes.

Phase 6's own coverage, measured with `npx vitest run <files> --reporter=json`:

| Area | Test file | Tests |
|---|---|---|
| Cursor and list helper | `tests/unit/v1-shared.test.ts` | 4 |
| v1 envelope | `tests/api/v1-envelope.test.ts` | 9 |
| v1 factory and auth parity | `tests/api/v1-factory.test.ts` | 10 |
| v1 tasks | `tests/api/v1-tasks.test.ts` | 17 |
| v1 agent runs | `tests/api/v1-agent.test.ts` | 18 |
| v1 schedules | `tests/api/v1-schedules.test.ts` | 16 |
| v1 measurement | `tests/api/v1-measurement.test.ts` | 9 |
| v1 inbox | `tests/api/v1-inbox.test.ts` | 10 |
| OpenAPI document and Scalar page | `tests/api/openapi.test.ts` | 9 |
| MCP transport and discovery tools | `tests/api/mcp-factory.test.ts` | 5 |
| The remaining MCP tools | `tests/api/mcp-tools.test.ts` | 16 |
| CLI | `tests/cli/cli.test.ts` | 10 |
| TypeScript SDK | `tests/sdk/client.test.ts` | 9 |

That is 142 tests in 13 new files. `tests/unit/db.test.ts` also gained 4 tests for the four index
migrations, so Phase 6 adds 146 Node tests: 984 − 838 (the Phase 5 figure) = 146. The Python
suite adds 4 tests that Vitest does not see.

## Manual checks

Run against a seeded demo API on a throwaway database (`PORT=3101` (or `3102`)
`DATABASE_URL=file:/tmp/<dir>/factory.db npm run start:test`) and a key minted with
`POST /api/app/api-keys`. Values are the observed responses.

1. **Auth parity.** `POST /api/app/login` as `lin@acme.dev` / `factory` returned 200 with
   `user.id: "usr_lin"` (Lin Chen) and `user.roles: ["EDITOR"]`. `GET /api/v1/factory` with the
   session cookie returned three factories (`demo-web`, `demo-payments`, `demo-docs`). The same
   call with `Authorization: Bearer wf_...` from a minted key returned the same body. After
   `DELETE /api/app/api-keys/{id}`, the same key answered
   `401 {"error":{"code":"authentication_required","message":"Invalid API key",...}}`.
2. **Error vocabulary.** `GET /api/v1/factory/demo-payments/tasks?cursor=not-a-cursor` returned
   `400 {"error":{"code":"invalid_request","message":"Invalid cursor",...}}`; `GET
   /api/v1/factory/nope` returned
   `404 {"error":{"code":"resource_not_found","message":"Factory not found",...}}`; a `PATCH` of a
   task as `vic@acme.dev` (VIEWER) returned
   `403 {"error":{"code":"not_authorized","message":"You do not have access to this factory",...}}`.
3. **Task delete semantics.** `DELETE` on the seeded `IMPLEMENT`/`FAILED` task returned
   `409 {"error":{"code":"conflict","message":"Only a terminal task can be deleted; cancel an
   active task first",...}}`. `DELETE` on a seeded `COMPLETE` task returned 200 with
   `{"task": {...}}` and changed nothing, because a terminal task has nothing left to cancel.
   Cancelling an active task is `POST /api/v1/factory/{uid}/tasks/{taskUid}/cancel`.
4. **OpenAPI and docs.** `GET /api/openapi.json` parsed to 37 paths, 44 operations, 22 component
   schemas. `GET /api/docs` returned HTML containing the `api-reference` element and the
   `scalar.js` script; `GET /api/docs-assets/js/scalar.js` returned 200 with 4,718,272 bytes.
5. **MCP over HTTP.** `initialize` on `POST /api/v1/mcp/factory` answered protocol `2024-11-05`
   with `serverInfo {"name":"factory-floor","version":"0.1.0"}`. `tools/list` returned exactly 20
   tools, matching the §14.2 set; the endpoint issued no `Mcp-Session-Id`, confirming the
   stateless transport.
6. **CLI.** `factory tasks list --factory demo-payments --limit 3` printed a table and a next
   cursor; `factory runs --limit 3` printed a table and a next cursor;
   `factory validate ./fixtures/definitions/payments` exited 0 with
   `Valid definition tree: 6 agents, 3 repositories, 1 routers, 2 runners, 2 skills`;
   `factory export --factory demo-payments --out /tmp/wf-export` exited 0 with
   `Exported 15 files`; `factory import /tmp/wf-export --factory demo-payments` exited 0 with
   `Imported 15 files`; `factory run` printed a run uid and exited 0; `factory help` and bare
   `factory` exited 1 with usage; an unreachable base URL exited 3 with
   `Cannot connect to the API at http://127.0.0.1:3999; is the API running at ...`.
7. **TypeScript SDK.** A `tsx` script against the same server printed
   `factories: demo-web, demo-payments, demo-docs`, `tasks page: 2 nextCursor is set`,
   `metrics runs: 26 prsOpened: 9`, and `typed error: resource_not_found 404`.
8. **Python SDK.** The `FactoryClient` against the same server printed
   `factories: demo-web, demo-payments, demo-docs`, `tasks page: 2 next_cursor is set`,
   `succeeded runs: 50` (the first page of the 50-row default), `metrics totalRuns: 26 prsOpened: 9`,
   and `typed error: resource_not_found 404`.
9. **Production smoke.** `npm start` after a build served `/api/health` (body above),
   `/api/openapi.json`, and `/api/docs` on port 3000.
10. **A viewer is read-only.** As Vic, the factory and task reads succeed and the `PATCH` in item 2
    returns 403. API keys carry no scopes (spec §14.1), so a key acts as its owning user.

## Known limits

- **There is no v1 benchmarks route.** Benchmarks remain on `/api/app`; the SDKs have no
  `benchmarks.list`, and the OpenAPI document does not describe benchmark endpoints.
- **There are no v1 definition routes.** That is why the CLI's `import`/`export` fall back to
  `/api/app` (see deviations) and why an API-key client that wants definitions must use the app
  routes.
- **MCP over HTTP is stateless.** Each request builds a server and transport, so there is no
  session-scoped state; the client must send full context on every call. Stdio keeps one server
  for the process lifetime.
- **MCP tools reach the database directly.** Authorization is shared with the app through
  `requireFactoryAccess`/`resolveFactoryAccess`, but the guarantee is only as good as each tool
  using those helpers; an HTTP round-trip would have enforced it structurally.
- **`get_task(start_working: true)` never executes the commands it returns.** It computes
  `git worktree add` and `git checkout -b` strings and writes nothing to the caller's repository.
- **The Scalar bundle is large.** `/api/docs` serves a 4.7 MB script from the local build; the
  page is self-contained and offline, at the cost of that download.
- **The Python suite is not in CI.** `.github/workflows/ci.yml` runs the deterministic checks and
  Playwright only; `sdk/python/tests` must be run by hand (`pip install -q httpx pytest`, then
  `python3 -m pytest sdk/python/tests -q`).
- **The build still emits a chunk-size warning.** The SPA is one 1,576.61 kB chunk (493.77 kB
  gzip), above Vite's 500 kB warning threshold. It is a warning, not a failure.
- **Live mode remains post-spec.** Live harnesses, live judges, and real outbound provider calls
  are unchanged by Phase 6; see `docs/agents/status.md`. `start_connection` refuses with
  `501 feature_not_available` outside demo mode, after authorization, exactly as the HTTP route
  does, rather than writing a simulated connection.

## Resolved after this record

Five limits listed in the first version of this section were fixed by the follow-up work in
#79, #80, #83 and #84, merged at `73a0812`. They are recorded here so a reader of the history is
not misled by an older copy, and so the reason each existed is not lost.

| Was | Now |
|---|---|
| Neither SDK could read a run's prompt — no `runs.get` | `runs.get(runId)` in both clients (#80) |
| The Python SDK had no `scorers` | `scorers.list` in both (#80) |
| `factory help` exited 1 | `help`, `help <cmd>` and `--help` exit 0; no arguments still exits 1 (#84) |
| `validate` ignored the apply route's limits | One `src/core/definitions/limits.ts` feeds the apply route, `validate`, and the MCP validator (#84) |
| `export` left stale files in `--out` | Refuses a non-empty `--out` without `--force`, writes to a temporary directory, then swaps it in (#84) |

The same work also made `start_connection` report the real connection mode and refuse in live mode,
and paged `/api/v1/agent/environments` with a SQL keyset instead of sorting every row in memory
(#83). The gate on `main` at `73a0812`, after all four merges, is **999 tests in 79 files**
(984 + 2 from #80, + 10 from #84, + 3 from #83), with typecheck, lint and build at exit 0 and the
Python suite at 6 passed.
