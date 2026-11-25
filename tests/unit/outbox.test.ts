import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { listOutbound, recordOutbound } from '../../src/core/outbox';
import { conversations, outboxMessages } from '../../src/db/schema';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const NOW = '2026-01-01T00:00:00.000Z';

let dataDir: string;

function fixture() {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  sqlite
    .prepare(
      "insert into teams (id,name,slug,created_at) values ('t1','Acme','acme','2026-01-01T00:00:00.000Z')",
    )
    .run();
  sqlite
    .prepare(
      `insert into factories (id,uid,team_id,name,alias,created_at,updated_at)
       values ('f1','factory-1','t1','Payments','payments',?,?)`,
    )
    .run(NOW, NOW);
  sqlite
    .prepare(
      `insert into work_items (id,uid,factory_id,title,prompt,source_type,status,created_at,updated_at)
       values ('w1','wu1','f1','Fix the thing','Do it','WEBHOOK','ACTIVE',?,?)`,
    )
    .run(NOW, NOW);
  return { sqlite, db };
}

describe('recordOutbound: demo mode', () => {
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'outbox-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('records SIMULATED when no provider token is configured', async () => {
    const { db } = fixture();
    const result = await recordOutbound(db, {
      workItemId: 'w1',
      provider: 'slack',
      body: 'A reply to the channel',
      now: () => NOW,
    });

    expect(result.status).toBe('SIMULATED');
    const row = db.select().from(outboxMessages).all()[0]!;
    expect(row.status).toBe('SIMULATED');
    expect(row.error).toBeNull();
  });

  it('appends the simulated reply to the conversation', async () => {
    const { db } = fixture();
    await recordOutbound(db, {
      workItemId: 'w1',
      provider: 'slack',
      body: 'A reply to the channel',
      now: () => NOW,
    });

    const messages = db
      .select()
      .from(conversations)
      .where(eq(conversations.workItemId, 'w1'))
      .all();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.content).toContain('A reply to the channel');
    expect(messages[0]!.role).toBe('AGENT');
  });

  it('links the outbox row to the conversation message it produced', async () => {
    const { db } = fixture();
    await recordOutbound(db, {
      workItemId: 'w1',
      provider: 'slack',
      body: 'Hello',
      now: () => NOW,
    });
    const outbox = db.select().from(outboxMessages).all()[0]!;
    expect(outbox.conversationId).toBeTruthy();
    const message = db
      .select()
      .from(conversations)
      .where(eq(conversations.id, outbox.conversationId!))
      .get();
    expect(message).toBeDefined();
  });
});

describe('recordOutbound: a failing provider call', () => {
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'outbox-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('records FAILED and stores the error rather than swallowing it', async () => {
    const { db } = fixture();
    const result = await recordOutbound(db, {
      workItemId: 'w1',
      provider: 'slack',
      body: 'Hello',
      now: () => NOW,
      // A token is configured, so the send is attempted for real and fails.
      token: 'xoxb-test',
      send: async () => {
        throw new Error('slack said 500');
      },
    });

    expect(result.status).toBe('FAILED');
    const row = db.select().from(outboxMessages).all()[0]!;
    expect(row.status).toBe('FAILED');
    expect(row.error).toContain('slack said 500');
  });

  it('records SENT on a successful provider call', async () => {
    const { db } = fixture();
    const result = await recordOutbound(db, {
      workItemId: 'w1',
      provider: 'slack',
      body: 'Hello',
      now: () => NOW,
      token: 'xoxb-test',
      send: async () => undefined,
    });

    expect(result.status).toBe('SENT');
    expect(db.select().from(outboxMessages).all()[0]!.error).toBeNull();
  });

  it('surfaces a failed send to the caller as a status, not a thrown error', async () => {
    const { db } = fixture();
    // The work item's own run must not crash because a notification failed.
    await expect(
      recordOutbound(db, {
        workItemId: 'w1',
        provider: 'slack',
        body: 'Hello',
        now: () => NOW,
        token: 'xoxb-test',
        send: async () => {
          throw new Error('network down');
        },
      }),
    ).resolves.toMatchObject({ status: 'FAILED' });
  });
});

describe('listOutbound', () => {
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'outbox-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('lists a work item outbound messages newest first', async () => {
    const { db } = fixture();
    await recordOutbound(db, {
      workItemId: 'w1',
      provider: 'slack',
      body: 'first',
      now: () => '2026-01-01T00:00:00.000Z',
    });
    await recordOutbound(db, {
      workItemId: 'w1',
      provider: 'slack',
      body: 'second',
      now: () => '2026-01-01T00:01:00.000Z',
    });

    const rows = listOutbound(db, 'w1');
    expect(rows.map((row) => row.body)).toEqual(['second', 'first']);
  });

  it('scopes the list to one work item', async () => {
    const { sqlite, db } = fixture();
    sqlite
      .prepare(
        `insert into work_items (id,uid,factory_id,title,prompt,source_type,status,created_at,updated_at)
         values ('w2','wu2','f1','Other','Do it','WEBHOOK','ACTIVE',?,?)`,
      )
      .run(NOW, NOW);
    await recordOutbound(db, { workItemId: 'w1', provider: 'slack', body: 'a', now: () => NOW });
    await recordOutbound(db, { workItemId: 'w2', provider: 'slack', body: 'b', now: () => NOW });

    expect(listOutbound(db, 'w1')).toHaveLength(1);
    expect(listOutbound(db, 'w2')).toHaveLength(1);
  });
});
