import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { auditLog, runEvents, runs, scorerResults } from '../../src/db/schema';
import { createWorkItem } from '../../src/core/work-items';
import { enqueueRun, getRun } from '../../src/core/runs';
import { runOnce, type WorkerDeps } from '../../src/core/orchestrator/worker';
import { EventBus } from '../../src/server/events';
import { loadConfig, type Config } from '../../src/shared/config';
import { createSecret } from '../../src/core/secrets';
import { deriveKey } from '../../src/core/crypto';
import { listArtifactsForRun } from '../../src/core/artifacts';
import { failureLog } from '../../src/core/harness/live/failure';
import {
  createScorer,
  dispatchScorer,
  maybeSample,
  type ScorerJudgeConfig,
} from '../../src/core/scorers';
import { AppError } from '../../src/shared/errors';
import type { Db } from '../../src/db/client';
import type { DomainEvent } from '../../src/shared/types';

const START = '2026-01-01T00:00:00.000Z';
const AGENT_SECRET = 'agent-secret-1a2b3c4d5e6f';

/**
 * Every `SecretField` in `src/shared/config.ts`, expressed as the environment
 * variable `loadConfig` reads. The values are distinct so a test can prove each
 * one is redacted on its own.
 */
const ENV_SECRETS = {
  SESSION_SECRET: 'session-secret-1a2b3c4d5e6f',
  FACTORY_SECRET_KEY: '9f'.repeat(32),
  OPENAI_API_KEY: 'sk-openai-env-1a2b3c4d5e6f',
  ANTHROPIC_API_KEY: 'sk-ant-env-1a2b3c4d5e6f',
  OPENHANDS_API_KEY: 'oh-env-1a2b3c4d5e6f',
  GITHUB_TOKEN: 'ghp-env-1a2b3c4d5e6f',
  GITHUB_WEBHOOK_SECRET: 'gh-webhook-env-1a2b3c4d5e6f',
  SLACK_SIGNING_SECRET: 'slack-signing-env-1a2b3c4d5e6f',
  SLACK_BOT_TOKEN: 'xoxb-slack-env-1a2b3c4d5e6f',
  LINEAR_API_KEY: 'lin-api-env-1a2b3c4d5e6f',
  LINEAR_WEBHOOK_SECRET: 'lin-webhook-env-1a2b3c4d5e6f',
  JIRA_WEBHOOK_SECRET: 'jira-webhook-env-1a2b3c4d5e6f',
  JIRA_API_TOKEN: 'jira-api-env-1a2b3c4d5e6f',
  GITLAB_TOKEN: 'glpat-env-1a2b3c4d5e6f',
  GITLAB_WEBHOOK_SECRET: 'gitlab-webhook-env-1a2b3c4d5e6f',
  AZURE_DEVOPS_TOKEN: 'azdo-env-1a2b3c4d5e6f',
  AZURE_DEVOPS_WEBHOOK_SECRET: 'azdo-webhook-env-1a2b3c4d5e6f',
  TEAMS_WEBHOOK_URL: 'https://teams.example.test/teams-webhook-env-1a2b3c4d5e6f',
} as const;

const SECRET_VALUES = [AGENT_SECRET, ...Object.values(ENV_SECRETS)];

const LABELS = [
  { value: 'poor', description: '', score: 0 },
  { value: 'fair', description: '', score: 0.5 },
  { value: 'good', description: '', score: 0.75 },
  { value: 'excellent', description: '', score: 1 },
];

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function loadRedactionConfig(): Config {
  for (const [key, value] of Object.entries({ ...ENV_SECRETS, LIVE_MODE: 'true', OPENAI_MODEL: 'gpt-redaction-test' })) {
    vi.stubEnv(key, value);
  }
  return loadConfig();
}

function stubFetch(reply: () => Response): void {
  vi.stubGlobal('fetch', vi.fn(async () => reply()));
}

