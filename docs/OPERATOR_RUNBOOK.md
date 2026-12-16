# Operator runbook (host-agnostic draft)

**Status: draft. No host exercise has been run.** No deployment host and no service supervisor
have been selected for this repository. Every command below exists in this repository. Every value
the repository does not define is a `<placeholder>` for the operator to fill in from the approved
host. Do not record an exercise as done until it has been run on that host and the observations in
[Evidence to record](#evidence-to-record) are captured.

**PR-10 remains Partial.** This runbook is the codeable prerequisite. PR-10 moves to Verified only
after restart, upgrade, and rollback are exercised on the approved host, the evidence below is
recorded, and a named reviewer checks it. No restart, upgrade, or rollback has been performed.

## Scope

This runbook covers installing, starting, stopping, restarting, upgrading, and rolling back one
Factory Floor deployment with the repository's own npm scripts. It does not select a host, a
service supervisor, a reverse proxy, or a network exposure. It does not change firewall rules and
it does not perform a deployment. Those decisions stay with the Founder and the operator.

Access, bind address, and public reachability belong to the private-network criterion (PR-08) and
are not established here. The repository default is `HOST=127.0.0.1`, and `npm start` does not set
a public bind by itself.

## Prerequisites

- Node.js `>=24`, as declared by `package.json` `engines`, and the npm version that produced the
  committed `package-lock.json`.
- A checkout of this repository on the host, at a commit SHA that is recorded before any exercise.
- `<app-dir>` is the absolute path of that checkout: the directory that holds `package.json`,
  `dist/web`, and `data/`. The supervisor must start `npm start` with its working directory set to
  `<app-dir>` (for example `WorkingDirectory=<app-dir>` in a systemd unit). `npm start` resolves
  `dist/web`, a relative `DATABASE_URL`, and `.env` from `process.cwd()`, so a supervisor that
  starts elsewhere can pass health while serving no SPA and using the wrong database. If the
  supervisor cannot set the working directory, set `DATABASE_URL` to an absolute path, provide the
  deployment variables through the supervisor environment instead of `.env`, and verify the SPA and
  database explicitly.
- `npm ci --include=dev` for a lockfile-exact install that includes the build tooling. Use it for
  upgrades and rollbacks; do not substitute `npm install`, which can change the lockfile. Do not
  export `NODE_ENV=production` into the install/build shell: npm then omits devDependencies, and
  `npm run build` needs them. `npm start` sets `NODE_ENV=production` for the server process itself.
- The `better-sqlite3` native build toolchain (Python, make, and g++) when the host has no
  prebuilt binary.
- A selected service supervisor and service name. Neither is recorded in this repository; the
  placeholders below are `<service-manager>` and `<service-name>`. The process the supervisor owns
  is `npm start`.
- Access to the deployment's secret store for `SESSION_SECRET` and `FACTORY_SECRET_KEY`. Read the
  values from that store; never print them, paste them into a shell history, or commit them.
- Write access to the configured data directory (`data/` by default) and to the database named by
  `DATABASE_URL`.
- The configured database path for the database commands. `npm run db:backup` reads only
  `DATABASE_URL` and needs no secrets, or accepts `--source <configured-db-path>`.
  `npm run db:restore` also reads only `DATABASE_URL`, but it uses that path to derive its
  protected data tree: a target inside the tree must equal the configured database path, while a
  target outside it is allowed. Set `DATABASE_URL` to the deployment's configured path, pass
  `--target <configured-db-path>`, and pass `--force` when the target exists. `npm run db:migrate`
  needs the deployment environment, including `DEMO_MODE` and the secrets when `DEMO_MODE=false`.
- Run database commands from `<app-dir>` or use absolute paths. `db:backup` and `db:restore`
  resolve relative `DATABASE_URL`, `--source`, `--out`, and `--target` against the shell's current
  directory, so running them elsewhere can weaken the protected-tree guard.

## Repository commands

| Command | What it does |
|---|---|
| `npm ci --include=dev` | Install dependencies exactly from `package-lock.json`, including the devDependencies that `npm run build` needs |
| `npm run build` | Build the SPA and run `tsc --noEmit` |
| `npm run db:migrate` | Apply pending SQL migrations to the configured database. It calls `loadConfig()` first, so a non-demo deployment must set `DEMO_MODE=false` explicitly and provide `SESSION_SECRET` and `FACTORY_SECRET_KEY` |
| `npm start` | Start the production server (`NODE_ENV=production tsx src/server/index.ts`); serves `dist/web` and the API |
| `curl --fail-with-body --retry 10 --retry-delay 2 --retry-all-errors -sS -w '\nHTTP %{http_code}\n' http://127.0.0.1:3000/api/health` | Health check against the production default bind and port; prints the body and the HTTP status. It retries for about 20 seconds so a supervisor that returns before `app.listen` does not cause a false failure. Substitute the bound address when `HOST`/`PORT` differ |
| `npm run db:backup -- --source <configured-db-path> --out <backup-dir>` | Copy the SQLite database with a manifest and integrity check. Pass `--source` unless `DATABASE_URL` is set to the configured path; backup needs no secrets |
| `npm run db:restore -- --backup <backup-dir> --target <configured-db-path> --force` | Verify and replace the SQLite database; stop the server first. It reads `DATABASE_URL` for its protected-tree check: a target inside the protected data tree must equal the configured database path. `--force` is required when the target exists, which is always true for a live database. No default target |

`--fail-with-body` needs curl 7.76 or newer, and `--retry-all-errors` needs 7.71. On curl 7.71
through 7.75, keep the retry flags and drop only `--fail-with-body`:
`curl --retry 10 --retry-delay 2 --retry-all-errors -sS -w '\nHTTP %{http_code}\n' <health-url>`,
then check the printed status yourself. On curl older than 7.71, use a shell retry loop with the
same 10 attempts and 2-second delay:

```bash
ok=0
for attempt in 1 2 3 4 5 6 7 8 9 10; do
  body=$(curl -sS -w '\nHTTP %{http_code}' <health-url>)
  printf '%s\n' "$body"
  case "$body" in *"HTTP 200") ok=1; break ;; esac
  sleep 2
done
if [ "$ok" -ne 1 ]; then
  echo "health check did not return HTTP 200" >&2
  exit 1
fi
```

Do not remove the readiness retry.

The ~20-second budget may be too short when `npm start` runs boot-time migrations on a large
database. Wait for the server's listen log line before the health check, or raise the budget (for
example `--retry 30 --retry-delay 2`, about 60 seconds) and record the budget used.

