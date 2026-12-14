# Factory Floor

A local-first software factory: a Fastify 5 + SQLite + React 19 application that turns tracked
work into runs, reviews, and pull requests, with an audited trail for every mutation. This is a
reconstruction of the Warp Factories concept. It is **not affiliated with Warp** and does not copy
Warp assets, fonts, icons, or copy.

## Quickstart

Demo mode needs no external credentials:

```bash
cp .env.example .env
npm install
npm run dev
```

Open http://localhost:5173/login and choose a demo user. The password is `factory`.

| User | Email | Role |
|---|---|---|
| Ada Lovelace | ada@acme.dev | Admin |
| Lin Chen | lin@acme.dev | Editor |
| Sam Rivera | sam@acme.dev | Factory user |
| Vic Owen | vic@acme.dev | Viewer |

The API runs on http://localhost:3001. Health: `curl http://localhost:3001/api/health`. It binds
to loopback by default; set `HOST=0.0.0.0` to expose it beyond this machine.

Demo mode generates `data/demo-session-secret` and `data/demo-factory-secret` on first start. Set
`SESSION_SECRET` and `FACTORY_SECRET_KEY` to use explicit values; non-demo mode requires both.

### Live mode needs a real operator

`LIVE_MODE=true` rejects seeded demo users at every human gate, even when `DEMO_MODE=true`. Create
a real (`is_synthetic=0`) human before a live run:

```bash
npm run operator:create -- --email operator@example.com --name "Live Operator" --role ADMIN
```