function completion(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

interface WorkerFixture {
  sqlite: ReturnType<typeof createDb>['sqlite'];
  db: Db;
  events: EventBus;
  dataDir: string;
}

function workerFixture(): WorkerFixture {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  const dataDir = mkdtempSync(join(tmpdir(), 'live-redaction-'));
  sqlite.exec(`
    insert into teams (id,name,slug,created_at) values ('team_demo','Acme','acme','${START}');
    insert into users (id,name,email,password_hash,avatar_color,created_at)
      values ('usr_1','Ada','ada@acme.dev','x','#000','${START}');
    insert into factories (id,uid,team_id,name,alias,created_at,updated_at)
      values ('fac_1','${randomUUID()}','team_demo','Payments','payments','${START}','${START}');
    insert into agents (id,uid,factory_id,name,display_name,agent_type,harness,created_at,updated_at)
      values ('agt_impl','${randomUUID()}','fac_1','implementer','Implementer','IMPLEMENT','openai','${START}','${START}');
  `);
  cleanups.push(() => {
    sqlite.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { sqlite, db, events: new EventBus(), dataDir };
}

interface JudgeFixture {
  sqlite: ReturnType<typeof createDb>['sqlite'];
  db: Db;
  addRun(id: string): string;
  secretKey: string;
}

function judgeFixture(): JudgeFixture {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  sqlite.exec(`
    insert into teams (id,name,slug,created_at) values ('team_demo','Acme','acme','${START}');
    insert into users (id,name,email,password_hash,avatar_color,created_at)
      values ('usr_1','Ada','ada@acme.dev','x','#000','${START}');
    insert into factories (id,uid,team_id,name,alias,created_at,updated_at)
      values ('fac_1','${randomUUID()}','team_demo','Payments','payments','${START}','${START}');
    insert into agents (id,uid,factory_id,name,display_name,agent_type,created_at,updated_at)
      values ('agt_impl','${randomUUID()}','fac_1','implementer','Implementer','IMPLEMENT','${START}','${START}');
    insert into work_items (id,uid,factory_id,title,prompt,created_at,updated_at)
      values ('wi_1','${randomUUID()}','fac_1','Work','Do the work','${START}','${START}');
  `);
  const secretKey = ENV_SECRETS.FACTORY_SECRET_KEY;
  const secret = createSecret(db, {
    teamId: 'team_demo',
    factoryId: 'fac_1',
    name: 'IMPLEMENTER_TOKEN',
    value: AGENT_SECRET,
    actorUserId: null,
    key: deriveKey(secretKey),
  });
  sqlite.prepare("update agents set auth_secret_id = ? where id = 'agt_impl'").run(secret.id);

  function addRun(id: string): string {
    sqlite
      .prepare(
        `insert into runs (id,uid,factory_id,work_item_id,agent_id,title,prompt,stage,status,
           source,harness,model,cost_cents,queued_at,finished_at,created_at,updated_at,metadata)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        randomUUID(),
        'fac_1',
        'wi_1',
        'agt_impl',
        id,
        id,
        'IMPLEMENT',
        'SUCCEEDED',
        'MANUAL',
        'openai',
        'gpt-5',
        10,
        START,
        START,
        START,
        START,
        '{}',
      );
    return getRun(db, id)!.id;
  }

  cleanups.push(() => sqlite.close());
  return { sqlite, db, addRun, secretKey };
}

function makeScorer(db: Db) {
  return createScorer(db, {
    factoryId: 'fac_1',
    name: 'Quality',
    labels: LABELS,
    passingScore: 0.5,
    samplingRate: 100,
    agentNames: ['implementer'],
    model: 'judge-model',
    instructions: 'Grade strictly against the labels.',
  });
}

function judgeConfig(secretKey: string): ScorerJudgeConfig {
  return {
    liveMode: true,
    openaiBaseUrl: 'https://judge.test/v1',
    openaiApiKey: 'sk-judge-api-key',
    secretKey,
  };
}

describe('live redaction audit', () => {
  it('persists a redacted provider error body and keeps every key out of the run record', async () => {
    const f = workerFixture();
    const config = loadRedactionConfig();
    const secretKey = config.secretKey;
    if (!secretKey) throw new Error('test config must set FACTORY_SECRET_KEY');
    const secret = createSecret(f.db, {
      teamId: 'team_demo',
      factoryId: 'fac_1',
      name: 'IMPLEMENTER_TOKEN',
      value: AGENT_SECRET,
      actorUserId: null,
      key: deriveKey(secretKey),
    });
    f.sqlite.prepare("update agents set auth_secret_id = ? where id = 'agt_impl'").run(secret.id);

    const item = createWorkItem(f.db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Refund rounding',
      prompt: 'Fix the refunds rounding bug.',
    });
    enqueueRun(f.db, f.events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      agentId: 'agt_impl',
      stage: 'IMPLEMENT',
      title: 'Implement',
      prompt: item.prompt,
    });

    const published: DomainEvent[] = [];
    f.events.subscribe((event) => published.push(event));

    const body = JSON.stringify({
      error: { message: `provider rejected ${SECRET_VALUES.join(' ')}` },
    });
    for (const value of SECRET_VALUES) expect(body).toContain(value);
    stubFetch(() => new Response(body, { status: 500 }));

    const deps: WorkerDeps = {
      db: f.db,
      events: f.events,
      dataDir: f.dataDir,
      secretKey,
      allowCommands: true,
      demoSpeed: 0,
      keepWorkspaces: false,
      runTimeoutMs: 60_000,
      liveMode: true,
      config,
    };
    const finished = await runOnce(deps);
    expect(finished?.status).toBe('FAILED');
    const runId = finished?.id;
    if (!runId) throw new Error('the worker did not finish a run');

    // The provider error body is persisted as evidence, redacted.
    const log = listArtifactsForRun(f.db, runId).find((artifact) => artifact.kind === 'LOG');
    const logContent = log?.content ?? '';
    expect(logContent).toContain('provider rejected');
    expect(logContent).toContain('***');
    expect(logContent.match(/\*\*\*/g)?.length ?? 0).toBeGreaterThanOrEqual(SECRET_VALUES.length);
    for (const value of SECRET_VALUES) expect(logContent).not.toContain(value);

    const eventText = JSON.stringify(
      f.db.select().from(runEvents).where(eq(runEvents.runId, runId)).all(),
    );
    for (const value of SECRET_VALUES) expect(eventText).not.toContain(value);

    const auditText = JSON.stringify(f.db.select().from(auditLog).all());
    for (const value of SECRET_VALUES) expect(auditText).not.toContain(value);

    const row = f.db.select().from(runs).where(eq(runs.id, runId)).get();
    expect(row?.error).toBeTruthy();
    for (const value of SECRET_VALUES) expect(row?.error ?? '').not.toContain(value);

    const publishedText = JSON.stringify(published);
    for (const value of SECRET_VALUES) expect(publishedText).not.toContain(value);
  });

  it('redacts a decrypted agent secret echoed in a verdict before it is persisted', async () => {
    const f = judgeFixture();
    makeScorer(f.db);
    const runId = f.addRun('run_1');
    stubFetch(() =>
      completion(
        JSON.stringify({ classification: 'good', reasoning: `checked with ${AGENT_SECRET}` }),
      ),
    );

    const results = await maybeSample(f.db, getRun(f.db, runId)!, judgeConfig(f.secretKey));

    expect(results).toHaveLength(1);
    expect(results[0]?.reasoning).toContain('***');
    expect(results[0]?.reasoning).not.toContain(AGENT_SECRET);
    const persisted = f.db
      .select()
      .from(scorerResults)
      .where(eq(scorerResults.runId, runId))
      .get();
    expect(persisted?.reasoning).toContain('***');
    expect(persisted?.reasoning).not.toContain(AGENT_SECRET);
  });

  it('redacts a provider error body before throwing an AppError', async () => {
    const f = judgeFixture();
    const scorer = makeScorer(f.db);
    const runId = f.addRun('run_1');
    stubFetch(() => new Response(`provider rejected ${AGENT_SECRET}`, { status: 401 }));

    const caught: unknown = await dispatchScorer(f.db, scorer.id, runId, null, judgeConfig(f.secretKey)).catch(
      (error: unknown) => error,
    );

    expect(caught).toBeInstanceOf(AppError);
    const message = caught instanceof Error ? caught.message : String(caught);
    expect(message).toContain('***');
    expect(message).not.toContain(AGENT_SECRET);
    expect(
      f.db.select().from(scorerResults).where(eq(scorerResults.runId, runId)).all(),
    ).toHaveLength(0);
  });

  it('caps a large failure transcript while keeping the redacted error', () => {
    const log = failureLog(
      Array.from({ length: 10 }, () => 'x'.repeat(20_000)),
      `provider rejected ${AGENT_SECRET}`,
      [AGENT_SECRET],
    );

    expect(log.content).toContain('[earlier transcript truncated]');
    expect(log.content).toContain('***');
    expect(log.content).not.toContain(AGENT_SECRET);
    expect(log.content.length).toBeLessThan(110_000);
  });

  it('fails closed when the run agent secret cannot be decrypted for redaction', async () => {
    const f = judgeFixture();
    const scorer = makeScorer(f.db);
    const runId = f.addRun('run_1');
    stubFetch(() => completion(JSON.stringify({ classification: 'good', reasoning: 'ok' })));

    const caught: unknown = await dispatchScorer(
      f.db,
      scorer.id,
      runId,
      null,
      judgeConfig('ab'.repeat(32)),
    ).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(AppError);
    const message = caught instanceof Error ? caught.message : String(caught);
    expect(message).toContain('could not be decrypted');
    expect(message).not.toContain(AGENT_SECRET);
    expect(
      f.db.select().from(scorerResults).where(eq(scorerResults.runId, runId)).all(),
    ).toHaveLength(0);
  });
});
