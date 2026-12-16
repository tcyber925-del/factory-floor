# Commands, setup, and local environment

Node.js is required by `package.json` `engines` (`>=24`). Package manager is npm
(`package-lock.json` is committed — use `npm ci` in CI-like contexts, `npm install` locally).

## Setup

```bash
cp .env.example .env   # demo mode needs no credentials
npm install            # native toolchain needed for better-sqlite3
```

`src/server/index.ts` and `src/db/migrate-cli.ts` call `node:process` `loadEnvFile()`, so `.env`
is read at boot (a missing file is tolerated). There is no `dotenv` dependency and no
`--env-file` flag in the npm scripts.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | API (3001) + Vite (5173) concurrently, with reload |
| `npm run dev:api` / `npm run dev:web` | One side only |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | `eslint .` |
| `npm test` | Vitest unit + API suites |
| `npm run test:watch` | Vitest watch mode |
| `npm run build` | `vite build && tsc --noEmit` (outputs `dist/web`) |
| `npm start` | Production server; serves the built SPA from `dist/web` |
| `npm run start:test` | API only, seeded, against a throwaway database (`DATABASE_URL` defaults to `file:./data/test/factory.db`, never `data/factory.db`); `PORT`/`HOST` come from the environment |
| `npm run test:e2e` | Playwright; starts both servers itself |
| `npm run test:a11y` | Playwright axe audit of the five core pages (`tests/a11y`); starts both servers against the E2E database and never reuses a running one. Runs in CI as the `Accessibility` job. See `docs/ACCESSIBILITY_AUDIT.md` |
| `npm run test:responsive` | Playwright responsive gate for the five core pages at 390, 834 and 1440 px (`tests/responsive`); starts both servers against the E2E database and never reuses a running one. Runs in CI as the `Responsive` job. See `docs/RESPONSIVE_AUDIT.md` |
| `npm run screenshots` | Playwright capture of the eight delivery screenshots in `docs/evidence/screenshots/`; starts both servers against the E2E database and never reuses a running one |
| `npm run setup:browsers` | `playwright install chromium` |
| `npm run db:migrate` | Apply SQL migrations |
| `npm run db:backup -- --out <dir> [--source <path>] [--force]` | Copy the SQLite database with `db.backup()`, integrity-check it, and write `manifest.json`. See [docs/OPERATOR_BACKUP_RESTORE.md](../OPERATOR_BACKUP_RESTORE.md) |
| `npm run db:restore -- --backup <dir> --target <path> [--force]` | Verify a backup's SHA-256 and integrity, then atomically replace the target database. Stop the server first |
| `npm run operator:create -- --email … --name … --role …` | Create a real (`is_synthetic=0`) human operator with a team membership; password from `OPERATOR_PASSWORD` or stdin. See below |
| `npm run operator:mark-real -- --email …` | Flip an existing human account back to real (`is_synthetic=0`) after the demo-email fallback misclassified it. See below |
| `npm run schemas:fetch` | Refresh vendored JSON Schemas |
| `npm run cli -- <verb>` | Run the Factory CLI from source (see below) |

Single test file, quiet output: `npx vitest run <file> --reporter=dot`.

## CLI

`npm run cli -- <verb>` runs `src/cli/index.ts` through `tsx`; the package also exposes a
`factory` bin. The CLI is an HTTP client, so the API must be running (`npm run dev:api`).

| Command | What it does |
|---|---|
| `factory run --factory <uid> --prompt "…" [--title "…"]` | Create a work item and start its TRIAGE run; prints the run uid |
| `factory runs [--state <s>] [--source <s>] [--limit <n>] [--cursor <c>]` | List runs the caller can see |
| `factory tasks list --factory <uid> [--limit <n>] [--cursor <c>]` | List a factory's tasks as a table |
| `factory validate <path>` | Parse a definition directory (or one file inside a tree) without applying it. Applies the same path/content/total-byte limits as `import` |
| `factory import <dir> --factory <uid>` | Apply a definition tree to a factory |
| `factory export --factory <uid> --out <dir> [--force]` | Write a factory's definition tree to disk. Refuses a non-empty `--out` unless `--force` is passed; the tree is written beside `--out` and swapped in, so a failure leaves the previous tree intact |
| `factory mcp` | Start the stdio MCP server; reuses `main` from `src/mcp/stdio.ts` |

Environment: `FACTORY_BASE_URL` (default `http://localhost:3001`), `FACTORY_API_KEY` (sent as
`Authorization: Bearer …`), or `FACTORY_SESSION` (a signed `wf_session` cookie value).

Exit codes: `0` success, `1` usage error (including a missing credential and any API error other
than validation), `2` validation failure, `3` the API is unreachable or the request timed out
(the client gives up after 30 seconds). `--verbose` adds a stack trace; no other path prints one.
Server-supplied text (titles, validation messages) is stripped of C0/C1 control characters before
it reaches the terminal.

## Provision a real operator

Live mode rejects every synthetic identity at a human-only gate, so a live deployment needs a
real user. A fresh live database has no users, and an upgraded demo database has only synthetic
ones. Create the operator directly against the database:

