import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { seed } from '../../src/core/seed';
import { revealSecret } from '../../src/core/secrets';
import {
  agents, configChecks, conversations, environments, factoryFiles, integrations,
  mcpServers, repositories, routers, runners, secrets, skills, workItems,
} from '../../src/db/schema';

const dir = mkdtempSync(join(tmpdir(), 'wf-seed-domain-'));
const options = { secretKey: Buffer.alloc(32, 7), dataDir: dir, now: new Date('2026-11-10T12:00:00.000Z') };

function counts(db: ReturnType<typeof createDb>['db']) {
  return {
    repositories: db.select().from(repositories).all().length,
    agents: db.select().from(agents).all().length,
    routers: db.select().from(routers).all().length,
    runners: db.select().from(runners).all().length,
    skills: db.select().from(skills).all().length,
    environments: db.select().from(environments).all().length,
    mcpServers: db.select().from(mcpServers).all().length,
    secrets: db.select().from(secrets).all().length,
    integrations: db.select().from(integrations).all().length,
    workItems: db.select().from(workItems).all().length,
    conversations: db.select().from(conversations).all().length,
    factoryFiles: db.select().from(factoryFiles).all().length,
    configChecks: db.select().from(configChecks).all().length,
  };
}

describe('domain seed', () => {
  it('seeds the factory configuration and demo work items', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);
    const snapshot = counts(db);
    expect(snapshot.repositories).toBe(5);
    expect(snapshot.agents).toBe(12);
    expect(snapshot.routers).toBe(2);
    expect(snapshot.runners).toBe(4);
    expect(snapshot.skills).toBe(5);
    expect(snapshot.environments).toBe(3);
    expect(snapshot.mcpServers).toBe(3);
    expect(snapshot.secrets).toBe(4);
    expect(snapshot.integrations).toBe(6);
    expect(snapshot.workItems).toBe(8);
    expect(snapshot.conversations).toBeGreaterThanOrEqual(24);
    expect(snapshot.factoryFiles).toBeGreaterThanOrEqual(25);
    expect(snapshot.configChecks).toBe(3);

    const stages = db.select().from(workItems).all().map((row) => `${row.stage}/${row.status}/${row.checkpoint}`);
    expect(stages).toEqual(expect.arrayContaining([
      'REVIEW/WAITING_ON_HUMAN/PR_REVIEW',
      'SPEC/WAITING_ON_HUMAN/SPEC_APPROVAL',
      'COMPLETE/COMPLETE/NONE',
      'TRIAGE/BLOCKED/QUESTION',
      'IMPLEMENT/FAILED/NONE',
      'IMPLEMENT/ACTIVE/NONE',
    ]));
    sqlite.close();
  });

  it('is idempotent and keeps encrypted secret values stable', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);
    const first = counts(db);
    const secret = db.select().from(secrets).all()[0]!;
    const value = revealSecret(db, secret.id, options.secretKey, null);

    seed(db, options);
    expect(counts(db)).toEqual(first);
    expect(revealSecret(db, secret.id, options.secretKey, null)).toBe(value);
    sqlite.close();
  });

  it('writes the definition mirror and preserves unsupported documents', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db, options);
    const payments = db.select().from(factoryFiles).all().filter((file) => file.factoryId === 'fac_demo_payments');
    expect(payments.some((file) => file.path.startsWith('automations/'))).toBe(true);
    expect(payments.some((file) => file.path === 'routers/by-task.yaml')).toBe(true);
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
