# Warp Software Factory

A local-first reconstruction of Warp Factories. This project is not affiliated with Warp and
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

Live harnesses (`openai`, `anthropic`, `claude-code`, `codex`) report unavailable until Phase 6.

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

## Phase Status

Phase 1 provides the foundation: auth, RBAC, persistence, demo data, health, app shell, and
factory list. Phase 2 adds the domain, definition pipeline, internal app API, and UI. Phase 3
adds the orchestrator: runs, the run queue, the demo harness, local Git worktrees, human gates,
and the run and attention surface. Later phases add intake, measurement, the developer surface,
and proof artifacts.