```bash
npm run operator:create -- \
  --email operator@example.com \
  --name "Live Operator" \
  --role ADMIN
```

`--role` is one of `ADMIN`, `EDITOR`, `FACTORY_USER`, or `VIEWER`. `--team <slug>` selects a team
and creates it when missing. When `--team` is omitted, the command joins `acme` if that team
exists, otherwise the only existing team, otherwise it creates `default`. On an upgraded demo
database this joins `acme`, so the operator sees the demo factories; a fresh live database gets
`default`. Pass `--team` to choose when several teams exist.

The command runs migrations first and, inside one transaction, inserts the user with
`is_synthetic=0`, adds one team membership, and writes three audit rows:
`operator.user.created`, `operator.team_membership.created`, and `operator.team.created` when it
creates the team. It adds exactly one membership; adding an existing operator to a second team is
not supported by this command.

The password is read from `OPERATOR_PASSWORD` by default, or from stdin when that variable is
empty. Both sources are trimmed, so a trailing newline or space is never stored:

```bash
printf '%s\n' "$OPERATOR_PASSWORD" | npm run operator:create -- --email … --name … --role ADMIN
```

`--password-env <name>` selects a different variable. There is no interactive prompt: when stdin
is a terminal and the variable is empty, the command exits instead of echoing a typed password.
Do not put a password on the command line; it would land in shell history and process listings.
The command never prints the password.

## Recover a misclassified real account

The demo seed's legacy fallback marks a demo-email row with a non-`usr_`-ULID id as synthetic. If
that row belongs to a real person, flip it back without touching the password, roles, or
memberships:

```bash
npm run operator:mark-real -- --email operator@example.com
```

The command runs migrations and, inside one transaction, either sets `is_synthetic=0` and writes
`operator.user.marked_real`, or, for an already-real legacy account, writes
`operator.user.protected_real`. It only accepts a legacy row: a canonical demo id (`usr_ada`,
`usr_lin`, `usr_sam`, `usr_vic`), a prefixed-ULID id, or a row the seed created is refused, as is
an agent row and an unknown email. It never changes the password. This is the only supported
recovery path; do not edit `is_synthetic` by hand. The seed's legacy-id fallback honours both
audit rows, so the next demo seed does not demote the account again.

## Python SDK

`sdk/python` holds a synchronous `httpx` client (`warp_factory.FactoryClient`). It is outside the
Node gate — Vitest does not see these files. The suite runs in CI as the `python-sdk` job; run it
by hand with:

```bash
pip install httpx pytest          # or: pip install -e 'sdk/python[test]'
python -m pytest sdk/python/tests -q
```

The pytest fixture spawns `npm run start:test`, waits for `/api/health`, logs in as
`lin@acme.dev` (`factory`), mints an API key, and kills the whole process group at teardown. It
picks a free port and passes its own `DATABASE_URL` under a temp directory, so the suite never
touches `data/factory.db` and leaves no listener behind. The client returns decoded response
bodies unchanged, including the `{ "data": [...], "next_cursor": ... }` list envelope.

## Parallel issue fleet

`.agents/skills/parallel-issue-fleet` is the coordinator skill for dispatching OpenHands Cloud
workers. Its pytest suite uses only the standard library plus pytest and never touches the
network. It runs in CI as the `Fleet skill` job; run it by hand with:

```bash
python3 -m pip install pytest
python3 -m pytest .agents/skills/parallel-issue-fleet/tests -q
```

## Ports and URLs

| | Dev | Production |
|---|---|---|
| Web | 5173 | 3000 |
| API | 3001 | 3000 |

Defaults come from `src/shared/config.ts`:
`PORT` falls back to `3000` when `NODE_ENV=production`, else `3001`; `APP_URL` falls back to
`http://localhost:5173` (dev) or `http://localhost:3000` (prod). So `npm start` does **not**
require `PORT`/`APP_URL` to be set, but in production the two must describe the same origin or
generated links and cookies will point at the wrong host.

A production deployment with a loopback `APP_URL` answers a browser mutation from any other origin
with a `500` naming `APP_URL` rather than a generic `403`, and logs a startup warning when demo
mode is off. Set `APP_URL` to the public origin; use `TRUSTED_ORIGINS` for an alternate public
host, or `TRUST_PROXY=true` behind a proxy that reports the public host in
`X-Forwarded-Proto`/`-Host`.

`HOST` defaults to `127.0.0.1` (local-first). Set `HOST=0.0.0.0` to expose the API.

## Environment variables

`.env.example` lists the full set. `src/shared/config.ts` parses them into `RuntimeConfig`; the
table names the code that reads each one.

