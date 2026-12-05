# Factory Floor

A local-first software factory: a Fastify + SQLite + React application that turns tracked work
into runs, reviews, and pull requests, with an audited trail for every mutation.

This is a reconstruction of the Warp Factories concept. It is **not affiliated with Warp** and
does not copy Warp assets, fonts, icons, or copy.

## Phase 1: Foundation

```bash
cp .env.example .env
npm install
npm run dev
```

Open http://localhost:5173/login and choose a demo user. Password: `factory`.

| User | Email | Role |
|---|---|---|
| Ada Lovelace | ada@acme.dev | Admin |
| Lin Chen | lin@acme.dev | Editor |
| Sam Rivera | sam@acme.dev | Factory user |
| Vic Owen | vic@acme.dev | Viewer |

The API runs on http://localhost:3001. Health: `curl http://localhost:3001/api/health`.
It binds to loopback by default; set `HOST=0.0.0.0` to expose it beyond this machine.

Demo mode needs no external credentials. It generates `data/demo-session-secret` and
`data/demo-factory-secret` on first start. Set `SESSION_SECRET` and `FACTORY_SECRET_KEY` to
use explicit values. Non-demo mode requires both.

For local production, build the SPA and set the browser origin:

```bash
npm run build
PORT=3000 APP_URL=http://localhost:3000 npm start
```

Then open http://localhost:3000.

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Vite + API with reload |
| `npm run build` | Build the SPA and typecheck |
| `npm start` | Production server (serves `dist/web`) |
| `npm test` | Unit and API tests |
| `npm run test:e2e` | Playwright tests |
| `npm run setup:browsers` | Install Chromium |
| `npm run typecheck` | TypeScript check |
| `npm run lint` | ESLint |
| `npm run db:migrate` | Apply SQL migrations |

## Phase 2: Domain and UI

Phase 2 adds the domain schema, the definition pipeline, the internal app API, and the full UI.
It covers factories, repositories, agents, routers, skills, runners, environments, secrets, MCP
servers, integrations, definitions, work items, conversations, search, and server-sent events.

| Route | Page |
|---|---|
| `/` | Inbox with waiting, active, blocked, failed, and complete groups |
| `/factories/new` | Three-step factory wizard |
| `/factories/:uid` | Factory dashboard |
| `/factories/:uid/agents` | Agent hierarchy |
| `/factories/:uid/agents/:name` | Agent prompt, skills, and tools |
| `/factories/:uid/routers` | Model routers |
| `/factories/:uid/runners` | Runners and local availability |
| `/factories/:uid/environments` | Environments |
| `/factories/:uid/skills` | Factory-wide and agent skills |
| `/factories/:uid/secrets` | Encrypted secrets |
| `/factories/:uid/mcp` | MCP servers |
| `/factories/:uid/integrations` | Demo integrations |
| `/factories/:uid/definition` | Definition editor |
| `/factories/:uid/settings` | Identity, repositories, access, delete |
| `/work-items/:uid` | Conversation, timeline, and live updates |

The demo seeds three factories (Payments, Docs, Web) with 5 repositories, 12 agents, 2 routers,
4 runners, 5 skills, 3 environments, 3 MCP servers, 4 secrets, 6 integrations, 8 work items, and
24 conversation messages. The seed is deterministic and needs no external credentials.

The local Git runner and orchestrator arrive in Phase 3. macOS and Windows runners are visible
but not executable on this machine; only Linux executes locally.

Run the browser suite with `npm run test:e2e` after `npm run setup:browsers`. The acceptance
record and its commands are in `docs/PHASE_2_ACCEPTANCE.md`.

## Phase 3: Orchestrator

Phase 3 turns a work item into a chain of runs. A run is one stage of work — triage, spec,
implement, review, verify — executed by an agent against a real Git worktree.

### Run lifecycle

```
TRIAGE → SPEC → [spec approval] → IMPLEMENT → REVIEW → [PR review] → [merge] → COMPLETE
```

`TRIAGE` and `SPEC` run unattended. `SPEC_APPROVAL`, `PR_REVIEW`, and `MERGE` are human gates:
the work item sits at `WAITING_ON_HUMAN` until a person acts. A blocking review sends the item
back to `IMPLEMENT` and increments its revision count, up to three revisions. Every stage
transition goes through one writer, and every mutation writes an audit row in the same
transaction.

The queue runs at most three runs globally and two per factory, with at most one
stage-advancing run per work item. Claims are atomic, and stale `INPROGRESS` runs are recovered
on startup with a run event and an attention item.

### Demo harness

