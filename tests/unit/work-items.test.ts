import { describe, expect, it } from 'vitest';
import { createMessage, listMessages } from '../../src/core/conversations';
import { createWorkItem, listWorkItems } from '../../src/core/work-items';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { conversations } from '../../src/db/schema';

function db() {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  sqlite.prepare("insert into teams (id,name,slug,created_at) values ('team_demo','Acme','acme','2026-01-01T00:00:00.000Z')").run();
  sqlite.prepare("insert into users (id,name,email,password_hash,avatar_color,created_at) values ('usr_1','Ada','ada@acme.dev','x','#000','2026-01-01T00:00:00.000Z')").run();
  sqlite.prepare(
    `insert into factories (id,uid,team_id,name,alias,created_at,updated_at)
     values ('fac_1','factory-1','team_demo','Payments','payments','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
  ).run();
  return { sqlite, db };
}

describe('work items', () => {
  it('creates a UUID work item and its first user message', () => {
    const { sqlite, db: database } = db();
    const item = createWorkItem(database, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Fix it',
      prompt: 'Please fix it',
    });
    expect(item.uid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(item.stage).toBe('TRIAGE');
    expect(item.status).toBe('ACTIVE');
    const messages = listMessages(database, item.id);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.role).toBe('USER');
    expect(messages[0]?.content).toBe('Please fix it');
    sqlite.close();
  });

  it('orders messages and supports an after cursor', () => {
    const { sqlite, db: database } = db();
    const item = createWorkItem(database, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 't',
      prompt: 'p',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const first = database.select().from(conversations).all()[0]!;
    const second = createMessage(database, {
      workItemId: item.id,
      content: 'second',
      role: 'USER',
      agentId: null,
      metadata: {},
      createdAt: '2026-01-02T00:00:00.000Z',
    });
    createMessage(database, {
      workItemId: item.id,
      content: 'third',
      role: 'USER',
      agentId: null,
      metadata: {},
      createdAt: '2026-01-03T00:00:00.000Z',
    });
    expect(listMessages(database, item.id).map((row) => row.content)).toEqual(['p', 'second', 'third']);
    expect(listMessages(database, item.id, second.id).map((row) => row.content)).toEqual(['third']);
    expect(first.createdAt <= second.createdAt).toBe(true);
    sqlite.close();
  });

  it('filters by stage, status, factory, and search text', () => {
    const { sqlite, db: database } = db();
    createWorkItem(database, { factoryId: 'fac_1', requesterUserId: 'usr_1', title: 'Alpha', prompt: 'alpha prompt' });
    createWorkItem(database, { factoryId: 'fac_1', requesterUserId: 'usr_1', title: 'Beta', prompt: 'beta prompt' });
    expect(listWorkItems(database, { factoryIds: ['fac_1'] })).toHaveLength(2);
    expect(listWorkItems(database, { factoryIds: ['fac_1'], search: 'alpha' })).toHaveLength(1);
    expect(listWorkItems(database, { factoryIds: ['fac_1'], stage: 'TRIAGE' })).toHaveLength(2);
    expect(listWorkItems(database, { factoryIds: ['fac_1'], status: 'COMPLETE' })).toHaveLength(0);
    expect(listWorkItems(database, { factoryIds: [] })).toHaveLength(0);
    sqlite.close();
  });
});
