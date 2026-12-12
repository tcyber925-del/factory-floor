#!/usr/bin/env tsx
import Database from 'better-sqlite3';
import { Command } from 'commander';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export interface BackupManifest {
  toolVersion: string;
  backupFile: string;
  sha256: string;
  bytes: number;
  userVersion: number;
  createdAt: string;
  sourcePath: string;
}

export interface BackupOptions {
  source: string;
  out: string;
  force?: boolean;
  /** Injectable clock so a test can assert the recorded timestamp. */
  now?: Date;
  /** Directories a backup must never replace, such as the live data tree. */
  protectedPaths?: string[];
}

export interface RestoreOptions {
  backup: string;
  target: string;
  force?: boolean;
}

export interface BackupResult {
  backupDir: string;
  backupPath: string;
  manifest: BackupManifest;
}

export interface RestoreResult {
  target: string;
  manifest: BackupManifest;
}

function toolVersion(): string {
  const packageJson = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  ) as { version?: unknown };
  return typeof packageJson.version === 'string' ? packageJson.version : 'unknown';
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function removeSidecars(path: string): void {
  rmSync(`${path}-wal`, { force: true });
  rmSync(`${path}-shm`, { force: true });
}

function hasBytes(path: string): boolean {
  try {
    return statSync(path).size > 0;
  } catch {
    return false;
  }
}

/** The default `DATABASE_URL` path, without the full runtime-config validation. */
export function defaultDatabasePath(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.DATABASE_URL?.trim();
  const url = raw && raw !== '' ? raw : 'file:./data/factory.db';
  return url.replace(/^file:/, '') || './data/factory.db';
}

function resolveDataDir(dbPath: string): string {
  if (dbPath === ':memory:') return resolve('./data');
  const dir = dirname(dbPath);
  return dir === '.' ? resolve('./data') : resolve(dir);
}

function canonicalPath(path: string): string {
  const resolved = resolve(path);
  try {
    return realpathSync(resolved);
  } catch {
    const parent = dirname(resolved);
    try {
      return join(realpathSync(parent), basename(resolved));
    } catch {
      return resolved;
    }
  }
}

function containsPath(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * `--force` replaces the output directory, so a mistyped path must fail before
 * anything is renamed or deleted. The output may not contain the source
 * database, and it may not be the live data tree or one of its ancestors.
 */
function assertSafeBackupDestination(
  source: string,
  out: string,
  protectedPaths: string[],
): void {
  const sourcePath = canonicalPath(source);
  const outPath = canonicalPath(out);
  if (containsPath(outPath, sourcePath)) {
    throw new Error(
      `refusing to use a backup directory that contains the source database: ${out}`,
    );
  }
  for (const protectedPath of protectedPaths) {
    if (containsPath(outPath, canonicalPath(protectedPath))) {
      throw new Error(
        `refusing to use the live data directory or one of its ancestors as a backup destination: ${out}`,
      );
    }
  }
}

/**
 * Opens the database read-only and returns its `user_version`. A file that
 * cannot be opened or that fails `PRAGMA integrity_check` is rejected: a
 * backup that will not open is not a backup.
 */
function assertIntegrity(path: string): number {
  let sqlite: Database.Database | undefined;
  try {
    sqlite = new Database(path, { readonly: true, fileMustExist: true });
    const check = sqlite.pragma('integrity_check', { simple: true });
    if (check !== 'ok') {
      throw new Error(`PRAGMA integrity_check failed: ${String(check)}`);
    }
    return Number(sqlite.pragma('user_version', { simple: true }));
  } catch (error) {
    const message = (error as Error).message;
    if (message.startsWith('PRAGMA integrity_check failed')) throw error;
    throw new Error(`PRAGMA integrity_check failed: ${message}`);
  } finally {
    sqlite?.close();
    removeSidecars(path);
  }
}

const ManifestSchema = z.object({
  toolVersion: z.string(),
  backupFile: z.string().min(1).refine((value) => basename(value) === value, {
    message: 'must be a plain file name',
  }),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().nonnegative(),
  userVersion: z.number().int(),
  createdAt: z.string(),
  sourcePath: z.string(),
});

function parseManifest(text: string): BackupManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('manifest.json is not valid JSON');
  }
  const parsed = ManifestSchema.safeParse(raw);
  if (!parsed.success) throw new Error('manifest.json is missing required fields');
  return parsed.data;
}

