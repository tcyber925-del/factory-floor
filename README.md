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

## Data

SQLite lives at `data/factory.db` and is gitignored. Reset the local demo with:

```bash
rm -rf data
npm run dev
```

Demo secret files under `data/` are regenerated on first start and are never committed.

## Phase Status

Phase 1 provides the foundation: auth, RBAC, persistence, demo data, health, app shell, and
factory list. Phase 2 adds the domain, definition pipeline, internal app API, and UI. Later
phases add the orchestrator, intake, measurement, developer surface, and proof artifacts.
```