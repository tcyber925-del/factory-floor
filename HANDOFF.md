# Cloud Development Handoff — Warp Software Factory

> Auto-generated handoff for cloud agents continuing work on this repository.
> Repository: https://github.com/tcyber925-del/warp-software-factory (private)
> Default branch: `main` · HEAD: `052f2f4` (handoff HEAD reference)

## 1. Project summary
- **Name:** `warp-software-factory` v0.1.0 (private, `private: true`).
- **Purpose:** Local-first reconstruction of "Warp Factories" (not affiliated with Warp; no copied assets). Fastify 5 + SQLite + React 19/Vite SPA.
- **Runtime:** Node.js ≥ 24 (declared in `package.json` `engines`).
- **Status:** Phases 1, 2, and 3 complete. Phase 3 (Orchestrator) is on branch
  `feat/phase-3-orchestrator` from `main` @ `58fc7fc`; no pull request yet.

## 2. Repository layout
```
.
├── src/                 # server, core, shared, web
│   ├── db/migrations/    # 0001_foundation.sql, 0002_domain.sql
│   └── web/             # React SPA (routes, components, lib)
├── tests/               # unit, api, e2e
├── docs/                # acceptance, specs, plans
├── schemas/             # vendored v1alpha1 factory-file JSON Schemas
├── fixtures/            # definition fixtures (payments, docs, web)
├── .env.example         # placeholder env template
├── package.json / package-lock.json
├── README.md
└── HANDOFF.md           # this file
```

## 3. Branches
- `main` — default; contains Phase 1 + Phase 2 plan doc + lockfile correction + cloud handoff. HEAD `052f2f4`.
- `feat/phase-2-domain` — Phase 2 (Domain + UI), 19 commits from `1bea17e` to `74b9a4b`. Pushed to
  origin; **open as PR #1** against `main`. Phase 3 work should branch from `main` after the PR merges.
- `feat/phase-1-foundation` — Phase 1 baseline at `4afa2a9`. Clean reproducible Phase 1 reference.

## 4. Migration status (GitHub)
- Remote `origin` → `https://github.com/tcyber925-del/warp-software-factory.git` (HTTPS, auth via `gh`).
- Pushed: `main`, `feat/phase-1-foundation`, `feat/phase-2-domain`.
- Visibility: private. No CI, devcontainer, or Docker configured.
- No secrets, `.env`, `data/`, `node_modules/`, or `dist/` are tracked (all gitignored).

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

Last verified locally (2026-11-14, branch `feat/phase-2-domain` @ `74b9a4b`): typecheck ✅, lint ✅,
tests 117/117 ✅, build ✅, E2E 22/22 ✅, production smoke ✅.

Last verified for Phase 3 (branch `feat/phase-3-orchestrator` @ `5d9ed5f` plus the Task 11 doc
commit): typecheck ✅, lint ✅, tests 223/223 across 33 files ✅, build ✅, E2E 27/27 ✅,
production smoke ✅ (`/api/health` returns `worker: idle`, demo harness available, live
harnesses unavailable), and a manual end-to-end run reached `COMPLETE` with a merged PR.

E2E on a host without Playwright's bundled Chromium but with a system Chromium: pass
`launchOptions.executablePath` (`/usr/bin/chromium`) rather than skipping the suite.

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

## 11. Phase 2 acceptance (complete, pending merge)
- Recorded in `docs/PHASE_2_ACCEPTANCE.md`.
- Automated checks all PASS (typecheck, lint, 117 unit/API, build, 22 E2E, production smoke).
- Manual checklist items (9, listed in the acceptance doc) remain to be confirmed by a human.
- Open as **PR #1**. Tasks 1–10 had independent reviewer subagents; Tasks 11–12 were reviewed
  inline by the controller (subagent dispatches were killed by session restarts). A fresh
  reviewer pass over `c3fb8c6..d66ddbb` is advised before merge.

## 11a. Phase 3 acceptance (complete, no PR yet)
- Recorded in `docs/PHASE_3_ACCEPTANCE.md`.
- Automated checks all PASS (typecheck, lint, 223 unit/API, build, 27 E2E, production smoke).
- Manual checklist (8 items, listed in the acceptance doc) is recorded with the observed
  end-to-end result; items 3–8 remain for a human to reconfirm in the UI.
- Process note: Tasks 1–6 were implemented inline before the SDD workflow was applied; retrofit
  per-task reviews and four fix batches (A–D) followed, then Tasks 7–11 ran inline under
  `executing-plans` after three subagent dispatches were killed by environment restarts. A fresh
  whole-branch review over `58fc7fc..HEAD` is advised before opening the PR.

## 12. Next work — Phase 4 (Intake)
- Scope (spec §22): intake from Slack, Linear, Jira, GitHub, and email; normalization into work
  items; source links and requester identity; the intake surface.
- Phase 3 delivered: the run queue and lifecycle, the demo harness, local Git worktrees and
  branches, pull request records, human gates (spec approval, PR review, merge), attention items,
  and the run and attention API/UI. Recorded in `docs/PHASE_3_ACCEPTANCE.md`.
- Constraints carried forward: do not break Phase 1–3 tests; one active stage-advancing run per
  work item; worktrees are per-run and cleaned up; approvals and merges are human gates enforced
  server-side; the demo harness must produce real Git branches, commits, diffs, tests, and PR
  records; live harnesses stay unavailable until Phase 6.
- Phase 3 known limits: live harnesses, Computer Use, remote runners, and multi-repo PR fan-out
  are not implemented.

## 13. Recovery
- Remove remote: `git remote remove origin` (local only).
- Revert a bad published commit: `git revert <sha> && git push` (no force-push).
- Recover local work: `git reflog` / `git fsck --unreachable`.
- Dependency failure: ensure Node 24 + build toolchain, `rm -rf node_modules && npm install` (or `npm ci`).
- Branch divergence: `git fetch origin`, inspect `git log --graph --all`, resolve locally. Never `git push --force`.