/**
 * Copies a live SQLite database with the SQLite backup API, so a WAL file is
 * included consistently instead of copying the main file alone. The copy is
 * integrity-checked before the backup directory is moved into place.
 */
export async function backupDatabase(options: BackupOptions): Promise<BackupResult> {
  if (options.source === ':memory:') throw new Error('cannot back up an in-memory database');
  const source = resolve(options.source);
  const out = resolve(options.out);

  if (!existsSync(source)) throw new Error(`source database not found: ${source}`);
  if (!statSync(source).isFile()) throw new Error(`source database is not a file: ${source}`);
  assertSafeBackupDestination(source, out, options.protectedPaths ?? []);
  if (existsSync(out) && !options.force) {
    throw new Error(`backup directory already exists: ${out} (pass --force to replace it)`);
  }

  const sourceMode = statSync(source).mode & 0o777;

  const parent = dirname(out);
  mkdirSync(parent, { recursive: true });
  const tempDir = mkdtempSync(join(parent, `.${basename(out)}.tmp-`));
  const backupFile = basename(source);
  const tempBackup = join(tempDir, backupFile);

  try {
    const sourceDb = new Database(source, { readonly: true, fileMustExist: true });
    try {
      await sourceDb.backup(tempBackup);
    } finally {
      sourceDb.close();
    }
    removeSidecars(tempBackup);
    chmodSync(tempBackup, sourceMode);

    const userVersion = assertIntegrity(tempBackup);
    const bytes = readFileSync(tempBackup);
    const manifest: BackupManifest = {
      toolVersion: toolVersion(),
      backupFile,
      sha256: sha256(bytes),
      bytes: bytes.byteLength,
      userVersion,
      createdAt: (options.now ?? new Date()).toISOString(),
      sourcePath: source,
    };
    writeFileSync(join(tempDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

    if (existsSync(out)) {
      const previous = `${out}.old-${process.pid}-${Date.now()}`;
      renameSync(out, previous);
      try {
        renameSync(tempDir, out);
      } catch (error) {
        renameSync(previous, out);
        throw error;
      }
      rmSync(previous, { recursive: true, force: true });
    } else {
      renameSync(tempDir, out);
    }

    return { backupDir: out, backupPath: join(out, backupFile), manifest };
  } catch (error) {
    rmSync(tempDir, { recursive: true, force: true });
    throw error;
  }
}

interface RetiredSidecar {
  retired: string;
  original: string;
}

function restoreRetiredSidecars(retired: RetiredSidecar[]): void {
  for (const entry of retired) {
    if (existsSync(entry.retired)) renameSync(entry.retired, entry.original);
  }
}

/**
 * Checkpoints the database being replaced so its main file is complete before
 * its sidecars are moved away. A target that is not a readable database has no
 * recoverable WAL, so its sidecars can be discarded.
 */
function checkpointForReplace(path: string): void {
  if (!hasBytes(path)) return;
  let sqlite: Database.Database | undefined;
  try {
    sqlite = new Database(path);
    sqlite.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    // Not a database; there is no WAL state worth keeping.
  } finally {
    sqlite?.close();
  }
}

/**
 * Moves old `-wal`/`-shm` files aside before the new database is renamed into
 * place, so a crash between the two cannot leave a stale WAL beside the new
 * database for the next open to replay.
 */
function retireSidecars(path: string): RetiredSidecar[] {
  const retired: RetiredSidecar[] = [];
  try {
    for (const suffix of ['-wal', '-shm']) {
      const original = `${path}${suffix}`;
      if (!existsSync(original)) continue;
      const moved = `${original}.old-${process.pid}-${randomBytes(4).toString('hex')}`;
      renameSync(original, moved);
      retired.push({ retired: moved, original });
    }
  } catch (error) {
    restoreRetiredSidecars(retired);
    throw error;
  }
  return retired;
}

/**
 * Verifies the manifest SHA-256 and integrity-checks the backup before it
 * touches the target. The verified bytes are written beside the target and
 * renamed into place, so a failed restore leaves the previous database intact.
 */
export function restoreDatabase(options: RestoreOptions): RestoreResult {
  if (options.target === ':memory:') throw new Error('cannot restore to an in-memory database');
  const target = resolve(options.target);
  const backupDir = resolve(options.backup);
  const manifestPath = join(backupDir, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error(`no manifest.json in backup: ${backupDir}`);
  const manifest = parseManifest(readFileSync(manifestPath, 'utf8'));

  const backupPath = join(backupDir, manifest.backupFile);
  if (!existsSync(backupPath)) throw new Error(`backup file missing: ${backupPath}`);
  const bytes = readFileSync(backupPath);
  if (bytes.byteLength !== manifest.bytes) {
    throw new Error(
      `backup size ${bytes.byteLength} does not match manifest ${manifest.bytes}; refusing to restore`,
    );
  }
  const digest = sha256(bytes);
  if (digest !== manifest.sha256) {
    throw new Error(
      `backup SHA-256 ${digest} does not match manifest ${manifest.sha256}; refusing to restore`,
    );
  }

  const backupMode = statSync(backupPath).mode & 0o777;
  if (existsSync(target) && statSync(target).isDirectory()) {
    throw new Error(`restore target is a directory: ${target}`);
  }
  const occupied =
    hasBytes(target) || hasBytes(`${target}-wal`) || hasBytes(`${target}-shm`);
  if (occupied && !options.force) {
    throw new Error(`restore target is not empty: ${target} (pass --force to replace it)`);
  }

  const parent = dirname(target);
  mkdirSync(parent, { recursive: true });
  const temp = join(parent, `.${basename(target)}.restore-${process.pid}-${randomBytes(4).toString('hex')}`);

  try {
    writeFileSync(temp, bytes, { mode: backupMode });
    chmodSync(temp, backupMode);
    const userVersion = assertIntegrity(temp);
    if (userVersion !== manifest.userVersion) {
      throw new Error(
        `backup user_version ${userVersion} does not match manifest ${manifest.userVersion}`,
      );
    }
    checkpointForReplace(target);
    const retired = retireSidecars(target);
    try {
      renameSync(temp, target);
    } catch (error) {
      restoreRetiredSidecars(retired);
      throw error;
    }
    for (const entry of retired) rmSync(entry.retired, { force: true });
  } finally {
    rmSync(temp, { force: true });
    removeSidecars(temp);
  }

  return { target, manifest };
}

function printNextStep(): void {
  console.log(
    'Next: start the server with `npm start` and check that GET /api/health returns 200 ok.',
  );
}

async function main(argv: string[]): Promise<number> {
  const program = new Command();
  program
    .name('db-backup')
    .description('Back up and restore the Factory Floor SQLite database (database only).')
    .showHelpAfterError();

  program
    .command('backup')
    .description('Copy the database with the SQLite backup API and write a manifest.')
    .option('--source <path>', 'source SQLite database (defaults to DATABASE_URL)')
    .requiredOption('--out <dir>', 'new backup directory')
    .option('--force', 'replace an existing backup directory')
    .action(async (options: { source?: string; out: string; force?: boolean }) => {
      const configuredDb = defaultDatabasePath();
      const source = options.source ?? configuredDb;
      const result = await backupDatabase({
        source,
        out: options.out,
        force: options.force,
        protectedPaths: [resolveDataDir(configuredDb)],
      });
      console.log(`Backed up ${result.manifest.sourcePath} to ${result.backupPath}`);
      console.log(
        `SHA-256 ${result.manifest.sha256} (${result.manifest.bytes} bytes, user_version ${result.manifest.userVersion})`,
      );
    });

  program
    .command('restore')
    .description('Verify a backup, then atomically replace the target database with it.')
    .requiredOption('--backup <dir>', 'backup directory containing manifest.json')
    .requiredOption('--target <path>', 'SQLite database to replace')
    .option('--force', 'replace a non-empty target')
    .action(async (options: { backup: string; target: string; force?: boolean }) => {
      const result = await restoreDatabase(options);
      console.log(`Restored ${result.manifest.backupFile} to ${result.target}`);
      printNextStep();
    });

  await program.parseAsync(argv, { from: 'user' });
  return 0;
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  try {
    loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`db-backup: ${(error as Error).message}\n`);
      process.exitCode = 1;
    },
  );
}
