# Warp Software Factory — Phase 6 Developer Surface Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the running app into a programmable product: a documented `/api/v1` surface with an OpenAPI contract and Scalar docs, a Factory MCP server exposing all 20 documented tools over HTTP and stdio, a `factory` CLI, and TypeScript and Python SDKs that are tested against a live server.

**Architecture:** Phase 6 adds no tables and no migrations. Every v1 route and every MCP tool is a thin adapter over the core modules the app already calls (`src/core/work-items.ts`, `runs.ts`, `metrics.ts`, `scorers.ts`, `benchmarks.ts`, `pull-requests.ts`, `conversations.ts`). Three rules shape the phase. First, **`/api/v1` and `/api/app` share one auth path and one error envelope** — `app.authenticate` already accepts a `Bearer wf_…` API key, and every failure is `{ error: { code, message, details } }` through `AppError`; v1 adds no second auth mechanism. Second, **v1 lists are cursor-paginated** (`?limit=50&cursor=…`, response `{ data, next_cursor }`) as spec §13.3 requires, while `/api/app` keeps its named-key envelopes so the SPA does not change. Third, **MCP tools and CLI commands call the HTTP surface, not the database**, except where the tool must read schema documents — so a tool cannot bypass RBAC.

**Tech Stack:** Node 24, TypeScript strict, Fastify 5, Drizzle/better-sqlite3, Zod, Vitest. New runtime dependencies, four: `@fastify/swagger` (route-schema → OpenAPI), `@scalar/fastify-api-reference` (the `/api/docs` UI the spec names), `@modelcontextprotocol/sdk` (Streamable HTTP + stdio transports), `commander` (CLI). The Python SDK uses `httpx`, declared in `sdk/python/pyproject.toml`, and is tested with `pytest`.

**Spec:** `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md` (§13.2 endpoint list, §13.3 pagination and error codes, §13.4 OpenAPI and SDKs, §14.1–§14.2 MCP server and its 20 tools, §17.3 API keys, §21.4 build and smoke, §22 phase boundary, §24 acceptance checklist, §26 Appendix B compatibility notes).

## Scope

Phase 6 owns, per spec §22 and §24:

- **`/api/v1`**: the Warp-compatible surface listed in §13.2 — factory, tasks, agent runs, conversations, schedules, scorers, benchmarks, metrics, costs, inbox, and the three existing `factory-files/schemas` routes.
- **OpenAPI**: `GET /api/openapi.json` generated from route schemas, and the Scalar UI at `GET /api/docs` (§13.4).
- **API keys**: creation, revocation, hashed storage, `last_used_at`, and `Bearer` authentication. **This already exists** (`src/core/auth.ts`, `src/server/plugins/auth.ts`, `src/server/routes/api-keys.ts`). Task 1 verifies it and adds nothing unless a gap appears.
- **Factory MCP**: Streamable HTTP at `/api/v1/mcp/factory`, stdio entry `npm run mcp`, and all 20 tools from §14.2.
- **CLI**: `factory run`, `runs`, `tasks`, `validate`, `import`, `export`, `mcp` (§7 table, `commander`).
- **SDKs**: `src/sdk/client.ts` (TypeScript) and `sdk/python/warp_factory/client.py` (Python), both tested against a running server (§13.4, §21.4).
- **The acceptance record** `docs/PHASE_6_ACCEPTANCE.md`, matching the Phase 4 and Phase 5 records.

Phase 6 explicitly does **not** own:

- **Live harnesses, live judges, and real outbound provider calls.** These are live mode, post-spec work. They carry no phase number: spec §22 has no phase for them, and §24's acceptance checklist does not mention them. `README.md`, `HANDOFF.md`, and `docs/agents/status.md` describe them that way; historical records keep their older "Phase 6" wording.
- **Responsive/accessibility polish, screenshots, the feature matrix, and the REA report.** Phase 7.
- **Networking policies, cloud-provider federation, managed workers, egress ranges, and artifact download endpoints.** §26 documents these as out of scope.
- **Read-only API key scopes.** §14.1 says there are none; a key acts as its owning user.

## Global Constraints

- Node.js 24, TypeScript strict, ESM, one `tsconfig.json`. `noUncheckedIndexedAccess` and `noImplicitOverride` stay on; every indexed access is `T | undefined`.
- All API failures use `{ "error": { "code", "message", "details" } }` through `AppError`, with the §13.3 code names (`invalid_request`, `authentication_required`, `not_authorized`, `resource_not_found`, `conflict`, `feature_not_available`, `internal_error`, …).
- **v1 reads and writes authorize exactly like `/api/app`**: `app.authenticate`, then `app.authorizeFactory(request, factoryUid, minimumRole)`. A tool or CLI command must never reach a factory the caller cannot see.
- Every mutation writes an `audit_log` row in the same transaction as the mutation. Adapters reuse core functions, so the audit rows come from the core; an adapter that writes a row directly must add its own.
- `transitionWorkItem` stays the only writer of `stage`, `status`, and `checkpoint`. **A route or tool that starts a stage-advancing run calls `dispatchNextRun`, never `enqueueRun`** — only the dispatcher applies factory policy and the spec-approval gate (§8.4). `enqueueRun` remains correct where no stage advance is involved: the follow-up route (`src/server/routes/runs.ts`) and benchmark trial creation (`src/core/benchmarks.ts`) keep calling it directly, and this phase does not change either.
- Pagination cursors are opaque to clients and must be rejected with `invalid_request` when malformed — never silently ignored.
- No new database tables and no changes to `/api/app` response shapes. Migrations are allowed **only** to add an index the new access path needs; the first is `pull_requests(factory_id, created_at)` for v1 list paging.
- **Demo mode needs no credentials.** Every task's tests run against the seeded demo database.

