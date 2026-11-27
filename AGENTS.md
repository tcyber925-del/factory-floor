# Warp Software Factory

Local-first reconstruction of Warp Factories (not affiliated with Warp; no copied assets, fonts, icons, or copy). Fastify 5 + SQLite + React 19/Vite SPA. Node.js ≥ 24.

## Commands

- `npm run dev` — Vite (5173) + API (3001) with reload
- `npm run dev:api` / `npm run dev:web` — run one side
- `npm test` — Vitest unit + API tests
- `npm run test:watch` — watch mode
- `npx vitest run <file> --reporter=dot` — single test file, quiet output
- `npm run test:e2e` — Playwright E2E (needs Chromium)
- `npm run setup:browsers` — install Chromium for Playwright
- `npm run typecheck` — `tsc --noEmit`
- `npm run lint` — ESLint
- `npm run build` — `vite build && tsc --noEmit`
- `npm start` — production server (serves `dist/web`); needs `PORT` + `APP_URL`
- `npm run db:migrate` — apply SQL migrations

## Setup

- `cp .env.example .env` (demo mode needs no credentials)
- `npm install` (requires Node ≥ 24 and a native build toolchain for `better-sqlite3`)
- API binds to loopback by default (`HOST=127.0.0.1`); set `HOST=0.0.0.0` to expose
- Non-demo mode requires `SESSION_SECRET` and `FACTORY_SECRET_KEY`; demo mode generates `data/demo-*-secret`
- SQLite lives at `data/factory.db` (gitignored); reset demo with `rm -rf data && npm run dev`

## Gotchas

- `better-sqlite3` is native: cloud/CI hosts need Python + make + g++; prebuilds cover common platforms but not all
- Demo secret files under `data/` are mode 0600 and auto-generated — never commit them; let them regenerate
- `npm start` serves the built SPA from `dist/web`; run `npm run build` first or it 404s
- Ports: web 5173 (dev) / 3000 (prod), API 3001 (dev) / 3000 (prod) — `PORT` and `APP_URL` must agree in prod
- TS is strict with `noUncheckedIndexedAccess` and `noImplicitOverride`; indexing returns `T | undefined`
- Tests use `:memory:` or temp dirs; do not point them at the real `data/factory.db`
- Playwright needs `npm run setup:browsers` before `test:e2e`

## Conventions

- ESM (`"type": "module"`), one `tsconfig.json`, TypeScript strict
- IDs are prefixed ULIDs; Warp-compatible `uid` values are UUID v4 (factories, work items, webhooks, pull requests)
- Timestamps are ISO 8601 UTC strings; money is integer cents
- All API failures use `{ "error": { "code", "message", "details" } }` via `AppError`
- Every mutation writes an `audit_log` row in the same transaction
- RBAC enforced server-side on every route; factory role beats team role; no role means no access
- No Warp assets, fonts, icons, prompts, or copy; Lucide icons + original labels; fonts fall back to system fonts
- Definitions are the source of truth in WARP mode; secrets encrypted AES-256-GCM; import is all-or-nothing
- `transitionWorkItem` is the only writer of `work_items.stage`/`status`/`checkpoint` — no route, harness, or seed path updates those columns directly
- Agents can never merge or approve a spec: `assertCanMerge` / `assertCanApproveSpec` reject agent actors server-side
- Automations, schedules, and webhooks with `source = DEFINITION` are read-only through the API; only the definition apply path writes them
- Webhook credentials are verified over the raw bytes before the body is parsed; a rejected body is recorded as a delivery outcome, never as a 400 first

## Status

Phases 1–4 are merged to `main` and CI-green. Phase 4 (intake) landed via PR #10
(`feat/phase-4-intake-core`, squash `7881ae6`) and PR #13 (surface landing, merge `ea40f67`),
and is recorded in `docs/PHASE_4_ACCEPTANCE.md`.

**Branch all new work from `main`.** The remote still carries `feat/phase-4-intake`,
`feat/phase-4-intake-core`, and `feat/phase-4-intake-surface`. They are historical only: `main`
already contains all of Phase 4. `feat/phase-4-intake` and `feat/phase-4-intake-surface` are
**not** ancestors of `main` (their commits were squash- and merge-committed), so branching from
either gives you a tree that diverges from `main` for no benefit.

Phase 5 (measurement) is **planned, not implemented**. The plan is
`docs/superpowers/plans/2026-11-14-measurement.md`; no Phase 5 code, migration, or table exists
yet, and `metrics_daily` / `scorers` / `benchmarks` are still absent from the schema.

## References

- Full setup and commands: `README.md`
- Phase 1 acceptance: `docs/PHASE_1_ACCEPTANCE.md`
- Phase 2 acceptance: `docs/PHASE_2_ACCEPTANCE.md`
- Phase 3 acceptance: `docs/PHASE_3_ACCEPTANCE.md`
- Phase 4 acceptance: `docs/PHASE_4_ACCEPTANCE.md`
- Phase 1 plan: `docs/superpowers/plans/2026-11-11-foundation.md`
- Phase 2 plan: `docs/superpowers/plans/2026-11-14-domain-ui.md`
- Phase 3 plan: `docs/superpowers/plans/2026-11-15-orchestrator.md`
- Phase 4 plan: `docs/superpowers/plans/2026-11-24-intake.md`
- Phase 5 plan (not yet implemented): `docs/superpowers/plans/2026-11-14-measurement.md`
- Design spec: `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md`
- Cloud handoff: `HANDOFF.md`

## Do not commit

`node_modules/`, `dist/`, `data/`, `.env`, `.DS_Store`, `playwright-report/`, `test-results/`, `*.log`