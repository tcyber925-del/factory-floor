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
- `main` — default; contains Phase 1, Phase 2, and Phase 3. HEAD `c7f864a`. Green CI.
- `feat/phase-1-foundation` — Phase 1 baseline at `4afa2a9`. Clean reproducible Phase 1 reference.
- `feat/phase-2-domain`, `feat/phase-3-orchestrator-core`, `feat/phase-3-orchestrator` — merged
  (PR #1, #3, #4 respectively). Kept on origin as history; do not branch from them.
- Phase 4 work branches from `main`.

## 4. Migration status (GitHub)
- Remote `origin` → `https://github.com/tcyber925-del/warp-software-factory.git` (HTTPS, auth via `gh`).
- Visibility: private.
- **CI is configured** (`.github/workflows/ci.yml`): deterministic checks (typecheck, lint, 268
  unit/API tests, build) plus a Playwright E2E job, on every `push` to `main` and every PR.
- **An advisory AI review is configured** (`.github/workflows/opencode-review.yaml`): runs on PRs,
  posts findings as a comment. It is advisory only — CI is the gate. It can time out (90 min) or
  fail on infrastructure; neither blocks a merge.
- **Re-run a review on demand by commenting `/opencode`** on the PR. This also works for a merged
  PR while its branch still exists, which is the only way to review a push whose original run was
  cancelled. A `guard` job checks that the commenter has write access and that the PR is not from
  a fork before allocating a runner.
  - Residual risk to verify in Settings → Actions → General: the review token holds
    `pull-requests: write`, so "agents never approve" depends on **"Allow GitHub Actions to create
    and approve pull requests"** staying **off**.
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

## 11. Phase 2 acceptance (complete, merged)
- Recorded in `docs/PHASE_2_ACCEPTANCE.md`.
- Merged as PR #1 (squash, `58fc7fc`). Automated checks all PASS.
- Manual checklist items (9, listed in the acceptance doc) remain to be confirmed by a human.

## 11a. Phase 3 acceptance (complete, merged)
- Recorded in `docs/PHASE_3_ACCEPTANCE.md`.
- Merged as **PR #3** (core, squash `b02c520`) then **PR #4** (surface, squash `c7f864a`).
- Automated checks all PASS: typecheck, lint, 268 unit/API tests, build, 27 E2E, production smoke.
- The eight findings from the `7157b82` advisory review are closed.
- Manual checklist (8 items, listed in the acceptance doc): items 1–2 were observed end to end;
  **items 3–8 remain for a human to confirm in the UI.**
- Note for future merges: PR #3 and #4 were stacked. Squash-merging the base rewrites history, so
  the stacked PR cannot simply be retargeted — its own commits must be replayed onto the new
  `main`. That was done here as a single commit with the identical final tree, verified by
  comparing `git rev-parse HEAD^{tree}`.
- Note on `main`'s CI: the squash of PR #3 alone left `main` red once, because core's
  `demo-harness.test.ts` gave the C2 verify test a 30s budget while the code's worst case is
  15s app boot + 15s navigation + 15s selector = 45s. PR #4 raises it to 60s and fixes it.
  Treat a red `main` after a stacked merge as a signal to check the *base* PR, not just the tip.

## 12. Next work — Phase 4 (Intake)
- Scope (spec §22): **automations, the matcher, the scheduler, webhooks, provider adapters,
  outbox, home.** Detail lives in spec §11.
- **Nothing for Phase 4 exists yet.** No `automations`, `automation_schedules`,
  `webhook_endpoints`, `webhook_deliveries`, or `outbox_messages` tables; no routes; no
  `cron-parser` dependency; no plan doc. Two things were built to receive it: `work_items.
  source_type` already allows `SCHEDULE|WEBHOOK|INTEGRATION`, and `integrations` already has a
  `SIMULATED` status for demo mode.
- **Start with a plan doc**, following the convention of the three existing ones in
  `docs/superpowers/plans/`. Phase 4 is large enough to want the same two-PR split: core (schema +
  matcher + scheduler + webhook ingress) and surface (adapters + outbox + intake UI).
- Highest-risk piece is the **§11.3 automation matcher**: ten ANDed filter operators with explicit
  edge cases ("missing keys fail `in`, pass `not_in`", depth/leaf/value limits, rejecting a value
  in both `in` and `not_in`). Write those tests first.
- Phase 3 delivered: the run queue and lifecycle, the demo harness, local Git worktrees and
  branches, pull request records, human gates (spec approval, PR review, merge), attention items,
  and the run and attention API/UI. Recorded in `docs/PHASE_3_ACCEPTANCE.md`.
- Constraints carried forward: do not break Phase 1–3 tests; one active stage-advancing run per
  work item; worktrees are per-run and cleaned up; approvals and merges are human gates enforced
  server-side; the demo harness must produce real Git branches, commits, diffs, tests, and PR
  records; live harnesses stay unavailable until Phase 6.
- Phase 3 known limits: live harnesses, Computer Use, remote runners, and multi-repo PR fan-out
  are not implemented. Phase 4 webhooks will therefore start runs that only the demo harness can
  execute — state this in the Phase 4 acceptance doc so it is not mistaken for a regression.

## 13. Recovery
- Remove remote: `git remote remove origin` (local only).
- Revert a bad published commit: `git revert <sha> && git push` (no force-push).
- Recover local work: `git reflog` / `git fsck --unreachable`.
- Dependency failure: ensure Node 24 + build toolchain, `rm -rf node_modules && npm install` (or `npm ci`).
- Branch divergence: `git fetch origin`, inspect `git log --graph --all`, resolve locally. Never `git push --force`.