`demo` is the default harness. It is deterministic, needs no credentials, and produces a real
commit, a real diff, and real test output in the run's worktree. Every event it emits is
labelled `harness: "demo"` so simulated work is never presented as a live model.

`verify` drives a real browser or reports `BLOCKED`. It never reports a pass it did not
observe.

Live harnesses (`openai`, `anthropic`, `claude-code`, `codex`) report unavailable until live mode
(post-spec; see `docs/agents/status.md`).

### Local Git

Runs execute in worktrees under `data/workspaces/<run-id>` checked out from the repositories
under `data/repos`. Branches are named `factory/<work-item-uid>-<slug>`. Git operations never
touch the application repository, never force-push, and never resolve a merge conflict
automatically: a conflict aborts the merge, keeps the pull request open, and surfaces the
conflict to a human. Merging is always a human action.

Worktrees are removed after a run reaches a terminal state unless `KEEP_WORKSPACES=true`.

### Routes

| Route | Purpose |
|---|---|
| `POST /api/app/factories/:uid/work-items` | Create an item and dispatch its triage run |
| `GET /api/app/work-items/:uid` | Work item with runs, pull requests, and the pending question |
| `POST /api/app/work-items/:uid/approve-spec` | Approve the pending spec |
| `POST /api/app/work-items/:uid/request-spec-changes` | Send the spec back for revision |
| `POST /api/app/work-items/:uid/answer` | Answer a pending question |
| `POST /api/app/work-items/:uid/merge` | Merge the pull request |
| `POST /api/app/work-items/:uid/cancel` | Cancel the item and its active runs |
| `GET /api/app/runs/:uid` | Run detail with events and artifacts |
| `GET /api/app/runs/:uid/events` | Run event replay |
| `POST /api/app/runs/:uid/cancel` | Request cancellation of one run |
| `POST /api/app/runs/:uid/interrupt` | Interrupt one run |
| `POST /api/app/runs/:uid/followups` | Queue a follow-up run at the same stage |
| `GET /api/app/attention` | Attention items awaiting a human |
| `POST /api/app/attention/:id/resolve` | Resolve an attention item |
| `POST /api/app/attention/:id/undo` | Reopen an attention item |
| `GET /api/app/events` | Server-sent events, including `run.event` |

Cancelling a work item cancels its queued runs immediately and asks the worker to stop any
run that is already executing. Cancelling a run sets a flag the worker checks, so a run that
is already executing stops at the next check rather than instantly. Cancelling a *run* does
not cancel the *work item*: the item is handed back as `WAITING_ON_HUMAN` with a `QUESTION`
attention so a human can steer or retry it, and only `POST /api/app/work-items/:uid/cancel`
moves an item to `CANCELLED`. Interrupting a run does the same and finishes the run
`INTERRUPTED`.

An agent identity gets `403` from approving a spec, requesting spec changes, merging, answering
a question, and cancelling a work item.

The acceptance record and its commands are in `docs/PHASE_3_ACCEPTANCE.md`.

## Developer surface

The v1 API describes itself. The app serves the OpenAPI document and a Scalar reference built
from it, both without network access:

| URL | What it is |
|---|---|
| `/api/openapi.json` | The OpenAPI 3.1 document for every `/api/v1/*` route |
| `/api/docs` | A Scalar reference rendered from that document |

Every `/api/v1/*` route accepts an API key (`Authorization: Bearer wf_...`) or a browser
session cookie (`wf_session`); without either it answers `401 authentication_required`. The demo
UI has no API-key screen, so create a key with `POST /api/app/api-keys` (body
`{ "name": "..." }`, session-authenticated), which returns the key once, and revoke it with
`DELETE /api/app/api-keys/:id`.

These two calls work against `npm run dev` as-is: the first logs in as the seeded demo user and
keeps the session cookie, the second reads the factories that user can see.

```bash
curl -s -c /tmp/wf-cookies -X POST http://localhost:3001/api/app/login \
  -H 'content-type: application/json' \
  -d '{"email":"lin@acme.dev","password":"factory"}'

curl -s -b /tmp/wf-cookies http://localhost:3001/api/v1/factory
```

Swap `-b /tmp/wf-cookies` for `-H "Authorization: Bearer wf_..."` to call the API with a key.

Lists answer `{ "data": [...], "next_cursor": "..." | null }`; pass `next_cursor` back as
`?cursor=` with `?limit=` (1 to 100, default 50). Errors use one envelope:
`{ "error": { "code", "message", "details" } }`.

### TypeScript SDK

`src/sdk/client.ts` is a dependency-free client for the same v1 surface, with no imports from
`src/core` or `src/db`. It returns each route body unchanged, except that list envelopes become
`{ data, nextCursor }` (`factories.list` and `scorers.list` return the array directly). Three
lines against `npm run dev`, using a key from `POST /api/app/api-keys` above and
`import { createFactoryClient } from './src/sdk/client';`:

