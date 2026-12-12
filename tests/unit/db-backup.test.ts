import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { backupDatabase, restoreDatabase, type BackupManifest } from '../../src/cli/db-backup';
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

function makeSource(dir: string, body = 'kept row'): string {
  const path = join(dir, 'source.db');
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
    const backupDir = join(dir, 'backup');

    const backup = await backupDatabase({
      source,
      out: backupDir,
      now: new Date('2026-12-12T00:00:00.000Z'),
    });

    expect(backup.manifest.backupFile).toBe('source.db');
    expect(backup.manifest.sourcePath).toBe(source);
    expect(backup.manifest.createdAt).toBe('2026-12-12T00:00:00.000Z');
    expect(backup.manifest.userVersion).toBe(7);
    expect(backup.manifest.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(backup.manifest.bytes).toBe(statSync(backup.backupPath).size);
    expect(readdirSync(backupDir).sort()).toEqual(['manifest.json', 'source.db']);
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
    const backupDir = join(dir, 'backup');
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
    const backupDir = join(dir, 'backup');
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
    const backupDir = join(dir, 'backup');
    await backupDatabase({ source, out: backupDir });

    await expect(backupDatabase({ source, out: backupDir })).rejects.toThrow(/already exists/);
    const replaced = await backupDatabase({ source, out: backupDir, force: true });
    expect(existsSync(replaced.backupPath)).toBe(true);
    expect(readManifest(backupDir).sha256).toBe(replaced.manifest.sha256);
  });

  it('refuses a non-empty restore target without --force', async () => {
    const dir = tempDir();
    const source = makeSource(dir);
    const backupDir = join(dir, 'backup');
    await backupDatabase({ source, out: backupDir });

    const target = join(dir, 'live', 'factory.db');
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, 'previous database bytes');

    expect(() => restoreDatabase({ backup: backupDir, target })).toThrow(/not empty/);
    expect(readFileSync(target, 'utf8')).toBe('previous database bytes');

    restoreDatabase({ backup: backupDir, target, force: true });
    expect(readBody(target)).toBe('kept row');
  });

  it('writes a manifest without database contents, secret values, or environment values', async () => {
    const dir = tempDir();
    const rowSecret = 'row-secret-9f83';
    const envSecret = 'env-secret-7c21';
    const source = makeSource(dir, rowSecret);
    const backupDir = join(dir, 'backup');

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
});
