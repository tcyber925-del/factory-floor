import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { buildServerWorkerDeps } from '../../src/server/worker-deps';
import { EventBus } from '../../src/server/events';
import { loadConfig } from '../../src/shared/config';

describe('buildServerWorkerDeps', () => {
  it('carries the live settings into the worker that executes runs', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    const config = {
      ...loadConfig({}),
      sessionSecret: 'session-secret',
      secretKey: 'factory-secret',
      liveMode: true,
      githubToken: 'ghp-test',
    };

    const deps = buildServerWorkerDeps({ db, events: new EventBus(), config });

    expect(deps.liveMode).toBe(true);
    expect(deps.githubToken).toBe('ghp-test');
    sqlite.close();
  });

  it('keeps the server entrypoint on the shared worker-deps builder', () => {
    const source = readFileSync(new URL('../../src/server/index.ts', import.meta.url), 'utf8');

    expect(source).toContain("from './worker-deps'");
    expect(source).toMatch(
      /buildServerWorkerDeps\(\{ db, events: app\.domainEvents, config \}\)/,
    );
    expect(source).not.toMatch(/buildWorkerDeps\(/);
  });
});