## Review Focus

The five failure modes most likely to bite a real caller, most likely first. Each gets a test in the task that owns the code.

1. **An API key whose user was deleted, or a revoked key, must answer 401 `authentication_required`** — not a 500 from a null dereference, and not a 200 with another user's data.
2. **A malformed or tampered cursor must answer 400 `invalid_request`** — not 500, and not a full-table scan that ignores it.
3. **A factory the caller cannot see must answer 404 `resource_not_found`** through both v1 and MCP — never 403 that confirms existence, never data.
4. **`get_task(start_working=true)` must never modify the caller's checkout**; it returns commands and the server writes nothing outside its own workspace.
5. **An SDK call that receives an error envelope must raise a typed error carrying `code`** — not a JSON parse failure or a bare HTTP status.

---

## File Structure

**Create — v1 API**

| File | Responsibility |
|---|---|
| `src/server/routes/v1/envelope.ts` | `encodeCursor`, `decodeCursor`, `parseListQuery`, and the `{ data, next_cursor }` list helper shared by every v1 list route |
| `src/server/routes/v1/factory.ts` | `GET /api/v1/factory`, `GET /api/v1/factory/:uid`, `POST /api/v1/factory/:uid/runs`, `GET /api/v1/factory/:uid/pull-requests` |
| `src/server/routes/v1/tasks.ts` | tasks CRUD, `cancel`, `task-by-conversation`, `task-by-run` |
| `src/server/routes/v1/agent.ts` | `POST /api/v1/agent/runs` and the run read/followup/interrupt/cancel set, conversations, models, environments |
| `src/server/routes/v1/schedules.ts` | `/api/v1/agent/schedules` CRUD plus pause/resume, mapped onto `automation_schedules` |
| `src/server/routes/v1/measurement.ts` | metrics, run-breakdown, the four cost routes, scorers, benchmarks |
| `src/server/routes/v1/inbox.ts` | `GET /api/v1/factory-inbox`, read/unread |

**Create — developer tooling**

| File | Responsibility |
|---|---|
| `src/server/openapi.ts` | Registers `@fastify/swagger` and the Scalar UI; exports the OpenAPI document for tests |
| `src/mcp/server.ts` | `createFactoryMcpServer(deps)` — builds the MCP server and registers all 20 tools |
| `src/mcp/tools/factories.ts` | `list_factories`, `get_factory_file_schema`, `validate_factory_files`, `create_factory` |
| `src/mcp/tools/teams.ts` | `list_teams`, `create_team`, `join_team`, `get_team_funding_status` |
| `src/mcp/tools/connections.ts` | `list_forge_repositories`, `list_tracker_scopes`, `start_connection`, `get_connection_status` |
| `src/mcp/tools/tasks.ts` | `list_tasks`, `search_task`, `get_task`, `send_task`, `complete_task` |
| `src/mcp/tools/foreman.ts` | `message_foreman`, `get_conversation`, `list_notification_routes` |
| `src/mcp/transport-http.ts` | Mounts Streamable HTTP at `/api/v1/mcp/factory` behind `app.authenticate` |
| `src/mcp/stdio.ts` | stdio entry (`npm run mcp`), key from `FACTORY_API_KEY`, base URL from `FACTORY_BASE_URL` |
| `src/cli/index.ts` | `commander` program with the seven commands |
| `src/sdk/client.ts` | `createFactoryClient` — typed TypeScript client over `/api/v1` |
| `sdk/python/warp_factory/client.py` | `FactoryClient` — sync `httpx` client with the same methods |
| `sdk/python/pyproject.toml` | Package metadata, `httpx` dependency, `pytest` extra |

**Modify**

- `src/server/app.ts` — register the six v1 route modules, the OpenAPI plugin, and the MCP HTTP route.
- `package.json` — four dependencies, `"mcp"`, `"cli"` and `"sdk:py:test"` scripts, and a `"bin": { "factory": "./dist/cli/index.js" }` entry.
- `docs/agents/commands.md` — the new commands and ports.
- `README.md` — a developer-surface section.
- `AGENTS.md` — one line pointing at the new surface doc.

---

## Task 1: v1 envelope, auth parity, and the factory surface

**Files:**
- Create: `src/server/routes/v1/envelope.ts`, `src/server/routes/v1/factory.ts`
- Modify: `src/server/app.ts`
- Test: `tests/api/v1-envelope.test.ts`, `tests/api/v1-factory.test.ts`