```ts
const client = createFactoryClient({ baseUrl: 'http://localhost:3001', apiKey: process.env.WF_API_KEY });
const { data, nextCursor } = await client.tasks.list('demo-payments', { limit: 5 });
console.log(data.map((task) => task.uid), nextCursor);
```

Run that with `WF_API_KEY=wf_... npx tsx example.ts`. Failures are always `FactoryApiError`,
which carries `code` and `status`: a missing resource is `code: 'resource_not_found'` with
`status: 404`, a body that is not JSON is `code: 'internal_error'`, and a request that never
reached the server is `code: 'network_error'` with `status: 0`. Pass `fetchImpl` to replace
`fetch` and test without a server.

| Method | Route |
|---|---|
| `factories.list()` / `factories.get(uid)` | `GET /api/v1/factory`, `GET /api/v1/factory/{uid}` |
| `tasks.list(factoryUid, query?)` | `GET /api/v1/factory/{uid}/tasks` |
| `tasks.create(factoryUid, input)` | `POST /api/v1/factory/{uid}/tasks` |
| `tasks.get(factoryUid, taskUid)` | `GET /api/v1/factory/{uid}/tasks/{taskUid}` |
| `runs.list(query?)` | `GET /api/v1/agent/runs` (`state`, `source`, `harness`, `from`, `to`) |
| `runs.create(input)` | `POST /api/v1/agent/runs` |
| `runs.get(runId)` | `GET /api/v1/agent/runs/{runId}` (the full run, including `prompt`) |
| `runs.followUp(runId, message)` | `POST /api/v1/agent/runs/{runId}/followups` |
| `scorers.list(factoryUid)` | `GET /api/v1/factory/{uid}/scorers` |
| `schemas.catalog()` | `GET /api/v1/factory-files/schemas` |
| `metrics.get(factoryUid, range?)` | `GET /api/v1/factory/{uid}/metrics` |

### Python SDK

`sdk/python` is the same surface for synchronous Python (`pip install -e 'sdk/python'`). It
returns every response body unchanged, so lists keep the `{ "data", "next_cursor" }` envelope.

| Method | Route |
|---|---|
| `factories.list()` / `factories.get(uid)` | `GET /api/v1/factory`, `GET /api/v1/factory/{uid}` |
| `tasks.list(factory_uid, limit=None, cursor=None)` / `tasks.get(factory_uid, task_uid)` | `GET /api/v1/factory/{uid}/tasks`, `…/tasks/{taskUid}` |
| `tasks.create(factory_uid, prompt, title=None)` | `POST /api/v1/factory/{uid}/tasks` |
| `runs.list(state=None)` | `GET /api/v1/agent/runs` |
| `runs.get(run_id)` | `GET /api/v1/agent/runs/{runId}` (the full run, including `prompt`) |
| `scorers.list(factory_uid)` | `GET /api/v1/factory/{uid}/scorers` |
| `metrics.get(factory_uid, from_=None, to=None)` | `GET /api/v1/factory/{uid}/metrics` |
| `schemas.catalog()` | `GET /api/v1/factory-files/schemas` |

The Factory MCP server (HTTP and stdio) and the `factory` CLI round out the v1 surface, which
these two SDKs mirror. The acceptance record and its commands are in `docs/PHASE_6_ACCEPTANCE.md`.

## Data

SQLite lives at `data/factory.db` and is gitignored. Reset the local demo with:

```bash
rm -rf data
npm run dev
```

Demo secret files under `data/` are regenerated on first start and are never committed.

Run workspaces and artifacts are disposable. Reset them without touching the database:

```bash
rm -rf data/workspaces data/artifacts
```

The next run recreates its worktree. Seeded repositories under `data/repos` are real Git
repositories and are recreated from `fixtures/repos` when missing.

## Phase 4: Intake

Phase 4 lets work arrive on its own. An automation declares a provider event and a filter tree;
a matching event becomes a work item without a person typing anything.

### Automations and the matcher

An automation is a provider, an event, a filter tree, a prompt, and an agent. The matcher is a
pure function — no database, clock, network, or randomness — so a filter tree can be evaluated
against a captured payload and reasoned about in isolation.

Four operators — `in`, `not_in`, `exists`, and `contains` — combine with AND, and a plain array is
shorthand for `in`. Nested objects and arrays of objects are supported, with arrays matching if
any element matches. The operator set is defined by
`schemas/warp/v1alpha1/automation.schema.json`, which is generated from the Factory file parser
and is authoritative; the design spec's §11.3 prose omits `contains`. Three behaviours surprise
people:

