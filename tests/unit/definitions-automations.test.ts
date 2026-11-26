import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { closeApp, loginAs, makeApp, type TestContext } from '../api/helpers';
import { automationSchedules, automations, webhookEndpoints } from '../../src/db/schema';

const baseTree = (overrides: Record<string, string | null> = {}): Array<{ path: string; content: string }> => {
  const tree: Record<string, string> = {
    'factory.yaml': `schemaVersion: v1alpha1
name: payments
description: Payments factory
alias: payments
credentialStrategy: EXECUTOR
repositories:
  - owner: acme
    name: payments-api
agentDefaults:
  model: auto
`,
    'agents/foreman/agent.md': `---
description: Coordinates work.
agentType: FOREMAN
model: auto
---
# Foreman

Coordinate the work.
`,
    'agents/implementer/agent.md': `---
description: Implements work.
agentType: IMPLEMENT
model: auto
---
# Implement

Make the change.
`,
    'automations/triage-bug/automation.md': `---
displayName: Triage bugs
enabled: true
agent: implementer
triggers:
  - provider: github
    event: issue_labeled
    filter:
      labels:
        - bug
---
Triage the labeled bug and open a fix.
`,
  };
  const merged: Record<string, string> = { ...tree };
  for (const [path, content] of Object.entries(overrides)) {
    if (content === null) delete merged[path];
    else merged[path] = content;
  }
  return Object.entries(merged).map(([path, content]) => ({ path, content }));
};

async function applyTree(ctx: TestContext, cookie: string, files: Array<{ path: string; content: string }>) {
  return ctx.app.inject({
    method: 'PUT',
    url: '/api/app/factories/demo-payments/definition',
    headers: { cookie },
    payload: { files },
  });
}

function automationsOf(ctx: TestContext) {
  return ctx.db
    .select()
    .from(automations)
    .where(eq(automations.factoryId, 'fac_demo_payments'))
    .all();
}

