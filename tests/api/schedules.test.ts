import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const FACTORY_UID = 'demo-payments';

async function createScheduledAutomation(
  ctx: TestContext,
  cookie: string,
  name = 'Nightly triage',
): Promise<string> {
  const created = await ctx.app.inject({
    method: 'POST',
    url: `/api/app/factories/${FACTORY_UID}/automations`,
    headers: { cookie },
    payload: {
      name,
      provider: 'schedule',
      event: 'tick',
      filters: {},
      prompt: 'Triage the backlog.',
    },
  });
  expect(created.statusCode).toBe(201);
  return created.json().automation.uid as string;
}

describe('schedule routes', () => {
  let ctx: TestContext;
  let admin: string;
  let viewer: string;

  beforeEach(async () => {
    ctx = await makeApp();
    admin = await loginAs(ctx.app, 'ada@acme.dev');
    viewer = await loginAs(ctx.app, 'vic@acme.dev');
  });

  afterEach(async () => {
    await closeApp(ctx);
  });

  it('creates a schedule and returns the first next_run_at', async () => {
    const automationUid = await createScheduledAutomation(ctx, admin);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations/${automationUid}/schedule`,
      headers: { cookie: admin },
      payload: { cron: '0 9 * * *' },
    });
    expect(response.statusCode).toBe(201);
    const schedule = response.json().schedule;
    expect(schedule.cron).toBe('0 9 * * *');
    expect(schedule.id.startsWith('sched_')).toBe(true);
    expect(typeof schedule.nextRunAt).toBe('string');
    expect(Number.isNaN(Date.parse(schedule.nextRunAt))).toBe(false);
    expect(Date.parse(schedule.nextRunAt)).toBeGreaterThan(Date.now());
  });

  it('rejects an invalid cron expression', async () => {
    const automationUid = await createScheduledAutomation(ctx, admin);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations/${automationUid}/schedule`,
      headers: { cookie: admin },
      payload: { cron: 'not a cron' },
    });
    expect(response.statusCode).toBe(400);
  });

  it('rejects a second schedule for the same automation', async () => {
    const automationUid = await createScheduledAutomation(ctx, admin);
    const payload = { cron: '*/5 * * * *' };
    const first = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations/${automationUid}/schedule`,
      headers: { cookie: admin },
      payload,
    });
    expect(first.statusCode).toBe(201);

    const second = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations/${automationUid}/schedule`,
      headers: { cookie: admin },
      payload,
    });
    expect(second.statusCode).toBe(409);
  });

  it('pauses and resumes a schedule', async () => {
    const automationUid = await createScheduledAutomation(ctx, admin);
    await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations/${automationUid}/schedule`,
      headers: { cookie: admin },
      payload: { cron: '0 * * * *' },
    });

    const paused = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/${FACTORY_UID}/automations/${automationUid}/schedule`,
      headers: { cookie: admin },
      payload: { paused: true },
    });
    expect(paused.statusCode).toBe(200);
    expect(paused.json().schedule.paused).toBe(true);

    const resumed = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/${FACTORY_UID}/automations/${automationUid}/schedule`,
      headers: { cookie: admin },
      payload: { paused: false },
    });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json().schedule.paused).toBe(false);
  });

  it('updates the cron and recomputes next_run_at', async () => {
    const automationUid = await createScheduledAutomation(ctx, admin);
    const created = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations/${automationUid}/schedule`,
      headers: { cookie: admin },
      payload: { cron: '0 9 * * *' },
    });
    const before = created.json().schedule.nextRunAt as string;

    const updated = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/app/factories/${FACTORY_UID}/automations/${automationUid}/schedule`,
      headers: { cookie: admin },
      payload: { cron: '*/5 * * * *' },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().schedule.cron).toBe('*/5 * * * *');
    expect(updated.json().schedule.nextRunAt).not.toBe(before);
  });

  it('forbids a viewer from creating a schedule', async () => {
    const automationUid = await createScheduledAutomation(ctx, admin);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations/${automationUid}/schedule`,
      headers: { cookie: viewer },
      payload: { cron: '0 9 * * *' },
    });
    expect(response.statusCode).toBe(403);
  });

  it('404s a schedule for an unknown automation', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations/does-not-exist/schedule`,
      headers: { cookie: admin },
      payload: { cron: '0 9 * * *' },
    });
    expect(response.statusCode).toBe(404);
  });
});
