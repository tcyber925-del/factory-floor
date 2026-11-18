import { describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { createWorkItem } from '../../src/core/work-items';
import { openLocalPr, recordHumanPush, updatePrStatus } from '../../src/core/pull-requests';
import { auditLog } from '../../src/db/schema';
import { EventBus } from '../../src/server/events';
import type { DomainEvent } from '../../src/shared/types';

function fixture() {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  sqlite
    .prepare(
      "insert into teams (id,name,slug,created_at) values ('team_demo','Acme','acme','2026-01-01T00:00:00.000Z')",
    )
    .run();
  sqlite
    .prepare(
      "insert into users (id,name,email,password_hash,avatar_color,created_at) values ('usr_1','Ada','ada@acme.dev','x','#000','2026-01-01T00:00:00.000Z')",
    )
    .run();
  sqlite
    .prepare(
      `insert into factories (id,uid,team_id,name,alias,created_at,updated_at)
       values ('fac_1','factory-1','team_demo','Payments','payments','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
    )
    .run();
  sqlite
    .prepare(
      `insert into repositories (id,factory_id,owner,name,code_forge,default_branch,is_primary,created_at)
       values ('repo_1','fac_1','acme','payments','GITHUB','main',1,'2026-01-01T00:00:00.000Z')`,
    )
    .run();
  const item = createWorkItem(db, {
    factoryId: 'fac_1',
    requesterUserId: 'usr_1',
    title: 'Ship it',
    prompt: 'Ship the thing',
  });
  return { sqlite, db, events: new EventBus(), item };
}

describe('pull requests', () => {
  it('records a human push as authorType HUMAN without throwing', () => {
    const { sqlite, db, events, item } = fixture();
    const pr = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    expect(pr.authorType).toBe('AGENT');
    const pushed = recordHumanPush(db, pr.id);
    expect(pushed.authorType).toBe('HUMAN');
    expect(pushed.humanPushCount).toBe(1);
    sqlite.close();
  });

  it('numbers PRs per repository and creates them as DRAFT', () => {
    const { sqlite, db, events, item } = fixture();
    const first = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'First',
      branch: 'factory/first',
      baseBranch: 'main',
    });
    const second = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Second',
      branch: 'factory/second',
      baseBranch: 'main',
    });
    expect(first.number).toBe(1);
    expect(second.number).toBe(2);
    expect(first.status).toBe('DRAFT');
    expect(second.status).toBe('DRAFT');
    sqlite.close();
  });

  it('publishes pr.updated on create', () => {
    const { sqlite, db, events, item } = fixture();
    const seen: DomainEvent[] = [];
    events.subscribe((event) => seen.push(event));
    const pr = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    const published = seen.filter((event) => event.type === 'pr.updated');
    expect(published).toHaveLength(1);
    expect(published[0]!.data).toMatchObject({ prUid: pr.uid, number: pr.number, status: 'DRAFT' });
    sqlite.close();
  });

  it('increments human_push_count and audits each push', () => {
    const { sqlite, db, events, item } = fixture();
    const pr = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    recordHumanPush(db, pr.id);
    const pushed = recordHumanPush(db, pr.id);
    expect(pushed.humanPushCount).toBe(2);
    const audited = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'pull_request.human_push' && row.subjectId === pr.id);
    expect(audited).toHaveLength(2);
    sqlite.close();
  });

  it('audits an updatePrStatus transition in the same transaction', () => {
    const { sqlite, db, events, item } = fixture();
    const pr = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    const updated = updatePrStatus(db, events, pr.id, 'OPEN');
    expect(updated.status).toBe('OPEN');
    const audited = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'pull_request.status_changed' && row.subjectId === pr.id);
    expect(audited).toHaveLength(1);
    sqlite.close();
  });
});