The password comes from `OPERATOR_PASSWORD` or piped stdin; there is no interactive prompt, so it
is never echoed. `--team <slug>` selects a team and creates it when missing. When omitted, the
command joins `acme` if it exists, otherwise the only existing team, otherwise it creates
`default`. It adds one team membership; adding an existing operator to a second team is not
supported by this command. See
[`docs/agents/commands.md`](docs/agents/commands.md#provision-a-real-operator).

### Build and run

```bash
npm run build
PORT=3000 APP_URL=http://localhost:3000 npm start
```

Then open http://localhost:3000. `npm start` serves the built SPA from `dist/web`, so the build
must run first. For a production start, stop, restart, upgrade, or rollback, follow the
[operator runbook](docs/OPERATOR_RUNBOOK.md).

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Vite (5173) + API (3001) with reload |
| `npm run build` | Build the SPA and typecheck |
| `npm start` | Production server (serves `dist/web`) |
| `npm test` | Unit and API tests |
| `npm run test:e2e` | Playwright end-to-end tests |
| `npm run test:a11y` | Accessibility gate for five core pages |
| `npm run test:responsive` | Responsive gate at 390, 834, and 1440 px |
| `npm run screenshots` | Capture the committed delivery screenshots |
| `npm run setup:browsers` | Install Chromium for Playwright |
| `npm run typecheck` | TypeScript check |
| `npm run lint` | ESLint |
| `npm run db:migrate` | Apply SQL migrations |
| `npm run schemas:fetch` | Refresh vendored JSON Schemas |
| `npm run cli -- <verb>` | Run the Factory CLI from source |

`docs/agents/commands.md` has the full script list, CLI verbs, environment variables, ports, and
Playwright setup for browserless hosts.

## Architecture at a glance

| Area | Where | What it does |
|---|---|---|
| Server | `src/server` | Fastify 5 app, app and v1 routes, auth, OpenAPI document |
| Domain | `src/core` | Work items, orchestrator, harnesses, intake, definitions, measurement, live mode |
| Database | `src/db` | SQLite with Drizzle ORM and SQL migrations |
| Web | `src/web` | React 19 + Vite SPA |
| Developer surface | `src/cli`, `src/mcp`, `src/sdk`, `sdk/python` | CLI, MCP server, TypeScript and Python SDKs |
| Schemas | `schemas/warp`, `fixtures` | Vendored v1alpha1 JSON Schemas and definition fixtures |

A work item moves through one stage chain:

```
TRIAGE → SPEC → [spec approval] → IMPLEMENT → REVIEW → [PR review] → [merge] → COMPLETE
```

`TRIAGE` and `SPEC` run unattended. `SPEC_APPROVAL`, `PR_REVIEW`, and `MERGE` are human gates:
the item waits at `WAITING_ON_HUMAN` until a person acts. Every stage transition goes through one
writer, and every mutation writes an audit row in the same transaction, except for the narrow
derived-projection carve-out documented in
[`docs/agents/domain-invariants.md`](docs/agents/domain-invariants.md#derived-projections-are-exempt-decided-eng-135):
only the `metrics_daily` cache rebuild and automatic `scorer_results` sampling skip their per-write
rows, and every user-initiated write is still audited. The queue runs at most three runs globally
and two per factory, with at most one stage-advancing run per work item. Stale
`INPROGRESS` runs are recovered on startup with a run event and an attention item.

`demo` is the default harness. It is deterministic, needs no credentials, and produces a real
commit, a real diff, and real test output in the run's worktree. Every event it emits is labelled
`harness: "demo"` so simulated work is never presented as a live model. `verify` drives a real
browser or reports `BLOCKED`; it never reports a pass it did not observe. Live harnesses (`openai`,
`anthropic`, `openhands`, `claude-code`, `codex`), the model-backed judge, forge pull requests, and outbound
sends are gated by `LIVE_MODE`, which is off by default; see
[`docs/agents/status.md`](docs/agents/status.md) and the
[live-mode design](docs/superpowers/specs/2026-12-05-live-mode-design.md).

Runs execute in worktrees under `data/workspaces/<run-id>` checked out from repositories under
`data/repos`. Branches are named `factory/<8-char-work-item-id>-<slug>`. Git operations never touch
the application repository, never force-push, and never resolve a merge conflict automatically: a
conflict aborts the merge, keeps the pull request open, and surfaces it to a human. Merging is
always a human action. Only Linux executes locally; macOS and Windows runners are visible but not
executable on this machine.

Intake lets work arrive on its own; measurement adds headline metrics, scorers, benchmarks, and
self-improvement proposals. Definition trees own automations and webhooks; a `DEFINITION`-sourced
automation or webhook is read-only through the API.

### Intake

An automation is a provider, an event, a filter tree, a prompt, and an agent. The matcher is pure:
no database, clock, network, or randomness.

Four operators — `in`, `not_in`, `exists`, and `contains` — combine with AND, and a plain array is
shorthand for `in`. Nested objects and arrays of objects are supported, with arrays matching if any
element matches. A missing key fails `in` but passes `not_in`; a value listed in both `in` and
`not_in` is rejected at validation time, as is `exists: false` with a non-empty `in`. Patterns are
capped at 10 levels, 64 leaf fields, and 32 values per set. The operator set is defined by
[`schemas/warp/v1alpha1/automation.schema.json`](schemas/warp/v1alpha1/automation.schema.json),
generated from the parser and authoritative; the design spec's §11.3 prose omits `contains`.

A `schedule` automation carries a cron expression parsed by `cron-parser`, with `@daily`,
`@weekly`, and `@every`-style aliases accepted. A 15-second ticker claims due schedules atomically.
The UI previews the next run before you save.

A webhook endpoint is reachable at `POST /webhooks/w/:uid`, and at `/webhooks/w/:uid/:token` when
the credential travels in the path. It authenticates by bearer token, URL token, or a provider
signature (GitHub, Slack, Stripe, Vercel, Sentry, PagerDuty, standard-webhooks), verified over the
raw bytes before the body is parsed. Deliveries are rate-limited by an in-memory token bucket,
deduplicated on `(endpoint, delivery)`, and retained to the most recent 100 per endpoint. An
accepted delivery keeps its payload; a rejected one keeps metadata only. The delivery log links
each accepted delivery to the work item it started.

A comment on an item that already came from the same provider event attaches to the existing work
item instead of opening a second one. Replies go through an outbox row that records the attempt, so
a provider failure is visible rather than swallowed.

### UI routes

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

The demo seeds three factories (Payments, Docs, Web) deterministically; no external credentials
are needed.

## Developer surface

The v1 API describes itself. The app serves the OpenAPI document and a Scalar reference built from
it, both without network access:

| URL | What it is |
|---|---|
| `/api/openapi.json` | The OpenAPI 3.1 document for every `/api/v1/*` route |
| `/api/docs` | A Scalar reference rendered from that document |

Every `/api/v1/*` route accepts an API key (`Authorization: Bearer wf_...`) or a browser session
cookie (`wf_session`); without either it answers `401 authentication_required`. The demo UI has no
API-key screen, so create a key with `POST /api/app/api-keys` (body `{ "name": "..." }`,
authenticated by session or API key), which returns the key once, and revoke it with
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

### App API

The internal `/api/app` routes drive the UI. They accept the same API key or session cookie as
`/api/v1` and are not part of the OpenAPI document. The table lists the main work-item, run, and
attention routes.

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

A blocking review sends the item back to `IMPLEMENT` and increments its revision count, up to
three revisions. Cancelling a work item cancels its queued runs immediately and asks the worker to
stop any run that is already executing. Cancelling a run sets a flag the worker checks, so a run
that is already executing stops at the next check rather than instantly. Cancelling a *run* does
not cancel the *work item*: the item is handed back as `WAITING_ON_HUMAN` with a `QUESTION`
attention so a human can steer or retry it, and only `POST /api/app/work-items/:uid/cancel` moves
an item to `CANCELLED`. Interrupting a run does the same and finishes the run `INTERRUPTED`.

An agent identity gets `403` from approving a spec, requesting spec changes, merging, answering a
question, and cancelling a work item.

The Factory MCP server (HTTP and stdio) and the `factory` CLI round out the v1 surface, which
these two SDKs mirror.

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

## Docs map

| Document | Role |
|---|---|
| [`docs/agents/status.md`](docs/agents/status.md) | Current status: what is built, phase history, live mode, known limits |
| [`docs/FEATURE_MATRIX.md`](docs/FEATURE_MATRIX.md) | Feature-by-feature status and limitations, mapped to real paths |
| [`docs/LIVE_MODE_ACCEPTANCE.md`](docs/LIVE_MODE_ACCEPTANCE.md) | Live mode acceptance: recorded outbound rows, not-exercised harness and judge claims, measured gates |
| [`docs/INDEPENDENT_VERIFICATION.md`](docs/INDEPENDENT_VERIFICATION.md) | Separate-conversation PR-03 verification record: target diff re-run, negative cases, gate results, and the successful retained external-verification run 49259428085 |
| [`docs/agents/commands.md`](docs/agents/commands.md) | Setup, scripts, ports, env vars, SQLite reset, production smoke |
| [`docs/OPERATOR_RUNBOOK.md`](docs/OPERATOR_RUNBOOK.md) | Operator runbook: start, stop, restart, upgrade, rollback, health, backup and restore |
| [`docs/agents/typescript-and-conventions.md`](docs/agents/typescript-and-conventions.md) | Strict-mode flags, `uid` rules, timestamps, money, error shape, test DB |
| [`docs/agents/domain-invariants.md`](docs/agents/domain-invariants.md) | Stage writer, RBAC precedence, audit rule, definition read-only, webhook auth |
| [`docs/agents/git-and-ci.md`](docs/agents/git-and-ci.md) | Branch policy, CI jobs, reading a red check, merge rules |
| [`HANDOFF.md`](HANDOFF.md) | Historical cloud handoff and per-phase verification record; not maintained |
| [`docs/PHASE_7_ACCEPTANCE.md`](docs/PHASE_7_ACCEPTANCE.md) and the other `docs/PHASE_*_ACCEPTANCE.md` records | Per-phase acceptance records; historical |
| [`docs/ACCESSIBILITY_AUDIT.md`](docs/ACCESSIBILITY_AUDIT.md) | Axe gate and route-wide audit |
| [`docs/RESPONSIVE_AUDIT.md`](docs/RESPONSIVE_AUDIT.md) | Responsive measurements and fixes |
| [`docs/REA_ANALYSIS.md`](docs/REA_ANALYSIS.md) | Bounded re-capture of public documentation |
| [`docs/evidence/screenshots/`](docs/evidence/screenshots/) | Committed delivery screenshots |
| [`docs/superpowers/specs/`](docs/superpowers/specs/) | Design specs, including the live-mode design |

## Testing and CI

```bash
npm run typecheck && npm run lint && npm test && npm run build
```

Run the browser suites after `npm run setup:browsers` once: `npm run test:e2e`,
`npm run test:a11y`, `npm run test:responsive`.

CI runs typecheck, lint, unit/API tests, and build, plus end-to-end, accessibility, and responsive
jobs and the Python SDK and fleet-skill suites. A regression in any of them turns the pull request
red. `.github/workflows/opencode-review.yaml` posts advisory AI findings on pull requests; CI is
the gate. `.github/workflows/external-verification.yml` is manual-only and re-runs a pinned external
commit, retaining its log as an artifact; see `docs/INDEPENDENT_VERIFICATION.md`.

## License

MIT — see `LICENSE`. This project is not affiliated with Warp; "Warp" is referenced only to
describe the concept this project reconstructs, and the vendored `schemas/warp/` directory is
included to document the compatible definition format.