- A missing key **fails** `in` but **passes** `not_in`.
- A value listed in both `in` and `not_in` is rejected at validation time, as is `exists: false`
  combined with a non-empty `in`.
- Patterns are capped at 10 levels, 64 leaf fields, and 32 values per set.

### Schedules

A `schedule` automation carries a cron expression parsed by `cron-parser`, with `@daily`,
`@weekly`, and `@every`-style aliases accepted. A 15-second ticker claims due schedules
atomically: two ticks at the same instant produce one work item, not two. The UI previews the
next run before you save.

### Webhooks

An endpoint is reachable at `POST /webhooks/w/:uid`, and at `/webhooks/w/:uid/:token` when the
credential travels in the path. It authenticates by bearer token, URL token, or a provider
signature (GitHub, Slack, Stripe, Vercel, Sentry, PagerDuty, standard-webhooks). Credentials are
verified over the **raw bytes before the body is parsed**, so a bad signature returns `401` and is
logged as a delivery outcome instead of surfacing a parser error to an unauthenticated caller.

Deliveries are rate-limited by an in-memory token bucket that refills continuously, deduplicated
on `(endpoint, delivery)`, and retained to the most recent 100 per endpoint. An accepted delivery
keeps its payload; a rejected one keeps metadata only. The delivery log links each accepted
delivery to the work item it started.

### Follow-ups and the outbox

A comment on an item that already came from the same provider event attaches to the existing work
item instead of opening a second one. Replies go through an outbox row that records the attempt,
so a provider failure is visible rather than swallowed.

### Definitions

In WARP mode the definition tree owns automations and webhooks. A `DEFINITION`-sourced automation
or webhook is read-only through the API — update, delete, and any schedule mutation return `409`
— because a UI edit would be silently reverted by the next apply.

Live harnesses still report unavailable, so intake starts runs that only the demo harness can
execute. Live harnesses, live judges, and real outbound provider calls are live mode, which is
post-spec.

## Phase 7: Proof

Phase 7 adds no features. It makes the earlier phases checkable.

- **[Feature matrix](docs/FEATURE_MATRIX.md)** — every feature group of the design's §25 mapped to a
  real path in this repository, with a status and a stated limitation. 13 groups, 76 rows:
  48 Implemented, 13 Partial, 7 Simulated, 8 Out of scope.
- **[Screenshots](docs/evidence/screenshots/)** — eight full-page captures at a 1440×900 viewport
  (login, home, dashboard, agents, work item, runs, automations, benchmarks), regenerated with
  `npm run screenshots`.
- **[Accessibility audit](docs/ACCESSIBILITY_AUDIT.md)** — an axe gate over five core pages
  (`npm run test:a11y`) plus a 33-URL route audit that lists the remaining gaps.
- **[Responsive audit](docs/RESPONSIVE_AUDIT.md)** — measurements at 390, 834 and 1440 px taken
  before the fix, and the overflow they identified.
- **[REA analysis](docs/REA_ANALYSIS.md)** — a bounded re-capture of public documentation, with its
  evidence under `docs/evidence/rea/`.
- **[Phase 7 acceptance](docs/PHASE_7_ACCEPTANCE.md)** — every line of the master checklist answered
  with the command that proves it.

CI runs typecheck, lint, unit/API tests, build, end-to-end, the Python SDK, and the accessibility
and responsive suites, so a regression in any of them turns the pull request red.

## Phase Status

Phase 1 provides the foundation: auth, RBAC, persistence, demo data, health, app shell, and
factory list. Phase 2 adds the domain, definition pipeline, internal app API, and UI. Phase 3
adds the orchestrator: runs, the run queue, the demo harness, local Git worktrees, human gates,
and the run and attention surface. Phase 4 adds intake: automations and the matcher, the cron
scheduler, webhook ingress with a delivery log, follow-up continuation, the outbox, and the
automation and webhook admin UI. Phase 5 adds measurement: headline metrics and cost attribution,
scorers, benchmarks, self-improvement proposals, and the measurement dashboard. Phase 6 adds the
developer surface: the documented v1 API, OpenAPI and Scalar docs, the MCP server, the `factory`
CLI, and the TypeScript and Python SDKs. Phase 7 adds proof: the feature matrix, committed screenshots, the
accessibility and responsive audits, the REA analysis, and the acceptance records for every phase.

## License

MIT — see `LICENSE`. This project is not affiliated with Warp; "Warp" is referenced only to
describe the concept this project reconstructs, and the vendored `schemas/warp/` directory is
included to document the compatible definition format.