**Interfaces:**
- Consumes: `app.authenticate`, `app.authorizeFactory(request, uid, role)` (`src/server/plugins/auth.ts`); `listFactoryAccess`, `resolveFactoryAccess`, `requireFactoryAccess` (`src/core/access.ts`); `toFactorySummary`, `toFactoryDetail` (`src/server/plugins/auth.ts`); **`dispatchNextRun(deps: WorkerDeps, input: { factoryId, workItemId, title, prompt, requesterUserId, baseBranch? }): RunDto | null` (`src/core/orchestrator/worker.ts`) — the only way a route may start a run**; `createWorkItem` (`src/core/work-items.ts`); `listPrsForWorkItem` (`src/core/pull-requests.ts`); `validateApiKey` (`src/core/auth.ts`).
- Produces: `encodeCursor(value: { createdAt: string; id: string }): string`, `decodeCursor(raw: string): { createdAt: string; id: string }` (throws `AppError('invalid_request', …)`), `listResponse<T>(rows: T[], limit: number): { data: T[]; next_cursor: string | null }`, `parseListQuery(query: unknown): { limit: number; cursor: { createdAt: string; id: string } | null }`. Later tasks import these four from `./v1/envelope`.

- [ ] **Step 1: Write the failing tests**

`tests/api/v1-envelope.test.ts` — four cases: `encodeCursor`/`decodeCursor` round-trip; `decodeCursor('not-a-cursor')` throws `AppError` with code `invalid_request`; `parseListQuery({ limit: '500' })` clamps to 100; `listResponse` over `limit + 1` rows returns `next_cursor` non-null and trims the extra row.

`tests/api/v1-factory.test.ts` — with `makeApp()` and `loginAs(ctx.app, 'lin@acme.dev')`:
- `GET /api/v1/factory` returns `{ data: [...] }` with one entry per visible factory and `next_cursor: null`.
- `GET /api/v1/factory/:uid` for a factory the user cannot see returns 404 `resource_not_found`.
- The same two calls with `authorization: Bearer <key>` from a key minted by `POST /api/app/api-keys` return the same bodies (auth parity).
- A bearer key that was revoked returns 401 `authentication_required`.
- `GET /api/v1/factory/:uid/pull-requests?limit=1` returns one row and a non-null `next_cursor` when more exist.
- `POST /api/v1/factory/:uid/runs` with `{ prompt }` returns 201, and the run's `stage` is `TRIAGE`.
- **Gate regression (§8.4, §26):** a body that tries to choose the agent — `{ prompt, agent_uid: <the factory's IMPLEMENT agent uid>, stage: 'IMPLEMENT' }` — must not produce a run whose `stage` is `IMPLEMENT`. Assert that no run in the response has `stage: 'IMPLEMENT'`, and that a later `GET` of the task shows no IMPLEMENT run. This is the test that would have caught the pilot defect; do not weaken it to "the extra keys are ignored" without also asserting the stage. A new item is always `TRIAGE`, so this body must still answer 201 — if a strict schema makes it 400, say so in the test name and keep a second case for the 201 path.
- **The 409 branch needs its own case**, because a fresh item can never reach it: `requireSpecApproval` is only consulted when the item is already at `IMPLEMENT`. Drive an item to `IMPLEMENT` with no approved spec (or use a factory with no eligible agent for that stage), then `POST /factory/:uid/runs` and assert 409 `feature_not_available` with `details.work_item_uid` pointing at the work item that was created.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/api/v1-envelope.test.ts tests/api/v1-factory.test.ts`
Expected: FAIL — `Cannot find module '../../src/server/routes/v1/envelope'`, and 404 for every `/api/v1/factory` path.

- [ ] **Step 3: Implement `v1/envelope.ts` and `v1/factory.ts`**

`envelope.ts`: base64url of `JSON.stringify({ createdAt, id })`; `decodeCursor` catches `JSON.parse` and shape errors and rethrows `new AppError('invalid_request', 'Invalid cursor', 400)`; `limit` defaults to 50 and clamps to `[1, 100]`. `factory.ts`: `createV1FactoryRoutes({ db, events, config })` — `config` is needed because `WorkerDeps` requires `db`, `events`, `dataDir`, `secretKey`, `allowCommands`, `demoSpeed`, `keepWorkspaces`, and `runTimeoutMs` (`cancelPollMs` is optional); register it in `app.ts` the way `createWorkItemRoutes({ db, events, config })` is registered. `GET /api/v1/factory/:uid/pull-requests` returns a **list projection**, not `PullRequestDto`: `PullRequestDto` carries `diff`, `body`, and `checks`, so returning it per row would ship whole patches in a paginated list. Project `{ id, uid, workItemId, repositoryId, number, title, branch, baseBranch, status, authorType, url, additions, deletions, filesChanged, createdAt }` and keep the full DTO for the single-resource route Task 2 adds. Add migration `0008_v1_pull_requests_factory_idx.sql` with `CREATE INDEX pull_requests_factory_created_idx ON pull_requests (factory_id, created_at DESC)` and the matching `index(...)` entry in `src/db/schema.ts`; without it the query scans and sorts the table.

Every route sets `{ preHandler: app.authenticate }` then calls `app.authorizeFactory(request, uid, role)` — the shared decorator, never `resolveFactoryAccess` by hand. Minimum role: `VIEWER` for `GET /factory`, `GET /factory/:uid`, and `GET /factory/:uid/pull-requests`; `FACTORY_USER` for `POST /factory/:uid/runs`, matching `/api/app/factories/:uid/work-items`. The decorator defaults to `VIEWER`, so the write route must pass the role explicitly. Return `{ factory }` for a single resource and `listResponse(...)` for lists.

`POST /api/v1/factory/:uid/runs` **must not name an agent**. Spec §26: "`POST /factory/:uid/runs` resolves the foreman server-side, as documented." The body is `{ prompt, title? }` only; an omitted `title` is the prompt's first non-empty line truncated to 200 characters, because `createWorkItem` requires a non-empty title. Create the work item with `createWorkItem`, publish `work_item.created` exactly as `/api/app` does (`src/server/routes/work-items.ts`), then start the run with `dispatchNextRun(workerDeps, { factoryId, workItemId, title, prompt, requesterUserId: user.id })` — the same call `/api/app/factories/:uid/work-items` makes. `dispatchNextRun` applies `nextDispatchFor` (factory policy) and returns `null` when `requireSpecApproval` refuses to IMPLEMENT, which is why a route must never call `enqueueRun` directly: doing so lets an API caller start an IMPLEMENT run on a work item with no approved spec.

When `dispatchNextRun` returns `null`, answer 409 `feature_not_available` with `details.work_item_uid` — the work item is legitimately created, and the caller must be able to find it. Otherwise answer 201 with `{ run, work_item_uid }`: the success body must be able to address the new task the same way the 409 body does, because `run.workItemId` is an internal id, not the uid callers use.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/api/v1-envelope.test.ts tests/api/v1-factory.test.ts`
Expected: PASS, at least 11 tests, including the gate regression.