describe('automations as definitions', () => {
  const ctxs: TestContext[] = [];
  afterEach(async () => {
    for (const ctx of ctxs.splice(0)) await closeApp(ctx);
  });

  it('creates an automation row with source DEFINITION', async () => {
    const ctx = await makeApp();
    ctxs.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const response = await applyTree(ctx, cookie, baseTree());
    expect(response.statusCode).toBe(200);

    const rows = automationsOf(ctx);
    const created = rows.find((row) => row.name === 'triage-bug');
    expect(created).toBeDefined();
    expect(created!.source).toBe('DEFINITION');
    expect(created!.provider).toBe('github');
    expect(created!.event).toBe('issue_labeled');
    expect(created!.enabled).toBe(true);
  });

  it('uses the Markdown body as the prompt', async () => {
    const ctx = await makeApp();
    ctxs.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    await applyTree(ctx, cookie, baseTree());

    const created = automationsOf(ctx).find((row) => row.name === 'triage-bug')!;
    expect(created.prompt).toContain('Triage the labeled bug');
  });

  it('carries the trigger filter onto the row', async () => {
    const ctx = await makeApp();
    ctxs.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    await applyTree(ctx, cookie, baseTree());

    const created = automationsOf(ctx).find((row) => row.name === 'triage-bug')!;
    expect(JSON.parse(created.filters)).toEqual({ labels: ['bug'] });
  });

  it('removes the row when the automation leaves the tree', async () => {
    const ctx = await makeApp();
    ctxs.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    await applyTree(ctx, cookie, baseTree());
    expect(automationsOf(ctx).some((row) => row.name === 'triage-bug')).toBe(true);

    const response = await applyTree(ctx, cookie, baseTree({ 'automations/triage-bug/automation.md': null }));
    expect(response.statusCode).toBe(200);
    expect(automationsOf(ctx).some((row) => row.name === 'triage-bug')).toBe(false);
  });

  it('still rejects an automation that references an unknown agent', async () => {
    const ctx = await makeApp();
    ctxs.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const response = await applyTree(
      ctx,
      cookie,
      baseTree({
        'automations/triage-bug/automation.md': `---
displayName: Triage bugs
agent: does-not-exist
triggers:
  - provider: github
    event: issue_labeled
---
Triage it.
`,
      }),
    );

    expect(response.statusCode).toBe(422);
    // Failures use the project's error envelope: details.issues.
    const issues = (response.json() as { error: { details: { issues: Array<{ message: string }> } } })
      .error.details.issues;
    expect(issues.map((entry) => entry.message).join(' | ')).toContain('unknown agent');
    expect(automationsOf(ctx).some((row) => row.name === 'triage-bug')).toBe(false);
  });

  it('splits a multi-trigger automation into one row per trigger', async () => {
    const ctx = await makeApp();
    ctxs.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    await applyTree(
      ctx,
      cookie,
      baseTree({
        'automations/triage-bug/automation.md': `---
displayName: Triage bugs
agent: implementer
triggers:
  - provider: github
    event: issue_labeled
  - provider: jira
    event: issue_labeled
---
Triage the labeled bug.
`,
      }),
    );

    const rows = automationsOf(ctx).filter((row) => row.name.startsWith('triage-bug'));
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.provider).sort()).toEqual(['github', 'jira']);
    // Both rows carry the same prompt: one automation, two entry points.
    expect(new Set(rows.map((row) => row.prompt)).size).toBe(1);
  });

  it('creates a schedule row with a computed next run for a cron trigger', async () => {
    const ctx = await makeApp();
    ctxs.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    await applyTree(
      ctx,
      cookie,
      baseTree({
        'automations/nightly/automation.md': `---
displayName: Nightly sweep
agent: implementer
triggers:
  - provider: schedule
    event: cron_fired
    schedule:
      cron: "0 3 * * *"
---
Sweep the backlog.
`,
      }),
    );

    const row = automationsOf(ctx).find((entry) => entry.name === 'nightly')!;
    expect(row.provider).toBe('schedule');
    const schedule = ctx.db
      .select()
      .from(automationSchedules)
      .where(eq(automationSchedules.automationId, row.id))
      .get();
    expect(schedule).toBeDefined();
    expect(schedule!.cron).toBe('0 3 * * *');
    // A schedule with no next run is one the scheduler never claims.
    expect(schedule!.nextRunAt).toBeTruthy();
    expect(Date.parse(schedule!.nextRunAt)).toBeGreaterThan(0);
  });

  // A save used to delete every DEFINITION row and re-insert it, which moved
  // the uid, cascaded the delivery log away, and reset schedule history.
  it('keeps definition automation, schedule, and webhook identity across a save', async () => {
    const ctx = await makeApp();
    ctxs.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const tree = baseTree({
      'automations/triage-bug/automation.md': `---
displayName: Triage bugs
enabled: true
agent: implementer
triggers:
  - provider: schedule
    event: cron_fired
    schedule:
      cron: "0 9 * * *"
---
Triage the labeled bug and open a fix.
`,
      'webhooks/build-hook.yaml': 'secretName: BUILD_HOOK\n',
    });

    expect((await applyTree(ctx, cookie, tree)).statusCode).toBe(200);

    const automation = automationsOf(ctx).find((row) => row.name === 'triage-bug');
    expect(automation).toBeDefined();
    const endpoint = ctx.db
      .select()
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.factoryId, 'fac_demo_payments'))
      .all()
      .find((row) => row.name === 'build-hook');
    expect(endpoint).toBeDefined();

    const schedule = ctx.db
      .select()
      .from(automationSchedules)
      .where(eq(automationSchedules.automationId, automation!.id))
      .get();
    expect(schedule).toBeDefined();

    // Mark history that a delete-and-recreate would erase.
    ctx.sqlite
      .prepare(`update automation_schedules set last_run_at = ? where id = ?`)
      .run('2026-01-01T09:00:00.000Z', schedule!.id);

    // A save that changes nothing about them (only the factory description).
    expect(
      (
        await applyTree(
          ctx,
          cookie,
          baseTree({
            'automations/triage-bug/automation.md': `---
displayName: Triage bugs
enabled: true
agent: implementer
triggers:
  - provider: schedule
    event: cron_fired
    schedule:
      cron: "0 9 * * *"
---
Triage the labeled bug and open a fix.
`,
            'webhooks/build-hook.yaml': 'secretName: BUILD_HOOK\n',
          }),
        )
      ).statusCode,
    ).toBe(200);

    const after = automationsOf(ctx).find((row) => row.name === 'triage-bug');
    expect(after!.id).toBe(automation!.id);
    expect(after!.uid).toBe(automation!.uid);
    expect(after!.createdAt).toBe(automation!.createdAt);

    const afterSchedule = ctx.db
      .select()
      .from(automationSchedules)
      .where(eq(automationSchedules.automationId, automation!.id))
      .get();
    expect(afterSchedule!.id).toBe(schedule!.id);
    expect(afterSchedule!.lastRunAt).toBe('2026-01-01T09:00:00.000Z');

    const afterEndpoint = ctx.db
      .select()
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.factoryId, 'fac_demo_payments'))
      .all()
      .find((row) => row.name === 'build-hook');
    expect(afterEndpoint!.id).toBe(endpoint!.id);
    expect(afterEndpoint!.uid).toBe(endpoint!.uid);
  });

  it('creates a webhook endpoint from a definition file', async () => {
    const ctx = await makeApp();
    ctxs.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    await applyTree(
      ctx,
      cookie,
      baseTree({
        'webhooks/github-issues.yaml': `secretName: GITHUB_WEBHOOK
authMode: signature
signatureScheme: github
enabled: true
`,
      }),
    );

    const endpoint = ctx.db
      .select()
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.factoryId, 'fac_demo_payments'))
      .all()
      .find((row) => row.name === 'github-issues');
    expect(endpoint).toBeDefined();
    expect(endpoint!.source).toBe('DEFINITION');
    expect(endpoint!.authMode).toBe('signature');
    expect(endpoint!.signatureScheme).toBe('github');
    // The secret is named, never inlined into the tree or the row.
    expect(endpoint!.secretName).toBe('GITHUB_WEBHOOK');
  });

  it('refuses a provider-named webhook from an editor, through the definition', async () => {
    const ctx = await makeApp();
    ctxs.push(ctx);
    const cookie = await loginAs(ctx.app, 'lin@acme.dev');

    const response = await applyTree(
      ctx,
      cookie,
      baseTree({ 'webhooks/github.yaml': 'secretName: GITHUB_WEBHOOK\n' }),
    );

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('not_authorized');
    // The demo seed's own tree may have endpoints; the reserved name must not appear.
    expect(
      ctx.db
        .select()
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.factoryId, 'fac_demo_payments'))
        .all()
        .map((row) => row.name),
    ).not.toContain('github');
  });

  it('lets an admin declare a provider-named webhook in the definition', async () => {
    const ctx = await makeApp();
    ctxs.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const response = await applyTree(
      ctx,
      cookie,
      baseTree({ 'webhooks/github.yaml': 'secretName: GITHUB_WEBHOOK\n' }),
    );

    expect(response.statusCode).toBe(200);
  });

  it('removes a definition webhook when it leaves the tree but keeps a UI one', async () => {
    const ctx = await makeApp();
    ctxs.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    ctx.sqlite
      .prepare(
        `insert into webhook_endpoints
          (id,uid,factory_id,name,token_hash,auth_mode,enabled,source,created_at,updated_at)
         values ('wh_ui','wh-ui-uid','fac_demo_payments','ui-source','hash','token',1,'UI','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
      )
      .run();

    await applyTree(
      ctx,
      cookie,
      baseTree({ 'webhooks/github-issues.yaml': 'secretName: GITHUB_WEBHOOK\n' }),
    );
    expect(
      ctx.db.select().from(webhookEndpoints).where(eq(webhookEndpoints.factoryId, 'fac_demo_payments')).all(),
    ).toHaveLength(2);

    await applyTree(ctx, cookie, baseTree());
    const remaining = ctx.db
      .select()
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.factoryId, 'fac_demo_payments'))
      .all();
    expect(remaining.map((row) => row.name)).toEqual(['ui-source']);
  });

  it('leaves a UI-created automation untouched', async () => {
    const ctx = await makeApp();
    ctxs.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    ctx.sqlite
      .prepare(
        `insert into automations (id,uid,factory_id,name,provider,event,filters,prompt,enabled,source,created_at,updated_at)
         values ('auto_ui','auto-ui-uid','fac_demo_payments','ui-made','slack','app_mention','{}','Handle it',1,'UI','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
      )
      .run();

    await applyTree(ctx, cookie, baseTree());

    const ui = automationsOf(ctx).find((row) => row.name === 'ui-made');
    expect(ui).toBeDefined();
    expect(ui!.source).toBe('UI');
  });
});
