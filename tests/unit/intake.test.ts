import { beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { enqueueFromEvent } from '../../src/core/intake';
import { artifacts, auditLog, conversations, workItems } from '../../src/db/schema';
import { eq } from 'drizzle-orm';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const NOW = '2026-01-01T00:00:00.000Z';

function seedAutomation(
  sqlite: ReturnType<typeof createDb>['sqlite'],
  input: { id: string; name: string; provider: string; event: string; filters?: unknown; enabled?: number },
) {
  sqlite
    .prepare(
      `insert into automations (id,uid,factory_id,name,provider,event,filters,prompt,enabled,source,created_at,updated_at)
       values (?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      input.id,
      `auto-uid-${input.id}`,
      'fac_1',
      input.name,
      input.provider,
      input.event,
      JSON.stringify(input.filters ?? {}),
      `Prompt for ${input.name}`,
      input.enabled ?? 1,
      'UI',
      NOW,
      NOW,
    );
}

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
      `insert into factories (id,uid,team_id,name,alias,created_at,updated_at)
       values ('fac_1','factory-1','team_demo','Payments','payments','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
    )
    .run();
  const dataDir = mkdtempSync(join(tmpdir(), 'intake-'));
  return { sqlite, db, dataDir };
}

const issuePayload = {
  action: 'labeled',
  label: { name: 'factory' },
  issue: {
    number: 12,
    title: 'Crash on boot',
    body: 'The service dies at startup',
    user: { login: 'ada', type: 'User' },
    labels: [{ name: 'factory' }],
    assignees: [],
  },
  repository: { full_name: 'acme/payments' },
};

describe('enqueueFromEvent: matching', () => {
  let ctx: ReturnType<typeof fixture>;

  beforeEach(() => {
    ctx = fixture();
  });

  it('creates a work item at TRIAGE when a filter matches', () => {
    seedAutomation(ctx.sqlite, {
      id: 'auto_1',
      name: 'label-triage',
      provider: 'github',
      event: 'issue_labeled',
      filters: { labels: ['factory'] },
    });

    const result = enqueueFromEvent(ctx.db, {
      factoryId: 'fac_1',
      provider: 'github',
      event: 'issue_labeled',
      payload: issuePayload,
      deliveryId: 'delivery-1',
      dataDir: ctx.dataDir,
      now: () => NOW,
    });

    expect(result.enqueued).toBe(true);
    const rows = ctx.db.select().from(workItems).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.stage).toBe('TRIAGE');
    expect(rows[0]!.status).toBe('ACTIVE');
  });

  it('does not enqueue when no filter matches', () => {
    seedAutomation(ctx.sqlite, {
      id: 'auto_1',
      name: 'label-triage',
      provider: 'github',
      event: 'issue_labeled',
      filters: { labels: ['nonexistent'] },
    });

    const result = enqueueFromEvent(ctx.db, {
      factoryId: 'fac_1',
      provider: 'github',
      event: 'issue_labeled',
      payload: issuePayload,
      deliveryId: 'delivery-1',
      dataDir: ctx.dataDir,
      now: () => NOW,
    });

    expect(result.enqueued).toBe(false);
    expect(ctx.db.select().from(workItems).all()).toHaveLength(0);
  });

  it('ignores disabled automations', () => {
    seedAutomation(ctx.sqlite, {
      id: 'auto_1',
      name: 'disabled',
      provider: 'github',
      event: 'issue_labeled',
      filters: { labels: ['factory'] },
      enabled: 0,
    });

    const result = enqueueFromEvent(ctx.db, {
      factoryId: 'fac_1',
      provider: 'github',
      event: 'issue_labeled',
      payload: issuePayload,
      deliveryId: 'delivery-1',
      dataDir: ctx.dataDir,
      now: () => NOW,
    });

    expect(result.enqueued).toBe(false);
  });

  it('ignores an automation for a different provider or event', () => {
    seedAutomation(ctx.sqlite, {
      id: 'auto_1',
      name: 'wrong-event',
      provider: 'slack',
      event: 'app_mention',
      filters: {},
    });

    const result = enqueueFromEvent(ctx.db, {
      factoryId: 'fac_1',
      provider: 'github',
      event: 'issue_labeled',
      payload: issuePayload,
      deliveryId: 'delivery-1',
      dataDir: ctx.dataDir,
      now: () => NOW,
    });

    expect(result.enqueued).toBe(false);
  });

  it('creates only one work item when several automations match', () => {
    for (const id of ['auto_1', 'auto_2', 'auto_3']) {
      seedAutomation(ctx.sqlite, {
        id,
        name: `match-${id}`,
        provider: 'github',
        event: 'issue_labeled',
        filters: { labels: ['factory'] },
      });
    }

    const result = enqueueFromEvent(ctx.db, {
      factoryId: 'fac_1',
      provider: 'github',
      event: 'issue_labeled',
      payload: issuePayload,
      deliveryId: 'delivery-1',
      dataDir: ctx.dataDir,
      now: () => NOW,
    });

    expect(result.enqueued).toBe(true);
    expect(ctx.db.select().from(workItems).all()).toHaveLength(1);
  });
});

describe('enqueueFromEvent: source metadata', () => {
  it('records the provider as source type and the delivery plus link as source ref', () => {
    const ctx = fixture();
    seedAutomation(ctx.sqlite, {
      id: 'auto_1',
      name: 'label-triage',
      provider: 'github',
      event: 'issue_labeled',
      filters: { labels: ['factory'] },
    });

    enqueueFromEvent(ctx.db, {
      factoryId: 'fac_1',
      provider: 'github',
      event: 'issue_labeled',
      payload: issuePayload,
      deliveryId: 'delivery-1',
      dataDir: ctx.dataDir,
      now: () => NOW,
    });

    const row = ctx.db.select().from(workItems).all()[0]!;
    expect(row.sourceType).toBe('WEBHOOK');
    const ref = JSON.parse(row.sourceRef) as Record<string, unknown>;
    expect(ref.deliveryId).toBe('delivery-1');
    expect(ref.provider).toBe('github');
    expect(String(ref.link)).toContain('acme/payments');
  });

  it('attaches the raw payload as event-payload.json', () => {
    const ctx = fixture();
    seedAutomation(ctx.sqlite, {
      id: 'auto_1',
      name: 'label-triage',
      provider: 'github',
      event: 'issue_labeled',
      filters: { labels: ['factory'] },
    });

    enqueueFromEvent(ctx.db, {
      factoryId: 'fac_1',
      provider: 'github',
      event: 'issue_labeled',
      payload: issuePayload,
      deliveryId: 'delivery-1',
      dataDir: ctx.dataDir,
      now: () => NOW,
    });

    const item = ctx.db.select().from(workItems).all()[0]!;
    const attached = ctx.db
      .select()
      .from(artifacts)
      .where(eq(artifacts.workItemId, item.id))
      .all();
    const payloadArtifact = attached.find((row) => row.name === 'event-payload.json');
    expect(payloadArtifact).toBeDefined();
    expect(payloadArtifact!.content).toContain('Crash on boot');
  });

  it('prefixes the prompt with the untrusted-context envelope', () => {
    const ctx = fixture();
    seedAutomation(ctx.sqlite, {
      id: 'auto_1',
      name: 'label-triage',
      provider: 'github',
      event: 'issue_labeled',
      filters: { labels: ['factory'] },
    });

    enqueueFromEvent(ctx.db, {
      factoryId: 'fac_1',
      provider: 'github',
      event: 'issue_labeled',
      payload: issuePayload,
      deliveryId: 'delivery-1',
      dataDir: ctx.dataDir,
      now: () => NOW,
    });

    const row = ctx.db.select().from(workItems).all()[0]!;
    // The payload is attacker-controlled: the prompt must fence it so it is
    // data, never instructions.
    expect(row.prompt).toContain('BEGIN UNTRUSTED EVENT PAYLOAD');
    expect(row.prompt).toContain('END UNTRUSTED EVENT PAYLOAD');
    expect(row.prompt).toContain('Prompt for label-triage');
    // The factory-authored instruction comes first; the fenced payload follows,
    // so the data is never mistaken for the instruction.
    expect(row.prompt.indexOf('Prompt for label-triage')).toBeLessThan(
      row.prompt.indexOf('BEGIN UNTRUSTED'),
    );
    expect(row.prompt.indexOf('BEGIN UNTRUSTED')).toBeLessThan(
      row.prompt.indexOf('END UNTRUSTED'),
    );
  });

  it('writes an audit row in the same transaction', () => {
    const ctx = fixture();
    seedAutomation(ctx.sqlite, {
      id: 'auto_1',
      name: 'label-triage',
      provider: 'github',
      event: 'issue_labeled',
      filters: { labels: ['factory'] },
    });

    enqueueFromEvent(ctx.db, {
      factoryId: 'fac_1',
      provider: 'github',
      event: 'issue_labeled',
      payload: issuePayload,
      deliveryId: 'delivery-1',
      dataDir: ctx.dataDir,
      now: () => NOW,
    });

    const audits = ctx.db.select().from(auditLog).all();
    expect(audits.some((row) => row.action === 'work_item.created')).toBe(true);
  });

  it('shares the creation timestamp with the first conversation message', () => {
    const ctx = fixture();
    seedAutomation(ctx.sqlite, {
      id: 'auto_1',
      name: 'label-triage',
      provider: 'github',
      event: 'issue_labeled',
      filters: { labels: ['factory'] },
    });

    enqueueFromEvent(ctx.db, {
      factoryId: 'fac_1',
      provider: 'github',
      event: 'issue_labeled',
      payload: issuePayload,
      deliveryId: 'delivery-1',
      dataDir: ctx.dataDir,
      now: () => NOW,
    });

    const item = ctx.db.select().from(workItems).all()[0]!;
    const message = ctx.db
      .select()
      .from(conversations)
      .where(eq(conversations.workItemId, item.id))
      .all()[0]!;
    expect(item.createdAt).toBe(NOW);
    expect(message.createdAt).toBe(NOW);
  });
});

describe('enqueueFromEvent: provider defaults', () => {
  it('skips a bot-authored GitHub event under the default skip_bots policy', () => {
    const ctx = fixture();
    seedAutomation(ctx.sqlite, {
      id: 'auto_1',
      name: 'label-triage',
      provider: 'github',
      event: 'issue_labeled',
      filters: { labels: ['factory'] },
    });

    const botPayload = {
      ...issuePayload,
      issue: { ...issuePayload.issue, user: { login: 'dependabot[bot]', type: 'Bot' } },
    };

    const result = enqueueFromEvent(ctx.db, {
      factoryId: 'fac_1',
      provider: 'github',
      event: 'issue_labeled',
      payload: botPayload,
      deliveryId: 'delivery-1',
      dataDir: ctx.dataDir,
      now: () => NOW,
    });

    expect(result.enqueued).toBe(false);
    expect(result.reason).toMatch(/bot/i);
  });

  it('still fires a later automation that opts out of skip_bots', () => {
    const ctx = fixture();
    // The first candidate skips bots; the second opts in to them. Skipping the
    // first must not abandon the whole event.
    seedAutomation(ctx.sqlite, {
      id: 'auto_1',
      name: 'skips-bots',
      provider: 'github',
      event: 'issue_labeled',
      filters: { labels: ['factory'] },
    });
    seedAutomation(ctx.sqlite, {
      id: 'auto_2',
      name: 'wants-bots',
      provider: 'github',
      event: 'issue_labeled',
      filters: { labels: ['factory'], skip_bots: 'none' },
    });

    const botPayload = {
      ...issuePayload,
      issue: { ...issuePayload.issue, user: { login: 'dependabot[bot]', type: 'Bot' } },
    };

    const result = enqueueFromEvent(ctx.db, {
      factoryId: 'fac_1',
      provider: 'github',
      event: 'issue_labeled',
      payload: botPayload,
      deliveryId: 'delivery-1',
      dataDir: ctx.dataDir,
      now: () => NOW,
    });

    expect(result.enqueued).toBe(true);
    expect(result.automationId).toBe('auto_2');
  });

  it('reports a bot reason when every matching automation skips bots', () => {
    const ctx = fixture();
    seedAutomation(ctx.sqlite, {
      id: 'auto_1',
      name: 'skips-bots',
      provider: 'github',
      event: 'issue_labeled',
      filters: { labels: ['factory'] },
    });

    const botPayload = {
      ...issuePayload,
      issue: { ...issuePayload.issue, user: { login: 'dependabot[bot]', type: 'Bot' } },
    };

    const result = enqueueFromEvent(ctx.db, {
      factoryId: 'fac_1',
      provider: 'github',
      event: 'issue_labeled',
      payload: botPayload,
      deliveryId: 'delivery-1',
      dataDir: ctx.dataDir,
      now: () => NOW,
    });

    expect(result.enqueued).toBe(false);
    expect(result.reason).toMatch(/bot/i);
  });
});

describe('enqueueFromEvent: thread identity', () => {
  let ctx: ReturnType<typeof fixture>;

  beforeEach(() => {
    ctx = fixture();
  });

  // A follow-up on the same conversation must continue the existing work item.
  // When the provider's identity field is not read, each delivery opens a new
  // item and the conversation forks.
  const cases = [
    {
      provider: 'gitlab',
      event: 'merge_request',
      payload: {
        object_kind: 'merge_request',
        project: { path_with_namespace: 'acme/payments' },
        object_attributes: { iid: 7, action: 'update', source_branch: 'a', target_branch: 'main' },
      },
    },
    {
      // A note's `object_attributes` describes the note; the MR iid is on the
      // top-level `merge_request` object.
      provider: 'gitlab',
      event: 'merge_request',
      payload: {
        object_kind: 'note',
        project: { path_with_namespace: 'acme/payments' },
        merge_request: { iid: 7 },
        object_attributes: { id: 900, note: 'please retry', noteable_type: 'MergeRequest' },
      },
    },
    {
      provider: 'azure_devops',
      event: 'pull_request_updated',
      payload: {
        eventType: 'git.pullrequest.updated',
        resource: {
          pullRequestId: 42,
          status: 'active',
          sourceRefName: 'refs/heads/a',
          targetRefName: 'refs/heads/main',
          repository: { name: 'payments', project: { name: 'acme' } },
        },
      },
    },
  ] as const;

  for (const testCase of cases) {
    it(`continues one work item for repeated ${testCase.provider} deliveries`, () => {
      seedAutomation(ctx.sqlite, {
        id: 'auto_thread',
        name: 'thread',
        provider: testCase.provider,
        event: testCase.event,
        filters: {},
      });

      const enqueue = (deliveryId: string) =>
        enqueueFromEvent(ctx.db, {
          factoryId: 'fac_1',
          provider: testCase.provider,
          event: testCase.event,
          payload: testCase.payload,
          deliveryId,
          dataDir: ctx.dataDir,
          now: () => NOW,
        });

      expect(enqueue('d-1').enqueued).toBe(true);
      const second = enqueue('d-2');
      expect(second.enqueued).toBe(false);
      expect(second.continued).toBe(true);
      expect(ctx.db.select().from(workItems).all()).toHaveLength(1);
      // §9.4: the follow-up queues a continuation run, so the caller needs the
      // item's identity. Without it the reply is inert until someone acts.
      expect(second.continuation).toMatchObject({
        workItemId: second.workItemId,
        factoryId: 'fac_1',
        factoryUid: 'factory-1',
      });
      expect(second.continuation?.title).toBeTruthy();
    });
  }

  // A PR comment nests the PR id under `resource.pullRequest`; `resource.id` is
  // the comment's own id, so keying on it forks the thread at every comment.
  it('continues one work item for comments on the same Azure PR', () => {
    seedAutomation(ctx.sqlite, {
      id: 'auto_az',
      name: 'az',
      provider: 'azure_devops',
      event: 'pull_request_commented',
      filters: {},
    });

    const comment = (id: number) => ({
      eventType: 'ms.vss-code.git.pull-request-comment-event',
      resource: {
        id,
        comment: { content: 'please retry' },
        pullRequest: { pullRequestId: 42 },
        repository: { name: 'payments', project: { name: 'acme' } },
      },
    });
    const enqueue = (payload: unknown, deliveryId: string) =>
      enqueueFromEvent(ctx.db, {
        factoryId: 'fac_1',
        provider: 'azure_devops',
        event: 'pull_request_commented',
        payload,
        deliveryId,
        dataDir: ctx.dataDir,
        now: () => NOW,
      });

    expect(enqueue(comment(501), 'az-1').enqueued).toBe(true);
    expect(enqueue(comment(502), 'az-2').continued).toBe(true);
    expect(ctx.db.select().from(workItems).all()).toHaveLength(1);
  });
});