| Variable | Default | Read by |
|---|---|---|
| `APP_URL` | `http://localhost:5173` dev, `http://localhost:3000` prod | Generated links and cookies; a production deployment with demo mode off warns at startup when it is loopback, and a rejected browser mutation reports the misconfiguration instead of a generic 403 |
| `TRUSTED_ORIGINS` | empty | Extra comma-separated http(s) origins (no paths) allowed to mutate a session |
| `PORT` | `3001` dev, `3000` prod | API listener |
| `HOST` | `127.0.0.1` | API listener |
| `DATABASE_URL` | `file:./data/factory.db` | SQLite connection |
| `NODE_ENV` | `development` | Config mode (production changes the port and URL defaults) |
| `SESSION_SECRET` | demo-generated | Session cookies; required outside demo mode (>= 16 chars) |
| `FACTORY_SECRET_KEY` | demo-generated | Secret encryption; required outside demo mode |
| `DEMO_MODE` | `true` | Seeds the demo data and generates the two local secrets |
| `TRUST_PROXY` | `false` | `X-Forwarded-For` when resolving the client address, and `X-Forwarded-Proto`/`-Host`/`-Port` when matching a browser `Origin`; only behind a proxy that overwrites them, since a multi-valued header is refused |
| `ALLOW_AGENT_COMMANDS` | `true` | `run_command` in the HTTP tool loop and the `claude-code`/`codex` harnesses; `false` makes `run_command` refuse and stops the CLI harnesses from running |
| `HARNESS_DEMO_SPEED` | `1` | Demo harness step-delay multiplier |
| `KEEP_WORKSPACES` | `false` | Keeps a run workspace after the run |
| `LIVE_MODE` | `false` | Gates live harnesses, the live judge, forge pull requests, and outbound sends. Off: every live id is unavailable, the judge is deterministic, and outbound rows stay `SIMULATED` |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | `openai` harness and the live judge |
| `OPENAI_API_KEY` | unset | `openai` harness, live judge, credential probe, and the redaction set; the `codex` CLI receives the agent's attached secret under this name |
| `OPENAI_MODEL` | unset | `openai` harness; the harness reports unavailable without it |
| `ANTHROPIC_API_KEY` | unset | `anthropic` harness, credential probe, and the redaction set; the `claude-code` CLI receives the agent's attached secret under this name |
| `ANTHROPIC_MODEL` | unset | `anthropic` harness; the harness reports unavailable without it |
| `OPENHANDS_BASE_URL` | `https://app.all-hands.dev` | `openhands` harness |
| `OPENHANDS_API_KEY` | unset | `openhands` harness, credential probe, and the redaction set |
| `GITHUB_TOKEN` | unset | Live forge push and pull request, and the GitHub comment sender |
| `SLACK_BOT_TOKEN` | unset | Slack outbound sender |
| `GITHUB_WEBHOOK_SECRET`, `SLACK_SIGNING_SECRET`, `LINEAR_API_KEY`, `LINEAR_WEBHOOK_SECRET`, `JIRA_API_TOKEN`, `JIRA_BASE_URL`, `JIRA_WEBHOOK_SECRET`, `GITLAB_TOKEN`, `GITLAB_WEBHOOK_SECRET`, `AZURE_DEVOPS_TOKEN`, `AZURE_DEVOPS_WEBHOOK_SECRET`, `TEAMS_WEBHOOK_URL` | unset | Parsed into `RuntimeConfig`; the token and webhook-secret entries are also in the live redaction set. No live path uses them as a provider credential |

Live mode is off unless `LIVE_MODE=true`. With it on, a missing key, CLI, or sender is reported
rather than papered over: a harness reports `unavailable` with a reason, the judge fails with
`integration_not_configured`, and an outbound row is `FAILED`. The forge is the exception: unless
`LIVE_MODE`, `GITHUB_TOKEN`, a `codeForge` of `GITHUB`, and an https GitHub clone URL are all
present, it keeps the local Git path, which is why the feature matrix marks the GitHub row
Partial.

- Demo mode (`DEMO_MODE=true`, the default) generates `data/demo-session-secret` and
  `data/demo-factory-secret` on first boot, mode `0600`. Never commit them; let them regenerate.
- Non-demo mode throws unless `SESSION_SECRET` (>= 16 chars) and `FACTORY_SECRET_KEY` are set.

## SQLite

`DATABASE_URL=file:./data/factory.db` by default; `data/` is gitignored. Reset the demo with
`rm -rf data && npm run dev`.

`better-sqlite3` is a native module: hosts without a prebuild need Python, make, and g++.

## Production smoke

```bash
npm run build
PORT=3000 APP_URL=http://localhost:3000 npm start
```

`npm start` serves `dist/web`; without a prior build the SPA 404s. `/api/health` reports
`db`, `worker`, `scheduler`, and `schedulerLastTickAt` state. Start, stop, restart, upgrade, and
rollback procedures are in [docs/OPERATOR_RUNBOOK.md](../OPERATOR_RUNBOOK.md).

## Playwright without a bundled browser

If the host has a system Chromium but no Playwright browser bundle, set
`launchOptions.executablePath` (e.g. `/usr/bin/chromium`) rather than skipping E2E. The config
must live **inside the repo** — a config in `/tmp` resolves `webServer.command` against `/tmp`,
so `npm run dev:api` fails with exit 254 and Playwright only reports "was not able to start".
