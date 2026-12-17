import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureRuntimeSecrets, loadConfig, loopbackAppUrlError, loopbackAppUrlWarning } from '../../src/shared/config';

const testKey = Buffer.alloc(32, 7).toString('base64');
const dirs: string[] = [];

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('loadConfig', () => {
  it('defaults to local demo settings', () => {
    const config = loadConfig({});
    expect(config.port).toBe(3001);
    expect(config.host).toBe('127.0.0.1');
    expect(loadConfig({ HOST: '0.0.0.0' }).host).toBe('0.0.0.0');
    expect(config.appUrl).toBe('http://localhost:5173');
    expect(config.dbPath).toBe('./data/factory.db');
    expect(config.demoMode).toBe(true);
    expect(config.trustProxy).toBe(false);
    expect(loadConfig({ TRUST_PROXY: 'true' }).trustProxy).toBe(true);
    expect(config.isProduction).toBe(false);
  });

  it('uses production defaults when NODE_ENV=production', () => {
    const config = loadConfig({
      NODE_ENV: 'production',
      SESSION_SECRET: 'test-session-secret-1234',
      FACTORY_SECRET_KEY: testKey,
    });
    expect(config.port).toBe(3000);
    expect(config.appUrl).toBe('http://localhost:3000');
  });

  it('normalizes trusted origins and rejects invalid ones', () => {
    const config = loadConfig({
      TRUSTED_ORIGINS: 'https://public.example, https://second.example/',
    });
    expect(config.trustedOrigins).toEqual([
      'https://public.example',
      'https://second.example',
    ]);
    expect(() => loadConfig({ TRUSTED_ORIGINS: 'not a url' })).toThrow(/TRUSTED_ORIGINS/);
    expect(() => loadConfig({ TRUSTED_ORIGINS: 'file:///tmp/app' })).toThrow(/http or https/);
    expect(() => loadConfig({ TRUSTED_ORIGINS: 'https://public.example/app' })).toThrow(
      /without a path/,
    );
    expect(() => loadConfig({ TRUSTED_ORIGINS: 'https://user:pass@public.example' })).toThrow(
      /credentials/,
    );
  });

  it('warns about a loopback APP_URL in a production live deployment', () => {
    const production = {
      NODE_ENV: 'production',
      DEMO_MODE: 'false',
      SESSION_SECRET: 'x'.repeat(16),
      FACTORY_SECRET_KEY: testKey,
    };
    expect(loopbackAppUrlWarning(loadConfig(production))).toContain('APP_URL is loopback');
    expect(
      loopbackAppUrlWarning(loadConfig({ ...production, APP_URL: 'http://localhost.:3000' })),
    ).toContain('APP_URL is loopback');
    expect(
      loopbackAppUrlWarning(loadConfig({ ...production, APP_URL: 'http://0.0.0.0:3000' })),
    ).toContain('APP_URL is loopback');
    expect(
      loopbackAppUrlWarning(loadConfig({ ...production, APP_URL: 'http://127.0.0.2:3000' })),
    ).toContain('APP_URL is loopback');
    expect(
      loopbackAppUrlWarning(
        loadConfig({ ...production, TRUSTED_ORIGINS: 'https://public.example' }),
      ),
    ).toContain('TRUSTED_ORIGINS');
    expect(
      loopbackAppUrlWarning(loadConfig({ ...production, TRUST_PROXY: 'true' })),
    ).toContain('TRUST_PROXY');
    expect(
      loopbackAppUrlWarning(loadConfig({ ...production, APP_URL: 'https://public.example' })),
    ).toBeNull();
    expect(loopbackAppUrlWarning(loadConfig({ NODE_ENV: 'production' }))).toBeNull();
  });

  it('reports a loopback APP_URL in a production demo deployment as an error', () => {
    const demo = { NODE_ENV: 'production', DEMO_MODE: 'true' };
    expect(loopbackAppUrlWarning(loadConfig(demo))).toBeNull();
    expect(loopbackAppUrlError(loadConfig(demo))).toContain('APP_URL is loopback');
    expect(loopbackAppUrlError(loadConfig({ ...demo, APP_URL: 'https://public.example' }))).toBeNull();
    expect(loopbackAppUrlError(loadConfig({ APP_URL: 'http://localhost:5173' }))).toBeNull();
  });

  it('parses booleans explicitly', () => {
    expect(loadConfig({ DEMO_MODE: 'false', SESSION_SECRET: 'x'.repeat(16), FACTORY_SECRET_KEY: testKey }).demoMode).toBe(false);
    expect(loadConfig({ DEMO_MODE: 'true' }).demoMode).toBe(true);
    expect(loadConfig({ DEMO_MODE: '' }).demoMode).toBe(true);
  });

  it('rejects an invalid port', () => {
    expect(() => loadConfig({ PORT: '0' })).toThrow();
  });

  /**
   * `dataDir` must be absolute: git resolves worktree paths relative to the
   * repository, so a relative data dir puts the workspace inside the repo and a
   * later `git add -A` commits into an unrelated parent repository.
   */
  it('resolves the data directory to an absolute path', () => {
    const defaults = loadConfig({});
    expect(defaults.dbPath).toBe('./data/factory.db');
    expect(defaults.dataDir).toBe(resolve('./data'));

    const blank = loadConfig({ DATABASE_URL: '   ' });
    expect(blank.dbPath).toBe('./data/factory.db');
    expect(blank.dataDir).toBe(resolve('./data'));

    const memory = loadConfig({ DATABASE_URL: 'file::memory:' });
    expect(memory.dataDir).toBe(resolve('./data'));

    const custom = loadConfig({ DATABASE_URL: 'file:/tmp/factory-test/db.sqlite' });
    expect(custom.dataDir).toBe('/tmp/factory-test');
  });

  it('requires secrets outside demo mode', () => {
    expect(() => loadConfig({ DEMO_MODE: 'false' })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ DEMO_MODE: 'false', SESSION_SECRET: 'x'.repeat(16) })).toThrow(/FACTORY_SECRET_KEY/);
  });

  it('rejects a malformed factory secret key', () => {
    expect(() => loadConfig({ FACTORY_SECRET_KEY: 'not-a-key' })).toThrow(/32 bytes/);
  });
});

describe('ensureRuntimeSecrets', () => {
  it('generates and reuses demo secrets under the data directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-config-'));
    dirs.push(dir);
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: `file:${join(dir, 'factory.db')}` });

    const first = ensureRuntimeSecrets(config);
    const second = ensureRuntimeSecrets(config);

    expect(first.sessionSecret.length).toBeGreaterThanOrEqual(16);
    expect(Buffer.from(first.secretKey, 'base64')).toHaveLength(32);
    expect(second.sessionSecret).toBe(first.sessionSecret);
    expect(second.secretKey).toBe(first.secretKey);
  });
});
