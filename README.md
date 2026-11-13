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

## Data

SQLite lives at `data/factory.db` and is gitignored. Reset the local demo with:

```bash
rm -rf data
npm run dev
```

## Phase Status

Phase 1 provides the foundation: auth, RBAC, persistence, demo data, health, app shell, and
factory list. Later phases add the domain, orchestrator, intake, measurement, developer surface,
and proof artifacts.
```