# Operator backup and restore (SQLite only)

`npm run db:backup` and `npm run db:restore` copy and replace the SQLite database with the
SQLite backup API, a manifest, an integrity check, and an atomic rename. They are local tools:
they do not start a server, touch a host service, or read credentials.

**PR-09 stays Unverified.** This tool is the codeable prerequisite. A backup that has not been
restored on the approved target host, with an `/api/health` smoke test, is not release evidence.

## What is and is not included

Included: the single SQLite file named by `DATABASE_URL` (`data/factory.db` by default).

Not included:

- `data/repos/`, `data/workspaces/`, `data/artifacts/`, `data/definitions/`
- the demo secret files `data/demo-session-secret` and `data/demo-factory-secret`
- `FACTORY_SECRET_KEY`, `SESSION_SECRET`, and any provider credential
- anything else on the host

A database backup without `FACTORY_SECRET_KEY` cannot decrypt stored agent secrets. Back those
up separately, through the deployment's own secret store, not with this tool.

## Back up

```bash
npm run db:backup -- --source ./data/factory.db --out ./data/backups/2026-12-12
```

`--source` defaults to `DATABASE_URL`. `--out` is required and must be a new directory; the
command refuses an existing directory unless `--force` is passed.

The command:

1. copies the database with `better-sqlite3` `db.backup()`, which includes WAL content
   consistently — this is not a raw file copy;
2. writes the copy to a temporary directory, runs `PRAGMA integrity_check`, and only then
   renames the directory into place;
3. writes `manifest.json` with `backupFile`, `sha256`, `bytes`, `userVersion`, `createdAt`,
   `sourcePath`, and `toolVersion`. The manifest contains no database rows and no secrets.

The backup directory holds exactly the database file and `manifest.json`.

A backup on the same disk as the database is not disaster recovery. Copy the backup directory to
a separate host or volume, and protect it: it contains every row the database holds.

## Restore

Stop the server before restoring. The tool cannot detect a running server, and a live process
would keep writing while the file is replaced.

```bash
npm run db:restore -- --backup ./data/backups/2026-12-12 --target ./data/factory.db
```

`--target` is required: restore is destructive and never defaults to the configured database.
The command verifies the manifest size and SHA-256, integrity-checks the backup bytes, and only
then replaces the target. It refuses a non-empty target unless `--force` is passed. The verified
bytes are written beside the target and renamed into place, so a failed check leaves the previous
database intact, and a successful replace removes stale `-wal` and `-shm` files from the old
database.

Then do the next step yourself:

```bash
npm start
curl -fsS http://localhost:3000/api/health
```

`GET /api/health` must return `200` with `"status":"ok"`. In development the API listens on
`http://localhost:3001` instead.

## Tests

```bash
npx vitest run tests/unit/db-backup.test.ts
```

The suite uses temporary directories only and covers the round trip, a SHA-256 mismatch, an
integrity-check failure, the `--force` refusals, and a manifest with no database contents or
environment values.

## Limits

- Database only. Repositories, worktrees, artifacts, definitions, and secret files are not
  backed up or restored.
- No host restore, no `/api/health` smoke test, and no off-host copy has been performed. PR-09
  remains Unverified until the approved host exercise is recorded.
- No automatic restore, no automatic server start, and no scheduling. Run the commands by hand.
- Restoring does not migrate the database. Start the server afterwards; it applies pending
  migrations at boot.
