import { describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { createWorkItem } from '../../src/core/work-items';
import { openLocalPr, recordHumanPush } from '../../src/core/pull-requests';
import { EventBus } from '../../src/server/events';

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
});
