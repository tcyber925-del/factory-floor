import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main, safeOutputPath, writeDefinitionFiles } from '../../src/cli/index';
import { CliError, FactoryApiClient } from '../../src/cli/client';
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
    expect(io.stderr()).toContain('Cannot connect to the API at http://127.0.0.1:1');
    expect(io.stderr().split('http://127.0.0.1:1')).toHaveLength(2);
    expect(io.stderr()).not.toContain('at Object.');
  });

  it('reports a timeout as exit 3 and does not call the host unreachable', async () => {
    const sockets: Socket[] = [];
    const server = createServer((socket) => sockets.push(socket));
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');

    try {
      const client = new FactoryApiClient({
        baseUrl: `http://127.0.0.1:${address.port}`,
        apiKey: 'test',
        timeoutMs: 50,
      });
      const error = await client.request('GET', '/api/v1/agent/runs').then(
        () => null,
        (failure: unknown) => failure,
      );

      expect(error).toBeInstanceOf(CliError);
      expect((error as CliError).exitCode).toBe(3);
      expect((error as CliError).message).toContain('timed out');
      expect((error as CliError).message).not.toContain('Cannot connect');
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((closed) => server.close(() => closed()));
    }
  });

  it('exits 0 for the help command as well as --help', async () => {
    const io = captureIO();
    const help = await main(['help']);
    io.restore();
    expect(help).toBe(0);
    expect(io.stdout()).toContain('Usage:');

    const sub = captureIO();
    const helpRun = await main(['help', 'run']);
    sub.restore();
    expect(helpRun).toBe(0);
    expect(sub.stdout()).toContain('--factory');
  });

  it('validates a single definition file with the same verdict as its directory', async () => {
    const dir = resolve('fixtures/definitions/payments');
    const file = join(dir, 'agents', 'implementer', 'agent.md');

    const fromDir = captureIO();
    const dirCode = await main(['validate', dir]);
    fromDir.restore();

    const fromFile = captureIO();
    const fileCode = await main(['validate', file]);
    fromFile.restore();

    expect(dirCode).toBe(0);
    expect(fileCode).toBe(dirCode);
    expect(fromFile.stdout()).toBe(fromDir.stdout());
  });

  it('rejects a file that is not part of a definition tree', async () => {
    const dir = tempDir();
    const stray = join(dir, 'notes.txt');
    writeFileSync(stray, 'not a definition');

    const io = captureIO();
    const code = await main(['validate', stray]);
    io.restore();

    expect(code).toBe(1);
    expect(io.stderr()).toContain('Not a definition file');
  });

  it('enforces the per-file limits the apply route enforces', async () => {
    const tooBig = tempDir();
    writeFileSync(join(tooBig, 'factory.yaml'), 'x'.repeat(200_001));
    const big = captureIO();
    const bigCode = await main(['validate', tooBig]);
    big.restore();
    expect(bigCode).toBe(2);
    expect(big.stderr()).toContain('Definition file content exceeds 200000 characters');

    // `import` must reject for the same reason, not a different one.
    const imported = captureIO();
    const importCode = await main(['import', tooBig, '--factory', 'demo-payments']);
    imported.restore();
    expect(importCode).toBe(1);
    expect(imported.stderr()).toContain('Definition file content exceeds 200000 characters');

    const deepDir = tempDir();
    const deep = join(deepDir, 'agents', 'a'.repeat(250), 'b'.repeat(250));
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, 'agent.md'), 'x');
    const longPath = captureIO();
    const longPathCode = await main(['validate', deepDir]);
    longPath.restore();
    expect(longPathCode).toBe(2);
    expect(longPath.stderr()).toContain('Definition path exceeds 512 characters');
  });

  it('enforces the total tree size the apply route enforces', async () => {
    const dir = tempDir();
    for (let index = 0; index < 11; index += 1) {
      writeFileSync(join(dir, `part-${index}.yaml`), 'x'.repeat(200_000));
    }

    const io = captureIO();
    const code = await main(['validate', dir]);
    io.restore();

    expect(code).toBe(2);
    expect(io.stderr()).toContain('Definition tree is too large');
  });

  it('refuses a non-empty --out and removes stale files with --force', async () => {
    const imported = captureIO();
    const importCode = await main([
      'import',
      resolve('fixtures/definitions/payments'),
      '--factory',
      'demo-payments',
    ]);
    imported.restore();
    expect(importCode).toBe(0);

    const out = tempDir();
    const first = captureIO();
    const firstCode = await main(['export', '--factory', 'demo-payments', '--out', out]);
    first.restore();
    expect(firstCode).toBe(0);
    writeFileSync(join(out, 'stale.yaml'), 'stale');

    const refused = captureIO();
    const refusedCode = await main(['export', '--factory', 'demo-payments', '--out', out]);
    refused.restore();
    expect(refusedCode).toBe(1);
    expect(refused.stderr()).toContain('--force');
    expect(existsSync(join(out, 'stale.yaml'))).toBe(true);

    const forced = captureIO();
    const forcedCode = await main(['export', '--factory', 'demo-payments', '--out', out, '--force']);
    forced.restore();
    expect(forcedCode).toBe(0);
    expect(existsSync(join(out, 'stale.yaml'))).toBe(false);
    expect(existsSync(join(out, 'factory.yaml'))).toBe(true);
  });

  it('strips control characters from server-supplied text', async () => {
    const created = captureIO();
    const createdCode = await main([
      'run',
      '--factory',
      'demo-payments',
      '--prompt',
      'control characters',
      '--title',
      'bad \u001b[31m title',
    ]);
    created.restore();
    expect(createdCode).toBe(0);

    const listed = captureIO();
    const listCode = await main(['tasks', 'list', '--factory', 'demo-payments', '--limit', '100']);
    listed.restore();

    expect(listCode).toBe(0);
    expect(listed.stdout()).not.toContain('\u001b');
    expect(listed.stdout()).toContain('bad [31m title');
  });

  it('keeps a newline or tab in a title inside one row and one column', async () => {
    const tableLines = (output: string) =>
      output
        .trimEnd()
        .split('\n')
        .filter((line) => !line.startsWith('next cursor:'));

    const baseline = captureIO();
    const baselineCode = await main([
      'tasks',
      'list',
      '--factory',
      'demo-payments',
      '--limit',
      '100',
    ]);
    baseline.restore();
    expect(baselineCode).toBe(0);
    const baselineLines = tableLines(baseline.stdout());

    for (const title of ['forged\nsecond row', 'tab\tseparated']) {
      const created = captureIO();
      const code = await main([
        'run',
        '--factory',
        'demo-payments',
        '--prompt',
        'title injection',
        '--title',
        title,
      ]);
      created.restore();
      expect(code).toBe(0);
    }

    const listed = captureIO();
    const listCode = await main([
      'tasks',
      'list',
      '--factory',
      'demo-payments',
      '--limit',
      '100',
    ]);
    listed.restore();
    expect(listCode).toBe(0);

    const lines = tableLines(listed.stdout());
    expect(lines).toHaveLength(baselineLines.length + 2);
    const columnCount = (line: string) => line.trimEnd().split(/\s{2,}/).length;
    const columns = columnCount(baselineLines[0] ?? '');
    expect(columns).toBe(4);
    for (const line of lines) {
      expect(line).not.toContain('\t');
      expect(columnCount(line)).toBe(columns);
    }
  });

  it('accepts the filesystem root as --out and rejects escaping paths', () => {
    expect(safeOutputPath('/', 'factory.yaml')).toBe('/factory.yaml');
    expect(safeOutputPath('/tmp/out', 'agents/a/agent.md')).toBe('/tmp/out/agents/a/agent.md');
    expect(() => safeOutputPath('/tmp/out', '../escape.yaml')).toThrow(/unsafe path/);
    expect(() => safeOutputPath('/tmp/out', '/etc/passwd')).toThrow(/unsafe path/);
  });

  it('refuses to follow a symlink already inside --out', () => {
    const out = tempDir();
    const outside = tempDir();
    symlinkSync(outside, join(out, 'agents'), 'dir');

    expect(() =>
      writeDefinitionFiles(out, [{ path: 'agents/agent.md', content: 'x' }]),
    ).toThrow(/outside --out/);
    expect(existsSync(join(outside, 'agent.md'))).toBe(false);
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