- [ ] **Step 5: Run the full gate and commit**

Run: `npm run typecheck && npm run lint && npm test && npm run build`
Expected: all exit 0; the test count grows by the new cases and no existing test changes.

```bash
git add src/server/routes/v1 src/server/app.ts tests/api/v1-envelope.test.ts tests/api/v1-factory.test.ts
git commit -m "feat(api): add v1 envelope and factory surface with API-key auth parity"
```

---

## Task 2: v1 tasks

**Files:**
- Create: `src/server/routes/v1/tasks.ts`
- Modify: `src/server/app.ts`
- Test: `tests/api/v1-tasks.test.ts`

**Interfaces:**
- Consumes: `envelope.ts` from Task 1; `createWorkItem`, `listWorkItems`, `getWorkItem`, `updateWorkItem`, `transitionWorkItem` (`src/core/work-items.ts`); `requestRunCancel` (`src/core/runs.ts`); `createMessage`, `listMessages` (`src/core/conversations.ts`); `answerQuestion`, `createQuestion` (`src/core/orchestrator/gates.ts`).
- Produces: the routes themselves; no exported functions. Task 10 (TS SDK) and Task 11 (Python SDK) call them by path.

- [ ] **Step 1: Write the failing tests**

`tests/api/v1-tasks.test.ts` covers, against a seeded factory: `GET /api/v1/factory/:uid/tasks` returns `{ data, next_cursor }`; `POST` creates and returns 201 with `uid`; `GET /:taskUid` returns the task with its runs; `PATCH` changes `title`; `DELETE` on an ACTIVE task returns 409 `conflict`; `POST /:taskUid/cancel` transitions it and returns the task; `GET /api/v1/factory/:uid/task-by-run?runId=…` and `task-by-conversation?conversationId=…` both resolve the owning task; a `VIEWER` gets 403 `not_authorized` on `PATCH`; a task UID from another factory returns 404.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/api/v1-tasks.test.ts`
Expected: FAIL with 404 for every path.

- [ ] **Step 3: Implement the routes**

Every mutation goes through the core function that already writes the audit row; the route only parses, authorizes, and shapes the response. `DELETE` refuses a non-terminal task with `conflict` (the core has no hard delete; the route cancels instead and returns 200 — state this in the OpenAPI description in Task 6).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/api/v1-tasks.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the full gate and commit**

Run: `npm run typecheck && npm run lint && npm test && npm run build`

```bash
git add src/server/routes/v1/tasks.ts src/server/app.ts tests/api/v1-tasks.test.ts
git commit -m "feat(api): add v1 task routes"
```

---

## Task 3: v1 agent runs and conversations

**Files:**
- Create: `src/server/routes/v1/agent.ts`
- Modify: `src/server/app.ts`
- Test: `tests/api/v1-agent.test.ts`

**Interfaces:**
- Consumes: `envelope.ts`; `getRun`, `getRunByUid`, `listRunsForWorkItem`, `requestRunCancel` (`src/core/runs.ts`); `dispatchNextRun` (`src/core/orchestrator/worker.ts`) for run creation; `listMessages` (`src/core/conversations.ts`); `RUN_SOURCES` and the harness registry in `src/core/harness/`; `listRunEvents` (`src/core/run-events.ts`) for the timeline.
- Produces: routes only.

- [ ] **Step 1: Write the failing tests**

`tests/api/v1-agent.test.ts`: `GET /api/v1/agent/runs?state=SUCCEEDED` filters; `?limit=2` paginates; an unknown `state` value returns 400 `invalid_request`; `GET /api/v1/agent/runs/:runId` 404s for another user's run; `POST /api/v1/agent/runs` with a `factory_uid` and `prompt` returns 201, the run is `TRIAGE`, and the run appears in the factory's task list; a body naming an IMPLEMENT `agent_uid` still produces a `TRIAGE` run, not an IMPLEMENT one; `POST /:runId/followups` on a running run returns 409 `conflict`; `GET /api/v1/agent/models` and `/environments` return `{ data }`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/api/v1-agent.test.ts`
Expected: FAIL with 404.

