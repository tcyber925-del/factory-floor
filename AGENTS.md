# Factory Floor

Local-first reconstruction of Warp Factories (not affiliated with Warp; no copied assets, fonts,
icons, or copy). Fastify 5 + SQLite + React 19/Vite SPA.

npm (not a monorepo). Node.js >= 24, ESM, TypeScript strict. Demo mode needs no credentials:
`cp .env.example .env && npm install && npm run dev`.

## Before you commit

```bash
npm run typecheck && npm run lint && npm test && npm run build
```

`npm run build` also runs `tsc --noEmit`. `npm run test:e2e` additionally runs Playwright and
needs `npm run setup:browsers` once.

Branch from `main` and never `git push --force`. Agents can never merge or approve.

## Where the detail lives

Read the file that matches your task. Do not guess at an invariant from a neighbouring file.

- **[docs/agents/commands.md](docs/agents/commands.md)** — setup, every npm script, ports and
  URLs, env vars, SQLite reset, production smoke, Playwright on browserless hosts.
- **[docs/agents/typescript-and-conventions.md](docs/agents/typescript-and-conventions.md)** —
  strict-mode flags that change how code reads, ULID vs UUID `uid` rules, timestamps and money
  units, error shape, test DB setup.
- **[docs/agents/domain-invariants.md](docs/agents/domain-invariants.md)** — `transitionWorkItem`
  as sole stage writer, RBAC precedence, agent merge ban, audit-log rule and its exceptions
  (including the derived-projection carve-out), definition read-only rules, webhook auth
  ordering, asset rule.
- **[docs/agents/git-and-ci.md](docs/agents/git-and-ci.md)** — branch policy (the stale
  `feat/phase-4-*` branches), CI jobs, how to read a red check, stacked-PR and merge rules,
  untracked paths.
- **[docs/agents/status.md](docs/agents/status.md)** — phase history through Phase 7, what Phases 5,
  6 and 7 have and have not built (including Phase 7's proof artifacts and known limits), and the
  resolved audit decision that had blocked Phase 5 Tasks 4–5. Also records live mode, the post-spec
  work, wave by wave.
- **[docs/INDEPENDENT_VERIFICATION.md](docs/INDEPENDENT_VERIFICATION.md)** — the separate-conversation
  PR-03 verification record: the recorded target diff re-run, the demo verifier and
  unavailable-harness negative cases, the gate results, and the successful retained
  external-verification run.
- **[docs/superpowers/specs/2026-12-05-live-mode-design.md](docs/superpowers/specs/2026-12-05-live-mode-design.md)**
  — live mode: one `LIVE_MODE` switch gates the real harnesses, the model-backed judge, forge pull
  requests, and outbound sends. Off by default, with no fallback to demo; the provider variables it
  reads are in `docs/agents/commands.md`.
- **[README.md](README.md)** — the front door: quickstart, commands, architecture at a glance, and
  the docs map.
- **[docs/FEATURE_MATRIX.md](docs/FEATURE_MATRIX.md)** — feature-by-feature status and limitations,
  with every row mapped to a real path in this repository.
- **[HANDOFF.md](HANDOFF.md)** — historical cloud handoff and per-phase verification record. It is
  not maintained; current status lives in `docs/agents/status.md`.
