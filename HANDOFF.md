# Cloud Development Handoff — Warp Software Factory

> Auto-generated handoff for cloud agents continuing work on this repository.
> Repository: https://github.com/tcyber925-del/warp-software-factory (private)
> Default branch: `main` · HEAD: `9b26d62` (after adding this handoff)

## 1. Project summary
- **Name:** `warp-software-factory` v0.1.0 (private, `private: true`).
- **Purpose:** Local-first reconstruction of "Warp Factories" (not affiliated with Warp; no copied assets). Fastify 5 + SQLite + React 19/Vite SPA.
- **Runtime:** Node.js ≥ 24 (declared in `package.json` `engines`).
- **Status:** Phase 1 foundation complete and accepted. Phase 2 (Domain + UI) planned but not yet implemented.

## 2. Repository layout
```
.
├── src/                 # server, core, shared, web
├── tests/               # unit, api, e2e
├── docs/                # acceptance, specs, plans
├── schemas/             # (Phase 2) v1alpha1 schemas (not yet present)
├── .env.example         # placeholder env template
├── package.json / package-lock.json
├── README.md
└── HANDOFF.md           # this file
```

## 3. Branches
- `main` — current default; contains Phase 1 + Phase 2 plan doc + lockfile correction + cloud handoff. HEAD `9b26d62`.
- `feat/phase-1-foundation` — Phase 1 baseline at `4afa2a9` (one commit behind `main`). Use as a clean reproducible Phase 1 reference; prefer branching new work from `main`.

## 4. Migration status (GitHub)
- Remote `origin` → `https://github.com/tcyber925-del/warp-software-factory.git` (HTTPS, auth via `gh`).
- Both `main` and `feat/phase-1-foundation` pushed with upstream tracking.
- Visibility: private. No CI, devcontainer, or Docker configured.
- No secrets, `.env`, `data/`, `node_modules/`, or `dist/` were published (all gitignored).

## 5. Setup in a cloud workspace
```bash
git clone https://github.com/tcyber925-del/warp-software-factory.git
cd warp-software-factory
cp .env.example .env          # demo mode needs no credentials
npm install                   # requires Node >= 24 + native build toolchain
npm run dev                   # Vite (5173) + API (3001)
```
- Open http://localhost:5173/login — demo password `factory`.
- Production: `npm run build && PORT=3000 APP_URL=http://localhost:3000 npm start`.
- E2E: `npm run setup:browsers && npm run test:e2e`.

## 6. Validation commands
| Command | Purpose |
|---|---|
| `npm run typecheck` | TypeScript (`tsc --noEmit`) |
| `npm run lint` | ESLint |
| `npm test` | Unit + API tests (Vitest) |
| `npm run build` | Build SPA + typecheck |
| `npm run test:e2e` | Playwright E2E |

Last verified locally (2026-11-14): typecheck ✅, lint ✅, tests 53/53 ✅, build ✅.

## 7. Environment & secrets
- `.env.example` lists all variables (APP_URL, PORT, HOST, DATABASE_URL, SESSION_SECRET, FACTORY_SECRET_KEY, DEMO_MODE, TRUST_PROXY, ALLOW_AGENT_COMMANDS, HARNESS_DEMO_SPEED, KEEP_WORKSPACES, OPENAI_*, ANTHROPIC_*, GITHUB_*, SLACK_*, LINEAR_*, JIRA_*, GITLAB_*, AZURE_DEVOPS_*, TEAMS_*).
- Demo mode generates `data/demo-session-secret` and `data/demo-factory-secret` on first start; no external credentials required.
- Non-demo mode requires `SESSION_SECRET` and `FACTORY_SECRET_KEY`.
- **Never commit real secrets.** Configure them in the cloud secret manager / local `.env` only.

## 8. Data & persistence
- SQLite at `data/factory.db` (gitignored). Reset demo: `rm -rf data && npm run dev`.
- `data/` and generated secrets must not be copied between machines; they regenerate.

## 9. Known cloud constraints
- `better-sqlite3` needs a native build toolchain (Python, make, g++) on the host; prebuilds cover common platforms.
- Playwright needs `npm run setup:browsers` (Chromium download).
- SQLite is file-based; production/cloud needs a persistent volume or a managed DB migration.
- No GPU/model-weight requirements for Phase 1; Phase 2+ may add external services.
- Node 24 required; older Node versions will fail.

## 10. Phase 1 acceptance
- Recorded in `docs/PHASE_1_ACCEPTANCE.md` (verified commit `5e782d2`).
- Automated checks all PASS. Manual checklist items (role views, logout, API key revocation, 429 retry-after, CSRF origin, `npm start`) remain to be confirmed by a human.

## 11. Next work — Phase 2 (Domain + UI)
- Plan: `docs/superpowers/plans/2026-11-14-domain-ui.md` (6552 lines).
- Scope: migration `0002`, domain tables (repositories, runners, environments, secrets, agents, mcp_servers, routers, skills, integrations, work_items, conversations, factory_files, config_checks), v1alpha1 schemas, internal app APIs, extended demo seed, full UI shell.
- Recommended: `git checkout -b feat/phase-2-domain-ui origin/main`, then follow the plan.
- Constraints: do not break Phase 1 tests; definitions are source of truth in WARP mode; secrets encrypted AES-256-GCM; RBAC enforced server-side.

## 12. Recovery
- Remove remote: `git remote remove origin` (local only).
- Revert a bad published commit: `git revert <sha> && git push` (no force-push).
- Recover local work: `git reflog` / `git fsck --unreachable`.
- Dependency failure: ensure Node 24 + build toolchain, `rm -rf node_modules && npm install` (or `npm ci`).
- Branch divergence: `git fetch origin`, inspect `git log --graph --all`, resolve locally. Never `git push --force`.