- [ ] **Step 3: Implement the routes**

`state`, `source`, `harness` and date filters are validated against the enums the core already uses; an unknown value is `invalid_request`, not an empty list. `followups` and `interrupt` delegate to the same core calls `/api/app/runs/:uid/*` uses. `POST /api/v1/agent/runs` creates its work item and then calls `dispatchNextRun`, never `enqueueRun`, and never with a caller-chosen agent. Task 1 builds `WorkerDeps` from `{ db, events, config }` inside `createV1FactoryRoutes`; this task needs the same object, so **hoist it**: add `buildWorkerDeps({ db, events, config }): WorkerDeps` to `src/core/orchestrator/worker.ts` (or a small helper next to it) and have both route modules take `{ db, events, config }` and call it. Register `createV1AgentRoutes({ db, events, config })` in `app.ts` the same way. Do not duplicate the field list in two files — the reviewer's finding on the first attempt was that a hand-copied `WorkerDeps` drifts.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/api/v1-agent.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the full gate and commit**

```bash
git add src/server/routes/v1/agent.ts src/server/app.ts tests/api/v1-agent.test.ts
git commit -m "feat(api): add v1 agent run and conversation routes"
```

---

## Task 4: v1 schedules over automation schedules

**Files:**
- Create: `src/server/routes/v1/schedules.ts`
- Modify: `src/server/app.ts`
- Test: `tests/api/v1-schedules.test.ts`

**Interfaces:**
- Consumes: `envelope.ts`; `parseCron` (`src/core/scheduler.ts`); the `automationSchedules` table (`src/db/schema.ts`); `nextRunFor` logic from `src/server/routes/schedules.ts`.
- Produces: routes only. `scheduleId` is the `automation_schedules.id`, and a create body must carry `automation_uid` — record this in the OpenAPI description in Task 6.

- [ ] **Step 1: Write the failing tests**

`tests/api/v1-schedules.test.ts`: `GET /api/v1/agent/schedules` lists the seeded schedule; `POST` with `{ automation_uid, cron }` creates one and returns 201; a second `POST` for the same automation returns 409 `conflict`; an invalid cron returns 400 `invalid_request`; `POST /:scheduleId/pause` sets `enabled: false` and `resume` restores it; `PUT` with a new cron recomputes `next_run_at`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/api/v1-schedules.test.ts`
Expected: FAIL with 404.

- [ ] **Step 3: Implement the routes**

Thin adapter over the same table the `/api/app/factories/:uid/automations/:automationUid/schedule` routes use; no second scheduler.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/api/v1-schedules.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the full gate and commit**

```bash
git add src/server/routes/v1/schedules.ts src/server/app.ts tests/api/v1-schedules.test.ts
git commit -m "feat(api): add v1 schedule routes"
```

---

## Task 5: v1 measurement and inbox

**Files:**
- Create: `src/server/routes/v1/measurement.ts`, `src/server/routes/v1/inbox.ts`
- Modify: `src/server/app.ts`
- Test: `tests/api/v1-measurement.test.ts`, `tests/api/v1-inbox.test.ts`

**Interfaces:**
- Consumes: `envelope.ts`; `computeMetrics`, `computeMetricsSeries` (`src/core/metrics.ts`); `listScorers`, `findScorerByUid`, `listScorerResults`, `computeScorerMetrics`, `dispatchScorer` (`src/core/scorers.ts`); `listBenchmarks`, `findBenchmarkByUid`, `listBenchmarkTasks`, `listBenchmarkRuns`, `getBenchmarkRun`, `listTrials`, `launchBenchmark` (`src/core/benchmarks.ts`); `attentionItems` (`src/db/schema.ts`).
- Produces: routes only. Task 6 documents them; Tasks 10–11 wrap them.

- [ ] **Step 1: Write the failing tests**

`tests/api/v1-measurement.test.ts`: `GET /api/v1/factory/:uid/metrics` matches `computeMetrics` for the default range; `?from=&to=` narrows it; an inverted range returns 400 `invalid_request`; the four cost routes return the same numbers as `/api/app`; `GET .../scorers` paginates; `POST /api/v1/factory/:factoryUid/scorers/:scorerUid/dispatch` with `{ run_uid }` returns the result and is audited; `GET /api/v1/factory/runs/:runId/scores` returns every scorer result for the run; a `VIEWER` cannot dispatch (403).

`tests/api/v1-inbox.test.ts`: `GET /api/v1/factory-inbox` returns `{ data }` scoped to the caller; `POST /notifications/read` with two ids marks both; an id belonging to another user returns 404 and marks nothing.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/api/v1-measurement.test.ts tests/api/v1-inbox.test.ts`
Expected: FAIL with 404.

- [ ] **Step 3: Implement the routes**

Metrics and costs return the same computed values as the app routes (call the same functions, do not re-derive). Dispatch is EDITOR+, audited by the core.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/api/v1-measurement.test.ts tests/api/v1-inbox.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the full gate and commit**

```bash
git add src/server/routes/v1/measurement.ts src/server/routes/v1/inbox.ts src/server/app.ts tests/api/v1-measurement.test.ts tests/api/v1-inbox.test.ts
git commit -m "feat(api): add v1 measurement and inbox routes"
```

---

## Task 6: OpenAPI document and Scalar docs

