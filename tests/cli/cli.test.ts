import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../../src/cli/index';
import { closeApp, loginAs, makeApp, type TestContext } from '../api/helpers';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ENV_KEYS = ['FACTORY_BASE_URL', 'FACTORY_API_KEY', 'FACTORY_SESSION'] as const;

let ctx: TestContext;
let savedEnv: Record<string, string | undefined>;
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wf-cli-'));
  tempDirs.push(dir);
  return dir;
}

function captureIO(): { stdout: () => string; stderr: () => string; restore: () => void } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    stdout.push(String(chunk));
    return true;
  }) as typeof process.stdout.write);
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    stderr.push(String(chunk));
    return true;
  }) as typeof process.stderr.write);
  return {
    stdout: () => stdout.join(''),
    stderr: () => stderr.join(''),
    restore: () => {
      outSpy.mockRestore();
      errSpy.mockRestore();
    },
  };
}

beforeEach(async () => {
  ctx = await makeApp();
  await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const address = ctx.app.server.address();
  if (!address || typeof address === 'string') throw new Error('the test server has no port');

  const cookie = await loginAs(ctx.app, 'lin@acme.dev');
  const created = await ctx.app.inject({
    method: 'POST',
    url: '/api/app/api-keys',
    headers: { cookie },
    payload: { name: 'cli' },
  });
  expect(created.statusCode).toBe(201);
  const { key } = created.json() as { key: string };

  savedEnv = Object.fromEntries(ENV_KEYS.map((name) => [name, process.env[name]]));
  process.env.FACTORY_BASE_URL = `http://127.0.0.1:${address.port}`;
  process.env.FACTORY_API_KEY = key;
  delete process.env.FACTORY_SESSION;
});

afterEach(async () => {
  for (const name of ENV_KEYS) {
    const value = savedEnv[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await closeApp(ctx);
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('factory cli', () => {
  it('lists tasks as a table and exits 0', async () => {
    const io = captureIO();
    const code = await main(['tasks', 'list', '--factory', 'demo-payments', '--limit', '5']);
    io.restore();

    expect(code).toBe(0);
    expect(io.stdout()).toContain('UID');
    expect(io.stdout()).toContain('STAGE');
    expect(io.stdout()).toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/,
    );
  });

  it('creates a run and prints its id', async () => {
    const io = captureIO();
    const code = await main([
      'run',
      '--factory',
      'demo-payments',
      '--prompt',
      'Add a health check endpoint',
    ]);
    io.restore();

    expect(code).toBe(0);
    expect(io.stdout().trim()).toMatch(UUID_V4);
  });

  it('lists runs and exits 0', async () => {
    const io = captureIO();
    const code = await main(['runs', '--limit', '5']);
    io.restore();

    expect(code).toBe(0);
    expect(io.stdout()).toContain('STAGE');
  });

  it('accepts a valid definition tree and rejects an invalid one with exit 2', async () => {
    const valid = captureIO();
    const validCode = await main(['validate', resolve('fixtures/definitions/payments')]);
    valid.restore();
    expect(validCode).toBe(0);
    expect(valid.stdout()).toContain('Valid definition tree');

    const invalidDir = tempDir();
    const invalid = captureIO();
    const invalidCode = await main(['validate', invalidDir]);
    invalid.restore();
    expect(invalidCode).toBe(2);
    expect(invalid.stderr()).toContain('factory.yaml');
    expect(invalid.stderr()).toContain('exactly one');
  });

  it('round-trips import then export', async () => {
    const imported = captureIO();
    const importCode = await main([
      'import',
      resolve('fixtures/definitions/payments'),
      '--factory',
      'demo-payments',
    ]);
    imported.restore();
    expect(importCode).toBe(0);
    expect(imported.stdout()).toContain('Imported');

    const firstOut = tempDir();
    const exported = captureIO();
    const exportCode = await main(['export', '--factory', 'demo-payments', '--out', firstOut]);
    exported.restore();
    expect(exportCode).toBe(0);
    expect(existsSync(join(firstOut, 'factory.yaml'))).toBe(true);
    expect(readFileSync(join(firstOut, 'factory.yaml'), 'utf8')).toContain('schemaVersion');

    // The exported tree must be accepted by the same apply path that produced it.
    const reimported = captureIO();
    const reimportCode = await main(['import', firstOut, '--factory', 'demo-payments']);
    reimported.restore();
    expect(reimportCode).toBe(0);

    const secondOut = tempDir();
    const reexported = captureIO();
    const reexportCode = await main(['export', '--factory', 'demo-payments', '--out', secondOut]);
    reexported.restore();
    expect(reexportCode).toBe(0);
    expect(readFileSync(join(secondOut, 'factory.yaml'), 'utf8')).toBe(
      readFileSync(join(firstOut, 'factory.yaml'), 'utf8'),
    );
  });

  it('maps an API validation rejection to exit 2 and prints the issues', async () => {
    const invalidDir = tempDir();
    writeFileSync(join(invalidDir, 'factory.yaml'), 'schemaVersion: v1alpha1\nname: broken\n');
    const io = captureIO();
    const code = await main(['import', invalidDir, '--factory', 'demo-payments']);
    io.restore();

    expect(code).toBe(2);
    expect(io.stderr()).toContain('factory.yaml');
  });

  it('prints usage and exits 1 with no arguments', async () => {
    const io = captureIO();
    const code = await main([]);
    io.restore();

    expect(code).toBe(1);
    expect(`${io.stdout()}${io.stderr()}`).toContain('Usage:');
  });

  it('names both credentials and exits 1 when none is available', async () => {
    delete process.env.FACTORY_API_KEY;
    delete process.env.FACTORY_SESSION;
    const io = captureIO();
    const code = await main(['tasks', 'list', '--factory', 'demo-payments']);
    io.restore();

    expect(code).toBe(1);
    expect(io.stderr()).toContain('FACTORY_API_KEY');
    expect(io.stderr()).toContain('FACTORY_SESSION');
  });

  it('reports an unreachable server with one remediation line and exit 3', async () => {
    process.env.FACTORY_BASE_URL = 'http://127.0.0.1:1';
    const io = captureIO();
    const code = await main(['tasks', 'list', '--factory', 'demo-payments']);
    io.restore();

    expect(code).toBe(3);
    expect(io.stderr()).toContain('is the API running at http://127.0.0.1:1?');
    expect(io.stderr()).not.toContain('at Object.');
  });

  it('lists every verb in help and exits 0', async () => {
    const io = captureIO();
    const code = await main(['--help']);
    io.restore();

    expect(code).toBe(0);
    for (const verb of ['run', 'runs', 'tasks', 'validate', 'import', 'export', 'mcp']) {
      expect(io.stdout()).toContain(verb);
    }
  });
});