The server also applies pending migrations at boot, but run `npm run db:migrate` explicitly so a
migration failure is visible before the service starts. `npm run db:migrate` calls `loadConfig()`.
With `DEMO_MODE=false` it throws unless `SESSION_SECRET` and `FACTORY_SECRET_KEY` are present, but
a bare shell is not a safe fallback: it defaults `DEMO_MODE=true` and
`DATABASE_URL=file:./data/factory.db`, so the command succeeds against the demo/default database.
Run it with the deployment environment. If you cannot load that environment, run it as a one-off
command through the service environment (see
[One-off commands with the service environment](#one-off-commands-with-the-service-environment)),
or let `npm start` migrate at boot. Boot-time migration is acceptable only if `operator:create` can
still run with the deployment environment; record which path you used. If the printed path is not
the configured database path, stop.

`npm run db:backup` reads only `DATABASE_URL`; it needs no secret and accepts
`--source <configured-db-path>` instead. `npm run db:restore` also reads only `DATABASE_URL`, but it
derives its protected data tree from that path: a `--target` inside the tree must equal the
configured database path, while a target outside the tree is allowed. Set `DATABASE_URL` to the
deployment's configured path. `--force` is required when the target exists, which is always true
for a live database. Do not source the full secret environment for either command.

## Required environment variables

`src/shared/config.ts` parses the environment, and `.env.example` documents the common variables.
The values below are the ones that change behaviour; set them in the service definition or the
deployment's environment, not in a committed file.

| Variable | Rule |
|---|---|
| `NODE_ENV` | `production` for a deployment. `npm start` sets it to `production` for the server process. Do not export it into the install/build shell; if it is already exported, use `npm ci --include=dev` |
| `DATABASE_URL` | SQLite file URL; defaults to `file:./data/factory.db`. Back up and restore this file. The commands below write it as `<configured-db-path>` |
| `PORT` / `HOST` | Listener. Defaults: `3000` in production, `127.0.0.1`. Do not widen `HOST` as part of this runbook. |
| `APP_URL` | Origin used in generated links and cookies. It must match the origin the operator serves. A production server with a loopback `APP_URL` answers a browser mutation from another origin with a `500` naming `APP_URL` instead of a generic `403`, and logs a startup warning when demo mode is off. |
| `TRUSTED_ORIGINS` | Optional comma-separated http(s) origins (no paths) allowed to mutate a session, for a proxy or alternate host. `TRUSTED_ORIGINS` relaxes the origin check and can make the session cookie `Secure` for an HTTPS trusted origin. |
| `TRUST_PROXY` | `false` by default. When `true`, the API trusts `X-Forwarded-For` for the client address and `X-Forwarded-Proto`/`-Host`/`-Port` for the browser origin check. Enable it only behind a proxy that overwrites those headers: a multi-valued header is refused, and a directly reachable API would let a caller name its own origin. |
| `DEMO_MODE` | `true` by default, so an unset value runs demo mode. A real deployment must set it explicitly to `false`. |
| `SESSION_SECRET` | Required when `DEMO_MODE=false`; at least 16 characters. |
| `FACTORY_SECRET_KEY` | Required when `DEMO_MODE=false`; must decode to exactly 32 bytes, as 64 hex characters or base64. Used to encrypt stored agent secrets. |
| `LIVE_MODE` | Off by default. Leave it off unless the release scope includes live harnesses, the live judge, and outbound sends. |

**Secret rule.** With `DEMO_MODE=false`, the process refuses to start unless `SESSION_SECRET` and
`FACTORY_SECRET_KEY` are set. Treat both as secrets: inject them from the secret store, keep them
out of logs and shell history, and never print them while running this runbook. A database backup
without `FACTORY_SECRET_KEY` cannot decrypt stored agent secrets. Demo mode generates
`data/demo-session-secret` and `data/demo-factory-secret` on first boot; never copy those into a
real deployment and never commit them.

**Do not copy `.env.example` onto a production host.** It sets `DEMO_MODE=true`, and the server
seeds demo data in that mode. `DEMO_MODE` must be set explicitly to `false`; an unset value is not
enough because the default is `true`.

## Start

Set the supervisor's working directory to `<app-dir>` before starting. `npm start` resolves
`dist/web`, a relative `DATABASE_URL`, and `.env` from `process.cwd()`, so a different working
directory can pass health while serving no SPA and using the wrong database. If the supervisor
cannot set it, set `DATABASE_URL` absolutely, provide the deployment variables through the
supervisor environment, and verify the SPA and database explicitly.

1. Record the commit SHA: `git rev-parse HEAD`.
2. Install: `npm ci --include=dev`. Do not export `NODE_ENV=production` into this shell; npm
   would omit the devDependencies that the build needs. `npm start` sets it for the server process.
3. Build: `npm run build`. This must exit `0`; without a build `npm start` serves no SPA.
4. Migrate: run `npm run db:migrate` with the deployment environment loaded (the same
   `DATABASE_URL`, `DEMO_MODE`, `SESSION_SECRET`, and `FACTORY_SECRET_KEY` the service uses), for
   example through the service definition. A bare shell is not a safe fallback: it defaults
   `DEMO_MODE=true` and `DATABASE_URL=file:./data/factory.db`, so the command can succeed against
   the wrong database. If the operator shell cannot load that environment, run this as a one-off
   command through the service environment (see below), or skip it and let step 6 migrate at boot.
   Boot-time migration is acceptable only if step 5 can still run with the environment; record
   which path you used. On success it prints `migrations applied to <path>` and exits `0`; if
   `<path>` is not `<configured-db-path>`, stop.
5. Create the first operator if the database has no human user. A fresh non-demo database has none,
   so `200 ok` with `demoMode:false` still leaves nobody able to sign in. With the deployment
   environment loaded, run
   `npm run operator:create -- --email <operator-email> --name '<operator-name>' --role ADMIN`.
   The password comes from `OPERATOR_PASSWORD` exported into the command environment or piped on
   stdin, never from an argument. There is no interactive prompt: with `OPERATOR_PASSWORD` unset on
   a TTY, the command exits. Run it with the deployment environment; a bare shell is not a safe
   fallback because it defaults `DEMO_MODE=true` and `DATABASE_URL=file:./data/factory.db`, so a
   missed environment silently provisions the wrong database instead of failing. If the shell
   cannot load the environment, run this as a one-off command the same way. The command runs
   migrations first and prints the new user ID. Skip this step only when an operator already
   exists. See [Provision a real operator](agents/commands.md#provision-a-real-operator).
6. Start under the supervisor from `<app-dir>`: `<service-manager> start <service-name>`.
7. Check health:
   `curl --fail-with-body --retry 10 --retry-delay 2 --retry-all-errors -sS -w '\nHTTP %{http_code}\n' http://127.0.0.1:3000/api/health`. If the
   operator bound another address or port, use that address instead and record it. The body is
   printed before the status line, so a `503` body is captured; `--fail-with-body` then exits `22`.
   The command retries for about 20 seconds, so record the wait. If boot-time migrations can take
   longer, wait for the listen log line first or use a longer recorded budget. Confirm the body
   reports `demoMode: false`; a `200 ok` in demo mode is not a valid deployment.
   On a fresh non-demo database, also confirm the operator from step 5 can sign in.
8. Record the result in [Evidence to record](#evidence-to-record).

`npm start` runs in the foreground. Let the supervisor own the process; do not also start a second
copy by hand against the same database.

### One-off commands with the service environment

`npm run db:migrate` and `npm run operator:create` both call `loadConfig()`, so they need the same
environment as the service. When the operator shell cannot load it, run each through the service
manager's one-off mechanism, or a one-shot unit that loads the same environment file and working
directory as the service. A systemd-style unit example (an example only; this runbook does not
select a supervisor):

```ini
[Service]
Type=oneshot
EnvironmentFile=<service-env-file>
WorkingDirectory=<app-dir>
ExecStart=<npm-path> run db:migrate
```

`<service-env-file>` holds deployment secrets, so it must be mode 0600 and readable only by the
service user; do not inline secrets with `Environment=`.

Use a second one-shot unit with `ExecStart=<npm-path> run operator:create -- --email
<operator-email> --name '<operator-name>' --role ADMIN`. A oneshot's stdin is `/dev/null` by
default, so pass the password either with `StandardInput=file:<operator-password-file>` (a 0600
file holding the password and a newline) or with a second
`EnvironmentFile=<operator-secret-env-file>` at mode 0600 that contains `OPERATOR_PASSWORD`. Only a
protected env file or password file is acceptable; do not use `Environment=OPERATOR_PASSWORD=...`,
because unit properties are visible.

Boot-time migration from `npm start` is acceptable only if `operator:create` can still run with the
deployment environment before or after start. Otherwise a fresh non-demo database has no human user
and nobody can sign in.

## Stop

1. Stop through the supervisor: `<service-manager> stop <service-name>`.
2. Confirm the process exited and the health endpoint no longer answers.
3. Record the stop time and the exit status.

Do not replace the stop step with a broad process-kill command. The supervisor is the only
supported stop path, and it is not yet selected.

## Restart checklist

| Step | Command | Observation to record |
|---|---|---|
| 1 | `<service-manager> stop <service-name>` | Stop timestamp and exit status |
| 2 | `<service-manager> start <service-name>` | Start timestamp and exit status |
| 3 | `curl --fail-with-body --retry 10 --retry-delay 2 --retry-all-errors -sS -w '\nHTTP %{http_code}\n' http://127.0.0.1:3000/api/health` | Full JSON body and HTTP status; record the wait (retries or elapsed time) and the budget used before the first success |
| 4 | Read the body | `status` is `ok`, `db` is `ok`, `worker` is `idle` or `running`, `scheduler` is `idle` or `running`, `schedulerLastTickAt` is recorded (it may be `null` immediately after start), and `demoMode` is `false` |

The health command uses the production default `127.0.0.1:3000`. When `HOST` or `PORT` differ,
substitute the bound address and record it. If boot-time migrations can exceed 20 seconds, wait for
the listen log line or use a longer recorded budget.

A `503` or `"status":"degraded"` is a failed restart: record the body and the error, and do not
report the exercise as passed. `worker` values are `stopped`, `stopping`, `idle`, or `running`;
`scheduler` values are `stopped`, `idle`, or `running`. `stopped` is a failure for a running
service.

## Upgrade checklist

| Step | Command | Observation to record |
|---|---|---|
| 1 | `git rev-parse HEAD` | Current (before) SHA |
| 2 | `<service-manager> stop <service-name>` | Stop timestamp and exit status |
| 3 | `npm run db:backup -- --source <configured-db-path> --out <backup-dir>` | Backup directory, `manifest.json` `sha256` and `bytes`, command exit status. Record that this is the post-stop backup. Run from `<app-dir>` or use absolute paths. `<backup-dir>` must be new, and inside the data tree it must be under `<dataTree>/backups/`, where `<dataTree>` holds the source database |
| 4 | `git fetch origin && git checkout <target-sha>` | Target (after) SHA; use the full 40-character SHA |
| 5 | `npm ci --include=dev` | Exit status. Do not export `NODE_ENV=production` into this shell |
| 6 | `npm run build` | Exit status |
| 7 | `npm run db:migrate` with the deployment environment loaded (or skip and let step 8 migrate at boot) | Printed path and exit status; the path must equal `<configured-db-path>`, otherwise stop. Record boot-time migration if used |
| 8 | `<service-manager> start <service-name>` | Start timestamp and exit status |
| 9 | `curl --fail-with-body --retry 10 --retry-delay 2 --retry-all-errors -sS -w '\nHTTP %{http_code}\n' http://127.0.0.1:3000/api/health` | Full JSON body and HTTP status; record the wait (retries or elapsed time) and the budget used before the first success |
| 10 | Check the health fields | Same expectations as the restart checklist, including `demoMode: false` |

The backup is taken after the stop so it includes every write made before the stop. If you also
keep a pre-stop backup, take this final post-stop backup and record which one is the rollback
source.

The service stays stopped through checkout, install, and build: `npm ci` deletes `node_modules`
and `vite build` empties `dist/web` in place, so neither may run under a live process. Record the
total downtime.

The health command uses the production default `127.0.0.1:3000`. When `HOST` or `PORT` differ,
substitute the bound address and record it. If boot-time migrations can exceed 20 seconds, wait for
the listen log line or use a longer recorded budget.

If any step fails, stop and use the rollback checklist. Record the failing step and the exact
error. Do not skip the backup: migrations are apply-only in this repository and there is no
`down` command, so the database backup is the schema rollback path.

## Rollback checklist

| Step | Command | Observation to record |
|---|---|---|
| 1 | `git diff --name-only <before-sha> <target-sha> -- src/db/migrations/` | Output; empty means code-only rollback, non-empty means the schema changed and a restore is needed |
| 2 | `<service-manager> stop <service-name>` | Stop timestamp and exit status |
| 3 | `npm run db:restore -- --backup <backup-dir> --target <configured-db-path> --force` (only if step 1 printed a migration path) | Restore exit status; `manifest.json` `sha256` used. Run from `<app-dir>` or use absolute paths. Run with `DATABASE_URL` set to `<configured-db-path>`; a target inside the protected data tree must equal it. `--force` replaces the existing database |
| 4 | `git checkout <previous-sha>` | Restored (before) SHA |
| 5 | `npm ci --include=dev` | Exit status. Do not export `NODE_ENV=production` into this shell |
| 6 | `npm run build` | Exit status |
| 7 | `<service-manager> start <service-name>` | Start timestamp and exit status |
| 8 | `curl --fail-with-body --retry 10 --retry-delay 2 --retry-all-errors -sS -w '\nHTTP %{http_code}\n' http://127.0.0.1:3000/api/health` | Full JSON body and HTTP status; record the wait (retries or elapsed time) and the budget used before the first success |
| 9 | Check the health fields | Same expectations as the restart checklist, including `demoMode: false` |

The health command uses the production default `127.0.0.1:3000`. When `HOST` or `PORT` differ,
substitute the bound address and record it. If boot-time migrations can exceed 20 seconds, wait for
the listen log line or use a longer recorded budget.

Use step 1 to decide whether a restore is needed. `manifest.json` `userVersion` stays `0` because
migrations are tracked in `_migrations`, not `PRAGMA user_version`, so it is not a schema signal.
A code-only rollback keeps the current database. If a restore is needed, stop the server first:
restore checkpoints and refuses a busy writer, but it can miss a running-but-idle server. Restoring
the pre-upgrade backup discards every row written by the upgraded version after that backup was
taken; the post-stop backup includes every write up to the stop, not writes made after it. Record
whether the restore was needed and why.

## Evidence to record

Record one row or block per exercise. Do not include secret values, tokens, or the contents of
`.env`. The health body is safe to record as returned by `/api/health`.

| Field | Value to record |
|---|---|
| Exercise | Start, restart, upgrade, or rollback |
| Host | The operator-supplied host identifier for the approved host |
| Working directory | `<app-dir>` used by the service and the database commands |
| Operator | The person who ran the commands |
| Start and end timestamps | ISO-8601 with timezone |
| Before SHA | `git rev-parse HEAD` before the exercise |
| After SHA | `git rev-parse HEAD` after the exercise |
| Commands | The exact commands run, with `<placeholder>` values replaced |
| Health output | The full `/api/health` JSON body, HTTP status, readiness wait, and the retry budget used |
| Backup and restore | Backup directory, manifest `sha256`, and restore result when used |
| Result | Pass or fail |
| Errors | The exact error text for any failed step, with secrets removed |
| Reviewer | The person who checked the record; unassigned until then |

A missing observation is not a pass. Record it as not observed.

## Backup and restore

Database backup and restore are documented in
[docs/OPERATOR_BACKUP_RESTORE.md](OPERATOR_BACKUP_RESTORE.md). Read it before running either
command. `npm run db:backup` reads only `DATABASE_URL` and needs no secrets; pass
`--source <configured-db-path>` when that variable is not set. `npm run db:restore` also reads only
`DATABASE_URL`, but it derives its protected data tree from that path: a `--target` inside the tree
must equal the configured database path, while a target outside the tree is allowed. Set
`DATABASE_URL` to `<configured-db-path>`, pass `--target <configured-db-path>`, and pass `--force`
when the target exists. Run both commands from `<app-dir>` or use absolute paths: relative
`DATABASE_URL`, `--source`, `--out`, and `--target` values resolve against the shell's current
directory. A backup written inside the data tree must be under `<dataTree>/backups/`,
where `<dataTree>` holds the source database. Its limit applies here:

- It covers the single SQLite database only.
- It does not cover `data/repos/`, `data/workspaces/`, `data/artifacts/`, `data/definitions/`, the
  demo secret files, `FACTORY_SECRET_KEY`, `SESSION_SECRET`, or any provider credential.
- A database backup without `FACTORY_SECRET_KEY` cannot decrypt stored agent secrets. Back the key
  up through the deployment's secret store.
- A backup on the same disk is not disaster recovery. Copy it off the host and protect it; it
  contains every row the database holds.
- No host restore and no off-host copy has been recorded, so PR-09 stays Unverified.

## Logs and access

The server logs through Fastify/Pino to its standard output. The repository defines no log file,
rotation, or aggregation; the service supervisor or the host's log collection owns capture and
retention. Record where the supervisor sends stdout when the host is selected.

The repository default bind is `127.0.0.1`. Widening `HOST`, adding a reverse proxy, or changing
firewall rules is a separate private-network decision (PR-08) and is not part of this runbook.

## Known limitations

- No deployment host and no service supervisor are selected. `<service-manager>` and
  `<service-name>` cannot be replaced until the Founder approves both.
- No restart, upgrade, or rollback has been run on a host. PR-10 remains Partial.
- Migrations are apply-only. There is no `down` command; roll back the schema by restoring the
  database backup taken before the upgrade.
- `/api/health` reports the database probe and the worker and scheduler loop states. A host has not
  been observed running it, so the values are expected, not measured.
- The rollback trigger and the recovery owner are not assigned. Escalate a failed upgrade or
  rollback to the release owner and record the decision; do not mark PR-10 Verified without the
  host exercise and a named reviewer.