**Files:**
- Create: `src/server/openapi.ts`
- Modify: `src/server/app.ts`, `package.json` (add `@fastify/swagger`, `@scalar/fastify-api-reference`), `README.md`
- Test: `tests/api/openapi.test.ts`

**Interfaces:**
- Consumes: every v1 route from Tasks 1–5 and `createDefinitionRoutes`' existing `/api/v1/factory-files/*` routes.
- Produces: `registerOpenApi(app): Promise<void>` and `GET /api/openapi.json`, `GET /api/docs`.

- [ ] **Step 1: Write the failing tests**

`tests/api/openapi.test.ts`: `GET /api/openapi.json` returns 200 with `openapi` starting `3.`, `info.title` present, and `paths` containing `/api/v1/factory/{uid}/tasks` and `/api/v1/agent/runs`; every v1 path declares at least one response; no `/api/app/*` path appears; `GET /api/docs` returns 200 HTML mentioning Scalar. A second test asserts the document validates against a JSON-Schema draft-04 subset via `ajv` (already a dependency) with no errors.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/api/openapi.test.ts`
Expected: FAIL — 404 for both paths.

- [ ] **Step 3: Implement**

Register `@fastify/swagger` with `openapi: { openapi: '3.1.0', info: { title: 'Factory Floor API', version: '1.0.0' } }`, expose the document at `/api/openapi.json`, and mount `@scalar/fastify-api-reference` at `/api/docs`. Add `schema` blocks to each v1 route: `params`, `querystring`, and `response` per status code, plus `tags`. Exclude `/api/app/*` with the plugin's route filter. Document the two deliberate divergences: `DELETE` on a task cancels rather than deletes, and a schedule create needs `automation_uid`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/api/openapi.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the full gate, update README, and commit**

Add a "Developer surface" section to `README.md`: `/api/openapi.json`, `/api/docs`, `Authorization: Bearer wf_…`, and one `curl` example.

```bash
git add src/server/openapi.ts src/server/app.ts package.json package-lock.json tests/api/openapi.test.ts README.md
git commit -m "feat(api): generate OpenAPI and serve Scalar docs"
```

---

## Task 7: MCP transport and the discovery tools

**Files:**
- Create: `src/mcp/server.ts`, `src/mcp/tools/factories.ts`, `src/mcp/tools/teams.ts`, `src/mcp/transport-http.ts`, `src/mcp/stdio.ts`
- Modify: `src/server/app.ts`, `package.json` (add `@modelcontextprotocol/sdk`, script `"mcp": "tsx src/mcp/stdio.ts"`)
- Test: `tests/api/mcp-factory.test.ts`

**Interfaces:**
- Consumes: `McpServer` from `@modelcontextprotocol/sdk/server/mcp.js`, `StreamableHTTPServerTransport` from `@modelcontextprotocol/sdk/server/streamableHttp.js`, `StdioServerTransport`; `listFactoryAccess` (`src/core/access.ts`); `definitionDocuments`, `schemaDocumentJson` (`src/core/definitions/`); `teams`, `teamMemberships` (`src/db/schema.ts`).
- Produces: `createFactoryMcpServer(deps: McpServerDeps): McpServer`; each tool file exports `registerXxxTools(server: McpServer, deps: ToolDeps): void` where `type ToolDeps = { db: Db; auth: AuthUser; baseUrl: string; workerDeps: WorkerDeps }`. `workerDeps` is built once at bootstrap from `{ db, events, config }` and threaded through, because Task 8's `send_task` must call `dispatchNextRun` and cannot construct `WorkerDeps` from `{ db, auth, baseUrl }`. `McpServerDeps = { db: Db; auth: AuthUser; baseUrl: string; workerDeps: WorkerDeps }`. Task 8 adds the remaining three tool files to the same `register` list.

- [ ] **Step 1: Write the failing tests**

`tests/api/mcp-factory.test.ts`: `POST /api/v1/mcp/factory` with a `tools/list` JSON-RPC body and a bearer key returns the 8 tools registered in this task (`list_factories`, `get_factory_file_schema`, `validate_factory_files`, `create_factory`, `list_teams`, `create_team`, `join_team`, `get_team_funding_status`); `tools/call` for `list_factories` returns `structuredContent.factories` and `content[0].text` parsing to the same object; a call with no auth header returns 401; `list_factories` for a user with access to one factory returns exactly that one. A stdio test spawns `tsx src/mcp/stdio.ts` with `FACTORY_API_KEY` set, performs `initialize` + `tools/list`, and asserts the same tool names — skip with a clear message if `spawn` is unavailable in the test environment.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/api/mcp-factory.test.ts`
Expected: FAIL with 404 on `/api/v1/mcp/factory`.

- [ ] **Step 3: Implement**

`createFactoryMcpServer` builds one `McpServer` per request (stateless), registers tools, and every result is `{ content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload }` with `payload.links.ui` pointing at the local page. The HTTP route authenticates with `app.authenticate` and passes `request.auth` into `createFactoryMcpServer`; **no tool reads a factory the caller cannot see** — `list_factories` uses `listFactoryAccess`, and every factory-scoped tool calls `authorizeFactory` before touching a row. `stdio.ts` reads `FACTORY_API_KEY` and `FACTORY_BASE_URL` and fails with a remediation message when the key is absent.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/api/mcp-factory.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the full gate and commit**

```bash
git add src/mcp src/server/app.ts package.json package-lock.json tests/api/mcp-factory.test.ts
git commit -m "feat(mcp): add Factory MCP server with HTTP and stdio transports"
```

---

## Task 8: the remaining MCP tools

**Files:**
- Create: `src/mcp/tools/connections.ts`, `src/mcp/tools/tasks.ts`, `src/mcp/tools/foreman.ts`
- Modify: `src/mcp/server.ts`
- Test: `tests/api/mcp-tools.test.ts`

**Interfaces:**
- Consumes: `ToolDeps` and the registration pattern from Task 7 (including `deps.workerDeps`); `dispatchNextRun` (`src/core/orchestrator/worker.ts`); `integrations` (`src/db/schema.ts`); `repositories` (`src/db/schema.ts`); `listWorkItems`, `getWorkItem` (`src/core/work-items.ts`); `searchFactoryData` (`src/core/search.ts`); `createMessage`, `listMessages` (`src/core/conversations.ts`); `createWorkItem`, `transitionWorkItem` (`src/core/work-items.ts`).
- Produces: all 20 tools listed by `tools/list`.

- [ ] **Step 1: Write the failing tests**

`tests/api/mcp-tools.test.ts`: `tools/list` returns exactly 20 names matching the §14.2 table, asserted as a sorted array literal; `get_task` for another user's task returns `isError: true` with `resource_not_found`; `get_task` with `start_working: true` returns `suggestedCommands` and the test asserts the seeded repository's `git status --porcelain` output is unchanged before and after the call; `send_task` creates a task and returns its `uid`; `complete_task` on a task with an unmerged PR returns `isError: true` with `conflict`; `message_foreman` appends to the conversation and `get_conversation` returns it; `list_notification_routes` returns the demo destinations.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/api/mcp-tools.test.ts`
Expected: FAIL — `tools/list` returns 8 names, not 20.

- [ ] **Step 3: Implement the three tool files and register them**

`get_task(start_working: true)` computes the worktree path and returns `git worktree add …` and `git -C … checkout -b …` strings; it never runs them and never writes to a caller's repository. `send_task` starts its work item with `dispatchNextRun`, exactly as Task 1 and Task 3 do — a tool that called `enqueueRun` would hand an MCP client the same spec-gate bypass.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/api/mcp-tools.test.ts`
Expected: PASS, 20 tools.

- [ ] **Step 5: Run the full gate and commit**

```bash
git add src/mcp/tools src/mcp/server.ts tests/api/mcp-tools.test.ts
git commit -m "feat(mcp): add the remaining twelve Factory MCP tools"
```

---

## Task 9: the CLI

**Files:**
- Create: `src/cli/index.ts`, `src/cli/client.ts`
- Modify: `package.json` (add `commander`, `"bin": { "factory": "./dist/cli/index.js" }`, script `"cli": "tsx src/cli/index.ts"`), `docs/agents/commands.md`
- Test: `tests/cli/cli.test.ts`

**Interfaces:**
- Consumes: `commander`; `node:child_process` for the spawned end-to-end test.
- Produces: `main(argv: string[]): Promise<number>` exported from `src/cli/index.ts` so tests call it directly; commands `run`, `runs`, `tasks`, `validate`, `import`, `export`, `mcp`.

- [ ] **Step 1: Write the failing tests**

`tests/cli/cli.test.ts` calls `main([...])` with `FACTORY_BASE_URL` pointed at a `makeApp()` listener: `factory tasks list --factory <uid>` prints a table and exits 0; `factory run --factory <uid> --prompt "…"` prints the new run id; `factory validate ./schemas/warp/v1alpha1/factory.schema.json` exits 0 and an invalid document exits 2 with the validation error; `factory import ./fixtures/factory` and `export --factory <uid> --out /tmp/x` round-trip; `factory` with no arguments prints usage and exits 1; an unreachable server prints a remediation line and exits 3 rather than a stack trace.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/cli/cli.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

`commander` program with one subcommand per verb; `client.ts` holds the HTTP calls and the exit-code mapping (0 ok, 1 usage, 2 validation, 3 connection). `factory mcp` starts the stdio server from Task 7.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/cli/cli.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the full gate and commit**

```bash
git add src/cli package.json package-lock.json docs/agents/commands.md tests/cli
git commit -m "feat(cli): add the factory command"
```

---

## Task 10: the TypeScript SDK

**Files:**
- Create: `src/sdk/client.ts`
- Modify: `README.md`
- Test: `tests/sdk/client.test.ts`

**Interfaces:**
- Consumes: `fetch` (global) and the v1 paths from Tasks 1–5.
- Produces: `createFactoryClient(options: { baseUrl: string; apiKey?: string; fetchImpl?: typeof fetch }): FactoryClient`, where `FactoryClient` has `factories.list()`, `factories.get(uid)`, `tasks.list(factoryUid, query?)`, `tasks.create(factoryUid, input)`, `tasks.get(factoryUid, taskUid)`, `runs.list(query?)`, `runs.create(input)`, `runs.followUp(runId, message)`, `scorers.list(factoryUid)`, `benchmarks.list(factoryUid)`, `schemas.catalog()`, and `metrics.get(factoryUid, range?)` — each returning a typed promise and throwing `FactoryApiError` with `code` and `status` on an error envelope.

- [ ] **Step 1: Write the failing tests**

`tests/sdk/client.test.ts`: against a `makeApp()` listener, `factories.list()` returns the same array as the raw route; `tasks.create` then `tasks.get` round-trips; a 404 raises `FactoryApiError` with `code === 'resource_not_found'` and `status === 404`; a malformed JSON body raises `FactoryApiError` with `code === 'internal_error'` rather than `SyntaxError`; a paginated `tasks.list` returns `nextCursor` and a second call with it returns different rows.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/sdk/client.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

A thin wrapper: one private `request<T>()` that sets `authorization`, parses JSON, and converts `{ error }` into `FactoryApiError`. No retries, no caching.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/sdk/client.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the full gate, document, and commit**

Add the SDK to the README developer-surface section with a three-line example.

```bash
git add src/sdk tests/sdk/client.test.ts README.md
git commit -m "feat(sdk): add the TypeScript client"
```

---

## Task 11: the Python SDK

**Files:**
- Create: `sdk/python/warp_factory/__init__.py`, `sdk/python/warp_factory/client.py`, `sdk/python/pyproject.toml`, `sdk/python/tests/test_client.py`
- Modify: `package.json` (scripts `"sdk:py:test"` and `"start:test"`: boot the API on a free port with `DATABASE_URL=file:./data/test/factory.db` and seed it), `docs/agents/commands.md`
- Test: `sdk/python/tests/test_client.py`

**Interfaces:**
- Consumes: the v1 HTTP surface.
- Produces: `FactoryClient(base_url, api_key=None, client=None)` with `factories.list()`, `factories.get(uid)`, `tasks.list(factory_uid, limit=None, cursor=None)`, `tasks.create(factory_uid, prompt, title=None)`, `runs.list(state=None)`, `metrics.get(factory_uid, from_=None, to=None)`, `schemas.catalog()`; raises `FactoryApiError(code, message, status)`.

- [ ] **Step 1: Write the failing test**

`sdk/python/tests/test_client.py` uses `pytest` and a fixture that spawns `npm run start:test` (a new script that boots the API on a free port with a temp database) and waits for `/api/health`: `test_list_factories_returns_seeded_factory`, `test_create_and_get_task`, `test_missing_resource_raises_typed_error` (`pytest.raises(FactoryApiError)` with `code == "resource_not_found"`), `test_pagination_cursor_round_trip`.

- [ ] **Step 2: Run the test to verify it fails**

Run: `python -m pytest sdk/python/tests -q`
Expected: FAIL — `ModuleNotFoundError: No module named 'warp_factory'`.

- [ ] **Step 3: Implement the client**

Sync `httpx.Client`, one `_request()` helper that raises `FactoryApiError` on `{"error": {...}}`, snake_case arguments mapped to the documented query names.

- [ ] **Step 4: Run the test to verify it passes**

Run: `python -m pytest sdk/python/tests -q`
Expected: PASS, 4 tests.

- [ ] **Step 5: Run the full gate and commit**

```bash
git add sdk/python package.json docs/agents/commands.md
git commit -m "feat(sdk): add the Python client and its smoke test"
```

---

## Task 12: Phase 6 acceptance record

**Files:**
- Create: `docs/PHASE_6_ACCEPTANCE.md`
- Modify: `docs/agents/status.md`, `HANDOFF.md`, `README.md`
- Test: none (documentation task; every number must come from a command run on the branch)

**Interfaces:**
- Consumes: the merged results of Tasks 1–11.
- Produces: the record Phase 7's acceptance checklist cites.

- [ ] **Step 1: Measure every gate on the branch**

Run and capture: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `npx playwright test` (with the documented system-Chromium override), `python -m pytest sdk/python/tests -q`, `PORT=3000 APP_URL=http://localhost:3000 npm start` plus `curl -fsS http://localhost:3000/api/health`, `curl -fsS http://localhost:3000/api/openapi.json | head -c 200`, and `npm run cli -- --help`.

- [ ] **Step 2: Write the record**

Follow the structure of `docs/PHASE_5_ACCEPTANCE.md`: what shipped, the PR table with merge commits, deviations, automated checks with measured counts, manual checks with observed output, and known limits. Name the four new dependencies and why each was taken. State the two divergences documented in Task 6 and the fact that MCP tools reach the database through the same authorization path as the app.

- [ ] **Step 3: Update the living documents**

`docs/agents/status.md`: add the Phase 6 row and a "Phase 6 is built" section; `HANDOFF.md`: add §12c; `README.md`: link the record. Do not restate numbers that Step 1 did not produce.

- [ ] **Step 4: Run the full gate and commit**

```bash
git add docs/PHASE_6_ACCEPTANCE.md docs/agents/status.md HANDOFF.md README.md
git commit -m "docs: record Phase 6 acceptance"
```

---

## Fleet shape

Twelve tasks, three waves. Wave 1 is independent and parallel: Tasks 1, 2, 3, 4, 5, and 7 share only `v1/envelope.ts` (Task 1 owns it) and `src/server/app.ts` (one line per module — expect a trivial conflict, resolved by keeping both). Wave 2: Task 6 needs 1–5; Task 8 needs 7. Wave 3: Tasks 9, 10, and 11 need the v1 surface; Task 12 needs everything merged.

One worker per issue, one PR per issue, merge in wave order, re-run the gates after each merge.
