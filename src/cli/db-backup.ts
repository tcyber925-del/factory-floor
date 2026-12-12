#!/usr/bin/env tsx
import Database from 'better-sqlite3';
import { Command } from 'commander';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const BACKUP_FILE = 'factory.db';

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
  /** Directories a restore must not write into, such as the live data tree. */
  protectedPaths?: string[];
  /** The one path inside a protected tree that a restore may replace. */
  allowedTarget?: string;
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

function sha256File(path: string): string {
  const hash = createHash('sha256');
  const fd = openSync(path, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytesRead: number;
    while ((bytesRead = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

function removeSidecars(path: string): void {
  rmSync(`${path}-wal`, { force: true });
  rmSync(`${path}-shm`, { force: true });
  rmSync(`${path}-journal`, { force: true });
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
  const suffix: string[] = [];
  let current = resolved;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    suffix.unshift(basename(current));
    current = parent;
  }
  try {
    return join(realpathSync(current), ...suffix);
  } catch {
    return resolved;
  }
}

function containsPath(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function dataTreesFor(source: string, protectedPaths: string[]): string[] {
  const trees = [dirname(canonicalPath(source))];
  for (const protectedPath of protectedPaths) trees.push(canonicalPath(protectedPath));
  return [...new Set(trees)];
}

/**
 * `--force` replaces the output directory, so a mistyped path must fail before
 * anything is renamed or deleted. The output may not contain the source
 * database, may not be a data tree or its ancestor, and may only sit inside a
 * data tree under that tree's dedicated `backups` directory.
 */
function assertSafeBackupDestination(
  source: string,
  out: string,
  dataTrees: string[],
): void {
  const sourcePath = canonicalPath(source);
  const outPath = canonicalPath(out);
  if (containsPath(outPath, sourcePath)) {
    throw new Error(
      `refusing to use a backup directory that contains the source database: ${out}`,
    );
  }
  for (const dataTree of dataTrees) {
    if (containsPath(outPath, dataTree)) {
      throw new Error(
        `refusing to use the live data directory or one of its ancestors as a backup destination: ${out}`,
      );
    }
  }
  const insideTrees = dataTrees.filter((dataTree) => containsPath(dataTree, outPath));
  if (insideTrees.length > 0) {
    const allowed = insideTrees.some((dataTree) => {
      const backupsDir = join(dataTree, 'backups');
      return outPath !== backupsDir && containsPath(backupsDir, outPath);
    });
    if (!allowed) {
      const backupsDirs = insideTrees.map((dataTree) => join(dataTree, 'backups')).join(' or ');
      throw new Error(
        `refusing to use a directory inside the live data tree unless it is under ${backupsDirs}: ${out}`,
      );
    }
  }
}

/**
 * Replacing a directory outside the data tree is only allowed when it is an
 * intact backup this tool can restore, so a typo cannot recursively delete an
 * unrelated directory.
 */
function assertSafeRestoreTarget(
  target: string,
  protectedPaths: string[],
  allowedTarget?: string,
): void {
  if (protectedPaths.length === 0) return;
  const targetPath = canonicalPath(target);
  const allowedPath = allowedTarget ? canonicalPath(allowedTarget) : undefined;
  for (const protectedPath of protectedPaths) {
    const tree = canonicalPath(protectedPath);
    if (containsPath(tree, targetPath) && targetPath !== allowedPath) {
      throw new Error(
        `refusing to restore inside the protected data tree except ${allowedTarget ?? 'the configured database'}: ${target}`,
      );
    }
  }
}

function assertReplaceableBackup(out: string): void {
  const refuse = (reason: string): never => {
    throw new Error(`refusing to replace ${out}: not a backup produced by this tool (${reason})`);
  };
  const manifestPath = join(out, 'manifest.json');
  if (!existsSync(manifestPath)) refuse('manifest.json is missing');
  const manifest = (() => {
    try {
      return parseManifest(readFileSync(manifestPath, 'utf8'));
    } catch (error) {
      return refuse((error as Error).message);
    }
  })();
  if (manifest.backupFile !== BACKUP_FILE) refuse(`manifest does not name ${BACKUP_FILE}`);
  const backupPath = join(out, manifest.backupFile);
  if (!existsSync(backupPath) || !statSync(backupPath).isFile()) {
    refuse(`${manifest.backupFile} is missing`);
  }
  if (statSync(backupPath).size !== manifest.bytes) {
    refuse('backup size does not match its manifest');
  }
  if (sha256File(backupPath) !== manifest.sha256) {
    refuse('backup SHA-256 does not match its manifest');
  }
}

function syncFile(path: string): void {
  const fd = openSync(path, 'r');
  try {
    try {
      fsyncSync(fd);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EINVAL' && code !== 'ENOTSUP' && code !== 'EISDIR' && code !== 'EPERM') {
        throw error;
      }
    }
  } finally {
    closeSync(fd);
  }
}

function syncDirectory(path: string): void {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    fsyncSync(fd);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EINVAL' && code !== 'ENOTSUP' && code !== 'EISDIR' && code !== 'EPERM') {
      throw error;
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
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
  backupFile: z.literal(BACKUP_FILE),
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
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'manifest'}: ${issue.message}`)
      .join('; ');
    throw new Error(`manifest.json is invalid: ${detail}`);
  }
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
  const dataTrees = dataTreesFor(source, options.protectedPaths ?? []);
  assertSafeBackupDestination(source, out, dataTrees);

  const outExists = existsSync(out);
  if (outExists && !options.force) {
    throw new Error(`backup directory already exists: ${out} (pass --force to replace it)`);
  }
  if (outExists) {
    if (!statSync(out).isDirectory()) {
      throw new Error(`backup destination is not a directory: ${out}`);
    }
    assertReplaceableBackup(out);
  }

  const sourceMode = statSync(source).mode & 0o600;

  const parent = dirname(out);
  mkdirSync(parent, { recursive: true });
  const tempDir = mkdtempSync(join(parent, `.${basename(out)}.tmp-`));
  const tempBackup = join(tempDir, BACKUP_FILE);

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
    const manifest: BackupManifest = {
      toolVersion: toolVersion(),
      backupFile: BACKUP_FILE,
      sha256: sha256File(tempBackup),
      bytes: statSync(tempBackup).size,
      userVersion,
      createdAt: (options.now ?? new Date()).toISOString(),
      sourcePath: source,
    };
    const tempManifest = join(tempDir, 'manifest.json');
    writeFileSync(tempManifest, `${JSON.stringify(manifest, null, 2)}\n`);
    syncFile(tempBackup);
    syncFile(tempManifest);
    syncDirectory(tempDir);

    if (outExists) {
      const previous = `${out}.old-${process.pid}-${Date.now()}`;
      renameSync(out, previous);
      try {
        renameSync(tempDir, out);
      } catch (error) {
        renameSync(previous, out);
        throw error;
      }
      syncDirectory(parent);
      rmSync(previous, { recursive: true, force: true });
      syncDirectory(parent);
    } else {
      renameSync(tempDir, out);
      syncDirectory(parent);
    }

    return { backupDir: out, backupPath: join(out, BACKUP_FILE), manifest };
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
 * its sidecars are moved away. A target that is not a database has no
 * recoverable WAL, so its sidecars can be discarded. A busy checkpoint fails
 * the restore: a live writer would otherwise lose committed transactions.
 */
function checkpointForReplace(path: string): void {
  if (!hasBytes(path)) return;
  let sqlite: Database.Database | undefined;
  try {
    sqlite = new Database(path, { timeout: 1000 });
    const result = sqlite.pragma('wal_checkpoint(TRUNCATE)') as
      | Array<{ busy?: number }>
      | { busy?: number };
    const busy = Array.isArray(result) ? Number(result[0]?.busy ?? 0) : Number(result.busy ?? 0);
    if (busy > 0) {
      throw new Error(
        `cannot checkpoint ${path}: database is busy; stop the server before restoring`,
      );
    }
  } finally {
    sqlite?.close();
  }
}

function removeOrphanedSidecars(path: string): void {
  const dir = dirname(path);
  const prefix = `${basename(path)}-`;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (
      entry.startsWith(`${prefix}wal.old-`) ||
      entry.startsWith(`${prefix}shm.old-`) ||
      entry.startsWith(`${prefix}journal.old-`)
    ) {
      rmSync(join(dir, entry), { force: true });
    }
  }
}

function assertExistingDatabase(path: string): void {
  try {
    const sqlite = new Database(path, { readonly: true, fileMustExist: true });
    try {
      sqlite.pragma('schema_version', { simple: true });
    } finally {
      sqlite.close();
    }
    return;
  } catch (error) {
    if ((error as { code?: string }).code === 'SQLITE_NOTADB') {
      throw new Error(`restore target is not a SQLite database: ${path}`);
    }
  }

  // A crash-left WAL needs recovery, which a read-only connection cannot do.
  const sqlite = new Database(path);
  try {
    sqlite.pragma('schema_version', { simple: true });
  } catch (error) {
    if ((error as { code?: string }).code === 'SQLITE_NOTADB') {
      throw new Error(`restore target is not a SQLite database: ${path}`);
    }
    throw error;
  } finally {
    sqlite.close();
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
    for (const suffix of ['-wal', '-shm', '-journal']) {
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
  const targetStat = (() => {
    try {
      return lstatSync(options.target);
    } catch {
      return undefined;
    }
  })();
  if (targetStat?.isSymbolicLink()) {
    throw new Error(`restore target must not be a symlink: ${options.target}`);
  }
  const target = canonicalPath(options.target);
  assertSafeRestoreTarget(target, options.protectedPaths ?? [], options.allowedTarget);
  const backupDir = resolve(options.backup);
  const manifestPath = join(backupDir, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error(`no manifest.json in backup: ${backupDir}`);
  const manifest = parseManifest(readFileSync(manifestPath, 'utf8'));

  const backupPath = join(backupDir, manifest.backupFile);
  if (!existsSync(backupPath) || !statSync(backupPath).isFile()) {
    throw new Error(`backup file missing: ${backupPath}`);
  }

  if (existsSync(target) && statSync(target).isDirectory()) {
    throw new Error(`restore target is a directory: ${target}`);
  }
  const occupied =
    hasBytes(target) ||
    hasBytes(`${target}-wal`) ||
    hasBytes(`${target}-shm`) ||
    hasBytes(`${target}-journal`);
  if (occupied && !options.force) {
    throw new Error(`restore target is not empty: ${target} (pass --force to replace it)`);
  }
  if (occupied && hasBytes(target)) assertExistingDatabase(target);

  const parent = dirname(target);
  mkdirSync(parent, { recursive: true });
  const temp = join(
    parent,
    `.${basename(target)}.restore-${process.pid}-${randomBytes(4).toString('hex')}`,
  );

  try {
    copyFileSync(backupPath, temp);
    chmodSync(temp, 0o600);
    const size = statSync(temp).size;
    if (size !== manifest.bytes) {
      throw new Error(
        `backup size ${size} does not match manifest ${manifest.bytes}; refusing to restore`,
      );
    }
    const digest = sha256File(temp);
    if (digest !== manifest.sha256) {
      throw new Error(
        `backup SHA-256 ${digest} does not match manifest ${manifest.sha256}; refusing to restore`,
      );
    }
    const userVersion = assertIntegrity(temp);
    if (userVersion !== manifest.userVersion) {
      throw new Error(
        `backup user_version ${userVersion} does not match manifest ${manifest.userVersion}`,
      );
    }
    syncFile(temp);
    syncDirectory(parent);
    removeOrphanedSidecars(target);
    checkpointForReplace(target);
    const retired = retireSidecars(target);
    try {
      renameSync(temp, target);
    } catch (error) {
      restoreRetiredSidecars(retired);
      throw error;
    }
    syncDirectory(parent);
    for (const entry of retired) rmSync(entry.retired, { force: true });
    syncDirectory(parent);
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

export async function main(argv: string[]): Promise<number> {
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
      const configuredDb = defaultDatabasePath();
      const result = await restoreDatabase({
        ...options,
        protectedPaths: [resolveDataDir(configuredDb)],
        allowedTarget: configuredDb,
      });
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
