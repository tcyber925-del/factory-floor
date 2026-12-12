import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  backupDatabase,
  defaultDatabasePath,
  main,
  restoreDatabase,
  type BackupManifest,
} from '../../src/cli/db-backup';
import { createDb } from '../../src/db/client';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'factory-db-backup-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeSource(path: string, body = 'kept row'): string {
  const { sqlite } = createDb(path);
  try {
    sqlite.exec('create table notes (id integer primary key, body text not null)');
    sqlite.prepare('insert into notes (body) values (?)').run(body);
    sqlite.pragma('user_version = 7');
  } finally {
    sqlite.close();
  }
  return path;
}

function makeSource(dir: string, body = 'kept row'): string {
  return writeSource(join(dir, 'source.db'), body);
}

function readBody(path: string): string {
  const sqlite = new Database(path, { readonly: true });
  try {
    const row = sqlite.prepare('select body from notes').get() as { body: string };
    return row.body;
  } finally {
    sqlite.close();
  }
}

function readManifest(backupDir: string): BackupManifest {
  return JSON.parse(readFileSync(join(backupDir, 'manifest.json'), 'utf8')) as BackupManifest;
}

describe('db backup and restore', () => {
  it('round-trips a database with a row into a fresh directory', async () => {
    const dir = tempDir();
    const source = makeSource(dir);
    const backupDir = join(dir, 'backups', 'one');

    const backup = await backupDatabase({
      source,
      out: backupDir,
      now: new Date('2026-12-12T00:00:00.000Z'),
    });

    expect(backup.manifest.backupFile).toBe('factory.db');
    expect(backup.manifest.sourcePath).toBe(source);
    expect(backup.manifest.createdAt).toBe('2026-12-12T00:00:00.000Z');
    expect(backup.manifest.userVersion).toBe(7);
    expect(backup.manifest.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(backup.manifest.bytes).toBe(statSync(backup.backupPath).size);
    expect(readdirSync(backupDir).sort()).toEqual(['factory.db', 'manifest.json']);
    expect(readManifest(backupDir)).toEqual(backup.manifest);

    const target = join(dir, 'restored', 'factory.db');
    const restored = restoreDatabase({ backup: backupDir, target });

    expect(restored.target).toBe(target);
    expect(existsSync(target)).toBe(true);
    expect(readBody(target)).toBe('kept row');
  });

  it('rejects a backup whose bytes no longer match the manifest SHA-256', async () => {
    const dir = tempDir();
    const source = makeSource(dir);
    const backupDir = join(dir, 'backups', 'one');
    const backup = await backupDatabase({ source, out: backupDir });

    const bytes = readFileSync(backup.backupPath);
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
    writeFileSync(backup.backupPath, bytes);

    const target = join(dir, 'restore', 'factory.db');
    expect(() => restoreDatabase({ backup: backupDir, target })).toThrow(/SHA-256/);
    expect(existsSync(target)).toBe(false);
  });

  it('rejects a backup that fails PRAGMA integrity_check even when the hash matches', async () => {
    const dir = tempDir();
    const source = makeSource(dir);
    const backupDir = join(dir, 'backups', 'one');
    const backup = await backupDatabase({ source, out: backupDir });

    truncateSync(backup.backupPath, 100);
    const bytes = readFileSync(backup.backupPath);
    const manifest = readManifest(backupDir);
    writeFileSync(
      join(backupDir, 'manifest.json'),
      `${JSON.stringify(
        {
          ...manifest,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          bytes: bytes.byteLength,
        },
        null,
        2,
      )}\n`,
    );

    const target = join(dir, 'restore', 'factory.db');
    expect(() => restoreDatabase({ backup: backupDir, target })).toThrow(/integrity_check/);
    expect(existsSync(target)).toBe(false);
  });

  it('refuses to overwrite an existing backup directory without --force', async () => {
    const dir = tempDir();
    const source = makeSource(dir);
    const backupDir = join(dir, 'backups', 'one');
    await backupDatabase({ source, out: backupDir });

    await expect(backupDatabase({ source, out: backupDir })).rejects.toThrow(/already exists/);
    const replaced = await backupDatabase({ source, out: backupDir, force: true });
    expect(existsSync(replaced.backupPath)).toBe(true);
    expect(readManifest(backupDir).sha256).toBe(replaced.manifest.sha256);
  });

  it('refuses a non-empty restore target without --force', async () => {
    const dir = tempDir();
    const source = makeSource(dir);
    const backupDir = join(dir, 'backups', 'one');
    await backupDatabase({ source, out: backupDir });

    const target = join(dir, 'live', 'factory.db');
    mkdirSync(dirname(target), { recursive: true });
    const { sqlite } = createDb(target);
    sqlite.exec('create table old_data (id integer primary key)');
    sqlite.prepare('insert into old_data (id) values (1)').run();
    sqlite.close();

    expect(() => restoreDatabase({ backup: backupDir, target })).toThrow(/not empty/);

    restoreDatabase({ backup: backupDir, target, force: true });
    expect(readBody(target)).toBe('kept row');
  });

  it('writes a manifest without database contents, secret values, or environment values', async () => {
    const dir = tempDir();
    const rowSecret = 'row-secret-9f83';
    const envSecret = 'env-secret-7c21';
    const source = makeSource(dir, rowSecret);
    const backupDir = join(dir, 'backups', 'one');

    const previous = process.env.FACTORY_SECRET_KEY;
    process.env.FACTORY_SECRET_KEY = envSecret;
    try {
      await backupDatabase({ source, out: backupDir });
    } finally {
      if (previous === undefined) delete process.env.FACTORY_SECRET_KEY;
      else process.env.FACTORY_SECRET_KEY = previous;
    }

    const text = readFileSync(join(backupDir, 'manifest.json'), 'utf8');
    expect(Object.keys(JSON.parse(text) as Record<string, unknown>).sort()).toEqual([
      'backupFile',
      'bytes',
      'createdAt',
      'sha256',
      'sourcePath',
      'toolVersion',
      'userVersion',
    ]);
    expect(text).not.toContain(rowSecret);
    expect(text).not.toContain(envSecret);
    expect(text).not.toContain('create table');
    expect(text).not.toContain('notes');
  });

  it('backs up a live WAL database while a writer holds it open', async () => {
    const dir = tempDir();
    const source = join(dir, 'live.db');
    const backupDir = join(dir, 'backups', 'one');
    const { sqlite } = createDb(source);
    sqlite.exec('create table notes (id integer primary key, body text not null)');
    sqlite.prepare('insert into notes (body) values (?)').run('live wal row');
    try {
      expect(existsSync(`${source}-wal`)).toBe(true);
      const backup = await backupDatabase({ source, out: backupDir });
      expect(backup.manifest.bytes).toBeGreaterThan(0);
    } finally {
      sqlite.close();
    }

    const target = join(dir, 'restored', 'factory.db');
    restoreDatabase({ backup: backupDir, target });
    expect(readBody(target)).toBe('live wal row');
  });

  it('refuses :memory: for backup and restore without creating a literal file', async () => {
    const dir = tempDir();
    const out = join(dir, 'backups', 'one');

    await expect(backupDatabase({ source: ':memory:', out })).rejects.toThrow(/in-memory/);
    expect(existsSync(out)).toBe(false);

    expect(() =>
      restoreDatabase({ backup: join(dir, 'missing'), target: ':memory:' }),
    ).toThrow(/in-memory/);
    expect(existsSync(resolve(':memory:'))).toBe(false);
  });

  it('refuses a --force destination that contains the source database', async () => {
    const base = tempDir();
    const dataDir = join(base, 'data');
    mkdirSync(dataDir);
    const source = makeSource(dataDir);

    await expect(backupDatabase({ source, out: dataDir, force: true })).rejects.toThrow(
      /contains the source database/,
    );
    expect(existsSync(source)).toBe(true);
    expect(readdirSync(dataDir)).toEqual(['source.db']);

    await expect(backupDatabase({ source, out: base, force: true })).rejects.toThrow(
      /contains the source database/,
    );
    expect(existsSync(source)).toBe(true);
    expect(readdirSync(base)).toEqual(['data']);
  });

  it('refuses a --force destination that is the live data tree or an ancestor', async () => {
    const base = tempDir();
    const liveDataDir = join(base, 'live-data');
    mkdirSync(liveDataDir);
    writeFileSync(join(liveDataDir, 'keep.txt'), 'keep');
    const source = makeSource(tempDir());

    await expect(
      backupDatabase({ source, out: liveDataDir, force: true, protectedPaths: [liveDataDir] }),
    ).rejects.toThrow(/live data directory/);
    expect(readFileSync(join(liveDataDir, 'keep.txt'), 'utf8')).toBe('keep');

    await expect(
      backupDatabase({ source, out: base, force: true, protectedPaths: [liveDataDir] }),
    ).rejects.toThrow(/live data directory/);
    expect(readFileSync(join(liveDataDir, 'keep.txt'), 'utf8')).toBe('keep');
    expect(existsSync(source)).toBe(true);
  });

  it('caps the backup and restored database modes at 0600', async () => {
    const dir = tempDir();
    const source = makeSource(dir);
    chmodSync(source, 0o640);
    const backupDir = join(dir, 'backups', 'one');

    const backup = await backupDatabase({ source, out: backupDir });
    expect(statSync(backup.backupPath).mode & 0o777).toBe(0o600);

    const target = join(dir, 'restored.db');
    restoreDatabase({ backup: backupDir, target });
    expect(statSync(target).mode & 0o777).toBe(0o600);
  });

  it('forces owner write on a restored database even when the backup is read-only', async () => {
    const dir = tempDir();
    const source = makeSource(dir);
    chmodSync(source, 0o400);
    const backupDir = join(dir, 'backups', 'one');

    const backup = await backupDatabase({ source, out: backupDir });
    expect(statSync(backup.backupPath).mode & 0o777).toBe(0o400);

    const target = join(dir, 'restored.db');
    restoreDatabase({ backup: backupDir, target });
    expect(statSync(target).mode & 0o777).toBe(0o600);
  });

  it('moves stale sidecars away before replacing the database', async () => {
    const dir = tempDir();
    const source = makeSource(dir, 'restored row');
    const backupDir = join(dir, 'backups', 'one');
    await backupDatabase({ source, out: backupDir });

    const target = join(dir, 'live', 'factory.db');
    mkdirSync(dirname(target), { recursive: true });
    const { sqlite } = createDb(target);
    sqlite.exec('create table old_data (id integer primary key)');
    sqlite.prepare('insert into old_data (id) values (1)').run();
    expect(existsSync(`${target}-wal`)).toBe(true);

    // Stage the live files, close the writer, then put them back: a crash-left
    // WAL with no open connection, as the runbook requires before a restore.
    const staged = join(dir, 'staged');
    mkdirSync(staged);
    for (const suffix of ['', '-wal', '-shm']) {
      copyFileSync(`${target}${suffix}`, join(staged, `factory.db${suffix}`));
    }
    sqlite.close();
    for (const suffix of ['', '-wal', '-shm']) {
      copyFileSync(join(staged, `factory.db${suffix}`), `${target}${suffix}`);
    }
    writeFileSync(`${target}-journal`, 'old');
    const orphanWal = `${target}-wal.old-999-dead`;
    const orphanShm = `${target}-shm.old-999-dead`;
    const orphanJournal = `${target}-journal.old-999-dead`;
    writeFileSync(orphanWal, 'old');
    writeFileSync(orphanShm, 'old');
    writeFileSync(orphanJournal, 'old');

    restoreDatabase({ backup: backupDir, target, force: true });
    expect(existsSync(`${target}-wal`)).toBe(false);
    expect(existsSync(`${target}-shm`)).toBe(false);
    expect(existsSync(`${target}-journal`)).toBe(false);
    expect(existsSync(orphanWal)).toBe(false);
    expect(existsSync(orphanShm)).toBe(false);
    expect(existsSync(orphanJournal)).toBe(false);

    expect(readBody(target)).toBe('restored row');
    const check = new Database(target, { readonly: true });
    try {
      expect(
        check.prepare("select name from sqlite_master where name = 'old_data'").get(),
      ).toBeUndefined();
    } finally {
      check.close();
    }
  });

  it('resolves the default source from DATABASE_URL without runtime secrets', () => {
    expect(defaultDatabasePath({})).toBe('./data/factory.db');
    expect(defaultDatabasePath({ DATABASE_URL: 'file:./data/factory.db' })).toBe(
      './data/factory.db',
    );
    expect(defaultDatabasePath({ DATABASE_URL: 'file:/tmp/custom.db', DEMO_MODE: 'false' })).toBe(
      '/tmp/custom.db',
    );
    expect(defaultDatabasePath({ DATABASE_URL: 'file:' })).toBe('./data/factory.db');
  });

  it('refuses --out inside the data tree outside backups', async () => {
    const dir = tempDir();
    const dataDir = join(dir, 'data');
    mkdirSync(dataDir);
    const source = makeSource(dataDir);
    const repos = join(dataDir, 'repos');
    mkdirSync(repos);
    writeFileSync(join(repos, 'keep.txt'), 'keep');

    await expect(backupDatabase({ source, out: repos, force: true })).rejects.toThrow(
      /inside the live data tree/,
    );
    expect(readFileSync(join(repos, 'keep.txt'), 'utf8')).toBe('keep');
    expect(existsSync(source)).toBe(true);

    await expect(
      backupDatabase({ source, out: join(dataDir, 'backups'), force: true }),
    ).rejects.toThrow(/inside the live data tree/);
  });

  it('refuses --force over an unrelated existing directory', async () => {
    const dir = tempDir();
    const dataDir = join(dir, 'data');
    mkdirSync(dataDir);
    const source = makeSource(dataDir);
    const unrelated = join(dir, 'unrelated');
    mkdirSync(unrelated);
    writeFileSync(join(unrelated, 'keep.txt'), 'keep');

    await expect(backupDatabase({ source, out: unrelated, force: true })).rejects.toThrow(
      /not a backup produced by this tool/,
    );
    expect(readFileSync(join(unrelated, 'keep.txt'), 'utf8')).toBe('keep');
    expect(existsSync(source)).toBe(true);
  });

  it('replaces an intact backup outside the data tree with --force', async () => {
    const source = makeSource(tempDir());
    const out = join(tempDir(), 'one');

    const first = await backupDatabase({ source, out });
    const second = await backupDatabase({ source, out, force: true });
    expect(second.manifest.sha256).toBe(first.manifest.sha256);
    expect(readManifest(out).sha256).toBe(second.manifest.sha256);
  });

  it('derives the protected data tree from an explicit source', async () => {
    const sourceTree = tempDir();
    const source = makeSource(sourceTree);
    const repos = join(sourceTree, 'repos');
    mkdirSync(repos);
    writeFileSync(join(repos, 'keep.txt'), 'keep');
    const configuredData = join(tempDir(), 'data');
    mkdirSync(configuredData);

    await expect(
      backupDatabase({
        source,
        out: repos,
        force: true,
        protectedPaths: [configuredData],
      }),
    ).rejects.toThrow(/inside the live data tree/);
    expect(readFileSync(join(repos, 'keep.txt'), 'utf8')).toBe('keep');

    const out = join(sourceTree, 'backups', 'one');
    const backup = await backupDatabase({ source, out, protectedPaths: [configuredData] });
    expect(existsSync(backup.backupPath)).toBe(true);
  });

  it('uses factory.db when the source is named manifest.json', async () => {
    const dir = tempDir();
    const dataDir = join(dir, 'data');
    mkdirSync(dataDir);
    const source = writeSource(join(dataDir, 'manifest.json'), 'named row');
    const backupDir = join(dataDir, 'backups', 'one');

    const backup = await backupDatabase({ source, out: backupDir });
    expect(backup.manifest.backupFile).toBe('factory.db');
    expect(readdirSync(backupDir).sort()).toEqual(['factory.db', 'manifest.json']);

    const target = join(dir, 'restored.db');
    restoreDatabase({ backup: backupDir, target });
    expect(readBody(target)).toBe('named row');
  });

  it('fails the restore when the old database checkpoint is busy', async () => {
    const dir = tempDir();
    const source = makeSource(dir, 'restored row');
    const backupDir = join(dir, 'backups', 'one');
    await backupDatabase({ source, out: backupDir });

    const target = join(dir, 'live', 'factory.db');
    mkdirSync(dirname(target), { recursive: true });
    const { sqlite } = createDb(target);
    sqlite.exec('create table notes (id integer primary key, body text not null)');
    sqlite.prepare('insert into notes (body) values (?)').run('old row');
    const reader = new Database(target);
    reader.exec('BEGIN');
    reader.prepare('select * from notes').all();

    try {
      expect(() => restoreDatabase({ backup: backupDir, target, force: true })).toThrow(/busy/);
      expect(readBody(target)).toBe('old row');
    } finally {
      reader.exec('ROLLBACK');
      reader.close();
      sqlite.close();
    }
  });

  it('runs the commander backup and restore actions', async () => {
    const dir = tempDir();
    const source = makeSource(dir);
    const backupDir = join(dir, 'backups', 'cli');
    const target = join(dir, 'restored', 'factory.db');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      await expect(main(['backup', '--source', source, '--out', backupDir])).resolves.toBe(0);
      expect(existsSync(join(backupDir, 'factory.db'))).toBe(true);
      await expect(main(['restore', '--backup', backupDir, '--target', target])).resolves.toBe(0);
    } finally {
      log.mockRestore();
    }
    expect(readBody(target)).toBe('kept row');
  });

  it('refuses :memory: in the target working directory', async () => {
    const dir = tempDir();
    const previous = process.cwd();
    process.chdir(dir);
    try {
      await expect(
        backupDatabase({ source: ':memory:', out: join(dir, 'backups', 'one') }),
      ).rejects.toThrow(/in-memory/);
      expect(existsSync(join(dir, ':memory:'))).toBe(false);

      expect(() =>
        restoreDatabase({ backup: join(dir, 'missing'), target: ':memory:' }),
      ).toThrow(/in-memory/);
      expect(existsSync(join(dir, ':memory:'))).toBe(false);
    } finally {
      process.chdir(previous);
    }
  });

  it('refuses --force over a non-database target', async () => {
    const dir = tempDir();
    const source = makeSource(dir);
    const backupDir = join(dir, 'backups', 'one');
    await backupDatabase({ source, out: backupDir });

    const target = join(dir, 'definitions', 'keep.json');
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, '{"keep":true}');

    expect(() => restoreDatabase({ backup: backupDir, target, force: true })).toThrow(
      /not a SQLite database/,
    );
    expect(readFileSync(target, 'utf8')).toBe('{"keep":true}');
  });

  it('refuses a target with only a SQLite header', async () => {
    const dir = tempDir();
    const source = makeSource(dir);
    const backupDir = join(dir, 'backups', 'one');
    await backupDatabase({ source, out: backupDir });

    const target = join(dir, 'truncated.db');
    writeFileSync(target, Buffer.concat([Buffer.from('SQLite format 3\u0000'), Buffer.alloc(64)]));

    expect(() => restoreDatabase({ backup: backupDir, target, force: true })).toThrow(
      /not a SQLite database/,
    );
    expect(readFileSync(target).subarray(0, 16).toString('utf8')).toBe('SQLite format 3\u0000');
  });

  it('resolves a symlinked data tree for a new destination', async () => {
    const base = tempDir();
    const real = join(base, 'real-data');
    mkdirSync(real);
    const link = join(base, 'data');
    symlinkSync(real, link, 'dir');
    const source = makeSource(real);

    await expect(
      backupDatabase({ source, out: join(link, 'newdir', 'backup'), force: true }),
    ).rejects.toThrow(/inside the live data tree/);

    const backup = await backupDatabase({ source, out: join(link, 'backups', 'one') });
    expect(existsSync(backup.backupPath)).toBe(true);
  });

  it('allows a backup under a nested source tree', async () => {
    const root = tempDir();
    const dataDir = join(root, 'data');
    const sourceTree = join(dataDir, 'sub');
    mkdirSync(sourceTree, { recursive: true });
    const source = makeSource(sourceTree);

    await expect(
      backupDatabase({
        source,
        out: join(sourceTree, 'repos'),
        force: true,
        protectedPaths: [dataDir],
      }),
    ).rejects.toThrow(/inside the live data tree/);

    const backup = await backupDatabase({
      source,
      out: join(sourceTree, 'backups', 'one'),
      protectedPaths: [dataDir],
    });
    expect(existsSync(backup.backupPath)).toBe(true);
  });

  it('refuses a restore target inside the protected data tree', async () => {
    const dir = tempDir();
    const dataDir = join(dir, 'data');
    mkdirSync(dataDir);
    const source = makeSource(dataDir);
    const backupDir = join(dataDir, 'backups', 'one');
    await backupDatabase({ source, out: backupDir });
    const allowedTarget = join(dataDir, 'factory.db');

    const otherTarget = join(dataDir, 'repos', 'other.db');
    mkdirSync(dirname(otherTarget), { recursive: true });
    const { sqlite } = createDb(otherTarget);
    sqlite.exec('create table notes (id integer primary key, body text not null)');
    sqlite.prepare('insert into notes (body) values (?)').run('old row');
    sqlite.close();

    expect(() =>
      restoreDatabase({
        backup: backupDir,
        target: otherTarget,
        force: true,
        protectedPaths: [dataDir],
        allowedTarget,
      }),
    ).toThrow(/protected data tree/);
    expect(readBody(otherTarget)).toBe('old row');

    restoreDatabase({
      backup: backupDir,
      target: allowedTarget,
      force: true,
      protectedPaths: [dataDir],
      allowedTarget,
    });
    expect(readBody(allowedTarget)).toBe('kept row');
  });

  it('refuses a symlinked restore target', async () => {
    const dir = tempDir();
    const source = makeSource(dir);
    const backupDir = join(dir, 'backups', 'one');
    await backupDatabase({ source, out: backupDir });

    const realTarget = join(dir, 'real.db');
    const { sqlite } = createDb(realTarget);
    sqlite.exec('create table notes (id integer primary key, body text not null)');
    sqlite.prepare('insert into notes (body) values (?)').run('old row');
    sqlite.close();
    const link = join(dir, 'link.db');
    symlinkSync(realTarget, link);

    expect(() => restoreDatabase({ backup: backupDir, target: link, force: true })).toThrow(
      /must not be a symlink/,
    );
    expect(readBody(realTarget)).toBe('old row');
  });

  it('refuses to replace an in-tree directory that is not a backup', async () => {
    const dir = tempDir();
    const dataDir = join(dir, 'data');
    mkdirSync(dataDir);
    const source = makeSource(dataDir);
    const out = join(dataDir, 'backups', 'unrelated');
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'keep'), 'keep');

    await expect(backupDatabase({ source, out, force: true })).rejects.toThrow(
      /not a backup produced by this tool/,
    );
    expect(readFileSync(join(out, 'keep'), 'utf8')).toBe('keep');
  });

  it('treats a ..name component as inside the tree', async () => {
    const dir = tempDir();
    const dataDir = join(dir, 'data');
    mkdirSync(dataDir);
    const source = makeSource(dataDir);
    const out = join(dataDir, '..backup');

    await expect(backupDatabase({ source, out })).rejects.toThrow(/inside the live data tree/);
    expect(existsSync(out)).toBe(false);
  });

  it('rejects a manifest that names a file other than factory.db', async () => {
    const dir = tempDir();
    const source = makeSource(dir);
    const backupDir = join(dir, 'backups', 'one');
    await backupDatabase({ source, out: backupDir });

    const manifest = readManifest(backupDir);
    writeFileSync(
      join(backupDir, 'manifest.json'),
      JSON.stringify({ ...manifest, backupFile: '../factory.db' }),
    );

    expect(() =>
      restoreDatabase({ backup: backupDir, target: join(dir, 'restored.db') }),
    ).toThrow(/manifest\.json is invalid: backupFile/);
  });

  it('reports the invalid manifest field', async () => {
    const dir = tempDir();
    const source = makeSource(dir);
    const backupDir = join(dir, 'backups', 'one');
    await backupDatabase({ source, out: backupDir });

    const manifest = readManifest(backupDir);
    writeFileSync(join(backupDir, 'manifest.json'), JSON.stringify({ ...manifest, sha256: 'nope' }));

    expect(() =>
      restoreDatabase({ backup: backupDir, target: join(dir, 'restored.db') }),
    ).toThrow(/manifest\.json is invalid: sha256/);
  });
});
