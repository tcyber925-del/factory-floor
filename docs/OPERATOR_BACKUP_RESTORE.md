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

`--source` defaults to `DATABASE_URL`, read directly; the command does not require
`SESSION_SECRET` or `FACTORY_SECRET_KEY`. `--out` is required and must be a new directory; the
command refuses an existing directory unless `--force` is passed.

`--force` replaces the output directory, so the command refuses an output that contains the
source database (including the source directory or any ancestor) and refuses the live data
directory or any ancestor of it. The protected data tree is the directory that holds the source
database, so an explicit `--source` protects its own tree, not just the default `data/` tree.

Inside a data tree, `--out` must be under that tree's `backups` directory, for example
`<dataTree>/backups/2026-12-12`. The `backups` directory itself and every other path inside the
tree, such as `--out ./data/repos --force`, are refused. A source tree nested inside another
protected tree may use its own `backups` directory. An existing `--out`, inside or outside the
tree, is only replaced with `--force` when it holds a valid `manifest.json` and matching
`factory.db` from this tool; an unrelated directory is refused before anything is renamed or
deleted.

The command:

1. copies the database with `better-sqlite3` `db.backup()`, which includes WAL content
   consistently — this is not a raw file copy;
2. writes the copy to a temporary directory, runs `PRAGMA integrity_check`, and only then
   renames the directory into place;
3. writes the database as `factory.db`, regardless of the source file name, and writes
   `manifest.json` with `backupFile`, `sha256`, `bytes`, `userVersion`, `createdAt`,
   `sourcePath`, and `toolVersion`. The manifest contains no database rows and no secrets;
4. hashes the backup as a stream, so it does not load the whole database into memory;
5. caps the backup file mode at `0600` and never makes it more permissive than the source;
6. fsyncs the database, the manifest, and the directory before the rename, and fsyncs the
   parent directory after it.

The backup directory holds exactly `factory.db` and `manifest.json`.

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
then replaces the target. It refuses a non-empty target unless `--force` is passed. Even with
`--force`, an existing target must open as a SQLite database; a JSON file, a header-only file, or
a truncated copy is refused. A symlinked target is refused, and the CLI also refuses a target
inside the configured data directory except the configured database path, so `data/repos/...`
cannot be replaced. The backup is copied beside the target and verified there, the file is forced
to `0600` so the server can write it, and it is fsynced before the rename. A failed check leaves
the previous database intact.

Before the swap, the old database is checkpointed and its `-wal`, `-shm`, and `-journal` files are
moved aside. If the checkpoint reports busy, the restore fails and leaves the old database in
place; stop the server and retry. A crash cannot leave a stale sidecar beside the restored file.
Orphaned `*.old-*` sidecars from an earlier crash are removed at the start of the next restore,
and the retired sidecars are deleted after a successful swap.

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

The suite uses temporary directories only and covers the round trip, a live WAL database with an
open writer, a SHA-256 mismatch, an integrity-check failure, the `--force` refusals (source and
data-tree guards, unrelated directories, intact backups, non-database and header-only targets,
in-tree non-backup directories, `..name` components), an explicit `--source` in another tree,
nested and symlinked data trees, a symlinked restore target, a restore target inside the
protected tree, a busy checkpoint, `:memory:` refusal in the target working directory, mode
capping and forced owner write, stale and orphaned `-wal`/`-shm`/`-journal` sidecars, the fixed
`factory.db` name, the commander actions, manifest diagnostics, and a manifest with no database
contents or environment values.

## Limits

- Database only. Repositories, worktrees, artifacts, definitions, and secret files are not
  backed up or restored.
- `:memory:` is refused for both source and target; this tool backs up files.
- A backup written inside a data tree must be under that tree's `backups` directory. Backups
  elsewhere are allowed, but an existing destination must be a valid backup from this tool
  before `--force` replaces it.
- A restore target must be absent, empty, or an existing SQLite database. Non-database files and
  symlinks are refused even with `--force`. Inside the configured data directory, only the
  configured database path may be replaced. Outside that tree, `--force` can replace any SQLite
  database, so check the target path before running it.
- A crash during backup or restore can leave a `.tmp-*` directory or `.restore-*` file beside the
  destination. It is inert; remove it by hand after checking the path.
- No host restore, no `/api/health` smoke test, and no off-host copy has been performed. PR-09
  remains Unverified until the approved host exercise is recorded.
- No automatic restore, no automatic server start, and no scheduling. Run the commands by hand.
- Restoring does not migrate the database. Start the server afterwards; it applies pending
  migrations at boot.
