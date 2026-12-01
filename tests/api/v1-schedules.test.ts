import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { automationSchedules } from '../../src/db/schema';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const FACTORY_UID = 'demo-payments';

interface ScheduleDto {
  id: string;
  uid: string;
  automation_uid: string;
  factory_uid: string;
  cron: string;
  next_run_at: string;
  last_run_at: string | null;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

describe('v1 schedules', () => {
  let ctx: TestContext;
  let editor: string;
  let viewer: string;

  beforeEach(async () => {
    ctx = await makeApp();
    editor = await loginAs(ctx.app, 'lin@acme.dev');
    viewer = await loginAs(ctx.app, 'vic@acme.dev');
  });

  afterEach(async () => {
    await closeApp(ctx);
  });

  async function createScheduledAutomation(name = 'Nightly triage'): Promise<string> {
    const created = await ctx.app.inject({
      method: 'POST',
      url: `/api/app/factories/${FACTORY_UID}/automations`,
      headers: { cookie: editor },
      payload: {
        name,
        provider: 'schedule',
        event: 'tick',
        filters: {},
        prompt: 'Triage the backlog.',
      },
    });
    expect(created.statusCode).toBe(201);
    return (created.json() as { automation: { uid: string } }).automation.uid;
  }

  async function createSchedule(
    automationUid: string,
    cron = '0 9 * * *',
    cookie = editor,
  ): Promise<ScheduleDto> {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/agent/schedules',
      headers: { cookie },
      payload: { automation_uid: automationUid, cron },
    });
    expect(response.statusCode).toBe(201);
    return (response.json() as { schedule: ScheduleDto }).schedule;
  }

  it('lists visible schedules as a cursor page in (createdAt, id) order', async () => {
    const first = await createScheduledAutomation('Nightly one');
    const second = await createScheduledAutomation('Nightly two');
    const firstSchedule = await createSchedule(first, '0 9 * * *');
    const secondSchedule = await createSchedule(second, '30 23 * * *');

    // Deliberately not compareDesc: the test computes the expected order itself
    // so a bug in the shared helper cannot hide behind the same helper.
    const expected = ctx.db
      .select()
      .from(automationSchedules)
      .all()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .map((row) => row.id);

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/schedules',
      headers: { cookie: editor },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { data: ScheduleDto[]; next_cursor: string | null };
    expect(body.next_cursor).toBeNull();
    expect(body.data.map((row) => row.id)).toEqual(expected);
    expect(body.data.map((row) => row.id).sort()).toEqual(
      [firstSchedule.id, secondSchedule.id].sort(),
    );

    const pageOne = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/schedules?limit=1',
      headers: { cookie: editor },
    });
    expect(pageOne.statusCode).toBe(200);
    const page = pageOne.json() as { data: ScheduleDto[]; next_cursor: string | null };
    expect(page.data.map((row) => row.id)).toEqual([expected[0]]);
    expect(page.next_cursor).not.toBeNull();

    const pageTwo = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/agent/schedules?limit=1&cursor=${page.next_cursor}`,
      headers: { cookie: editor },
    });
    expect(pageTwo.statusCode).toBe(200);
    expect((pageTwo.json() as { data: ScheduleDto[] }).data.map((row) => row.id)).toEqual([
      expected[1],
    ]);
  });

  it('creates a schedule for an automation and returns 201', async () => {
    const automationUid = await createScheduledAutomation();
    const schedule = await createSchedule(automationUid, '0 9 * * *');

    expect(schedule.id.startsWith('sched_')).toBe(true);
    expect(schedule.uid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(schedule.automation_uid).toBe(automationUid);
    expect(schedule.factory_uid).toBe(FACTORY_UID);
    expect(schedule.cron).toBe('0 9 * * *');
    expect(schedule.enabled).toBe(true);
    expect(schedule.last_run_at).toBeNull();
    expect(Date.parse(schedule.next_run_at)).toBeGreaterThan(Date.now());

    const row = ctx.db
      .select()
      .from(automationSchedules)
      .all()
      .find((candidate) => candidate.id === schedule.id);
    expect(row?.paused).toBe(false);
    expect(row?.nextRunAt).toBe(schedule.next_run_at);

    const audit = ctx.sqlite
      .prepare("select count(*) as count from audit_log where action = 'schedule.create' and subject_id = ?")
      .get(schedule.id) as { count: number };
    expect(audit.count).toBe(1);
  });

  it('rejects a second schedule for the same automation with 409 conflict', async () => {
    // The unique index on automation_id is the only guard, so this exercises
    // the constraint-error mapping rather than a pre-insert check.
    const automationUid = await createScheduledAutomation();
    await createSchedule(automationUid);

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/agent/schedules',
      headers: { cookie: editor },
      payload: { automation_uid: automationUid, cron: '*/5 * * * *' },
    });
    expect(response.statusCode).toBe(409);
    expect((response.json() as { error: { code: string } }).error.code).toBe('conflict');
  });

  it('rejects an invalid cron with 400 invalid_request naming the expression', async () => {
    const automationUid = await createScheduledAutomation();

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/agent/schedules',
      headers: { cookie: editor },
      payload: { automation_uid: automationUid, cron: '0 25 * * *' },
    });
    expect(response.statusCode).toBe(400);
    const error = (response.json() as { error: { code: string; message: string } }).error;
    expect(error.code).toBe('invalid_request');
    expect(error.message).toContain('0 25 * * *');
  });

  it('pauses and resumes a schedule', async () => {
    const automationUid = await createScheduledAutomation();
    const schedule = await createSchedule(automationUid);

    const paused = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/agent/schedules/${schedule.id}/pause`,
      headers: { cookie: editor },
    });
    expect(paused.statusCode).toBe(200);
    expect((paused.json() as { schedule: ScheduleDto }).schedule.enabled).toBe(false);

    const listed = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/agent/schedules/${schedule.id}`,
      headers: { cookie: editor },
    });
    expect((listed.json() as { schedule: ScheduleDto }).schedule.enabled).toBe(false);

    // Simulate a long pause: resuming re-anchors next_run_at to now instead of
    // firing once for the whole gap.
    ctx.sqlite
      .prepare('update automation_schedules set next_run_at = ? where id = ?')
      .run('2000-01-01T00:00:00.000Z', schedule.id);

    const resumed = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/agent/schedules/${schedule.id}/resume`,
      headers: { cookie: editor },
    });
    expect(resumed.statusCode).toBe(200);
    const restored = (resumed.json() as { schedule: ScheduleDto }).schedule;
    expect(restored.enabled).toBe(true);
    expect(Date.parse(restored.next_run_at)).toBeGreaterThan(Date.now());

    const audits = ctx.sqlite
      .prepare(
        "select detail from audit_log where action = 'schedule.update' and subject_id = ?",
      )
      .all(schedule.id) as Array<{ detail: string }>;
    expect(audits).toHaveLength(2);
    const details = audits.map(
      (row) => JSON.parse(row.detail) as { fields: string[]; nextRunAt?: string },
    );
    // Pause only records the flag; resume must record the resulting next run.
    expect(details.some((detail) => detail.nextRunAt === undefined)).toBe(true);
    const resumeDetail = details.find((detail) => detail.nextRunAt !== undefined);
    expect(resumeDetail?.fields).toEqual(['paused']);
    expect(resumeDetail?.nextRunAt).toBe(restored.next_run_at);
  });

  it('recomputes next_run_at when PUT changes the cron', async () => {
    const automationUid = await createScheduledAutomation();
    const schedule = await createSchedule(automationUid, '0 9 * * *');

    const response = await ctx.app.inject({
      method: 'PUT',
      url: `/api/v1/agent/schedules/${schedule.id}`,
      headers: { cookie: editor },
      payload: { cron: '30 23 * * *' },
    });
    expect(response.statusCode).toBe(200);
    const updated = (response.json() as { schedule: ScheduleDto }).schedule;
    expect(updated.id).toBe(schedule.id);
    expect(updated.cron).toBe('30 23 * * *');
    expect(updated.next_run_at).not.toBe(schedule.next_run_at);
    expect(Date.parse(updated.next_run_at)).toBeGreaterThan(Date.now());

    const audit = ctx.sqlite
      .prepare(
        "select detail from audit_log where action = 'schedule.update' and subject_id = ?",
      )
      .all(schedule.id) as Array<{ detail: string }>;
    expect(audit).toHaveLength(1);
    const detail = JSON.parse(audit[0]!.detail) as { fields: string[]; nextRunAt?: string };
    expect(detail.fields).toEqual(['cron']);
    expect(detail.nextRunAt).toBe(updated.next_run_at);
  });

  it('answers 404 for a schedule in a factory the caller cannot see', async () => {
    const now = new Date().toISOString();
    ctx.sqlite
      .prepare(
        "insert into teams (id, name, slug, created_at) values ('team_hidden_v1', 'Hidden', 'hidden-v1', ?)",
      )
      .run(now);
    ctx.sqlite
      .prepare(
        `insert into factories (id, uid, team_id, name, alias, created_at, updated_at)
         values ('fac_hidden_v1', 'hidden-v1', 'team_hidden_v1', 'Hidden', 'hidden-v1', ?, ?)`,
      )
      .run(now, now);
    ctx.sqlite
      .prepare(
        `insert into automations (id, uid, factory_id, name, provider, event, filters, prompt, enabled, source, created_at, updated_at)
         values ('auto_hidden_v1', 'auto-hidden-v1', 'fac_hidden_v1', 'Hidden nightly', 'schedule', 'tick', '{}', 'Do it.', 1, 'UI', ?, ?)`,
      )
      .run(now, now);
    ctx.sqlite
      .prepare(
        `insert into automation_schedules (id, uid, automation_id, cron, next_run_at, paused, created_at, updated_at)
         values ('sched_hidden_v1', '00000000-0000-4000-8000-000000000001', 'auto_hidden_v1', '0 9 * * *', ?, 0, ?, ?)`,
      )
      .run(now, now, now);

    const read = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/schedules/sched_hidden_v1',
      headers: { cookie: editor },
    });
    expect(read.statusCode).toBe(404);
    expect((read.json() as { error: { code: string } }).error.code).toBe('resource_not_found');

    for (const request of [
      { method: 'POST' as const, url: '/api/v1/agent/schedules/sched_hidden_v1/pause' },
      { method: 'POST' as const, url: '/api/v1/agent/schedules/sched_hidden_v1/resume' },
      {
        method: 'PUT' as const,
        url: '/api/v1/agent/schedules/sched_hidden_v1',
        payload: { cron: '*/5 * * * *' },
      },
      { method: 'DELETE' as const, url: '/api/v1/agent/schedules/sched_hidden_v1' },
    ]) {
      const response = await ctx.app.inject({ ...request, headers: { cookie: editor } });
      expect(response.statusCode).toBe(404);
    }

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/schedules',
      headers: { cookie: editor },
    });
    const ids = (list.json() as { data: ScheduleDto[] }).data.map((row) => row.id);
    expect(ids).not.toContain('sched_hidden_v1');
  });

  it('lets a viewer read but not mutate a schedule', async () => {
    const automationUid = await createScheduledAutomation();
    const schedule = await createSchedule(automationUid);

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/schedules',
      headers: { cookie: viewer },
    });
    expect(list.statusCode).toBe(200);
    expect((list.json() as { data: ScheduleDto[] }).data.map((row) => row.id)).toContain(
      schedule.id,
    );

    const attempts = [
      {
        method: 'POST' as const,
        url: '/api/v1/agent/schedules',
        payload: { automation_uid: automationUid, cron: '*/5 * * * *' },
      },
      {
        method: 'PUT' as const,
        url: `/api/v1/agent/schedules/${schedule.id}`,
        payload: { cron: '*/5 * * * *' },
      },
      { method: 'POST' as const, url: `/api/v1/agent/schedules/${schedule.id}/pause` },
      { method: 'DELETE' as const, url: `/api/v1/agent/schedules/${schedule.id}` },
    ];
    for (const attempt of attempts) {
      const response = await ctx.app.inject({ ...attempt, headers: { cookie: viewer } });
      expect(response.statusCode).toBe(403);
      expect((response.json() as { error: { code: string } }).error.code).toBe('not_authorized');
    }
  });

  function seedDefinitionSchedule(): string {
    const factoryId = (
      ctx.sqlite.prepare('select id from factories where uid = ?').get(FACTORY_UID) as {
        id: string;
      }
    ).id;
    const now = new Date().toISOString();
    ctx.sqlite
      .prepare(
        `insert into automations (id, uid, factory_id, name, provider, event, filters, prompt, enabled, source, created_at, updated_at)
         values ('auto_sched_def_v1', 'auto-sched-def-v1', ?, 'From file', 'schedule', 'scheduled', '{}', 'Do it.', 1, 'DEFINITION', ?, ?)`,
      )
      .run(factoryId, now, now);
    // The definition apply path would have created the schedule row.
    ctx.sqlite
      .prepare(
        `insert into automation_schedules (id, uid, automation_id, cron, next_run_at, paused, created_at, updated_at)
         values ('sched_def_v1', '00000000-0000-4000-8000-000000000002', 'auto_sched_def_v1', '0 9 * * *', ?, 0, ?, ?)`,
      )
      .run(now, now, now);
    return 'sched_def_v1';
  }

  it('refuses create on an automation declared in the definition tree', async () => {
    seedDefinitionSchedule();

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/agent/schedules',
      headers: { cookie: editor },
      payload: { automation_uid: 'auto-sched-def-v1', cron: '0 9 * * *' },
    });
    expect(response.statusCode).toBe(409);
    expect((response.json() as { error: { code: string } }).error.code).toBe('conflict');
  });

  it('refuses PUT on a schedule declared in the definition tree', async () => {
    const scheduleId = seedDefinitionSchedule();

    const response = await ctx.app.inject({
      method: 'PUT',
      url: `/api/v1/agent/schedules/${scheduleId}`,
      headers: { cookie: editor },
      payload: { cron: '*/5 * * * *' },
    });
    expect(response.statusCode).toBe(409);
    expect((response.json() as { error: { code: string } }).error.code).toBe('conflict');
    expect(
      ctx.db
        .select()
        .from(automationSchedules)
        .all()
        .find((row) => row.id === scheduleId)?.cron,
    ).toBe('0 9 * * *');
  });

  it('refuses pause on a schedule declared in the definition tree', async () => {
    const scheduleId = seedDefinitionSchedule();

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/agent/schedules/${scheduleId}/pause`,
      headers: { cookie: editor },
    });
    expect(response.statusCode).toBe(409);
    expect((response.json() as { error: { code: string } }).error.code).toBe('conflict');
    expect(
      ctx.db
        .select()
        .from(automationSchedules)
        .all()
        .find((row) => row.id === scheduleId)?.paused,
    ).toBe(false);
  });

  it('refuses resume on a schedule declared in the definition tree', async () => {
    const scheduleId = seedDefinitionSchedule();
    const before = ctx.db
      .select()
      .from(automationSchedules)
      .all()
      .find((row) => row.id === scheduleId)?.nextRunAt;

    const response = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/agent/schedules/${scheduleId}/resume`,
      headers: { cookie: editor },
    });
    expect(response.statusCode).toBe(409);
    expect((response.json() as { error: { code: string } }).error.code).toBe('conflict');
    expect(
      ctx.db
        .select()
        .from(automationSchedules)
        .all()
        .find((row) => row.id === scheduleId)?.nextRunAt,
    ).toBe(before);
  });

  it('refuses delete on a schedule declared in the definition tree', async () => {
    const scheduleId = seedDefinitionSchedule();

    const response = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/agent/schedules/${scheduleId}`,
      headers: { cookie: editor },
    });
    expect(response.statusCode).toBe(409);
    expect((response.json() as { error: { code: string } }).error.code).toBe('conflict');
    expect(
      ctx.db
        .select()
        .from(automationSchedules)
        .all()
        .some((row) => row.id === scheduleId),
    ).toBe(true);
  });

  it('deletes a schedule and audits the delete', async () => {
    const automationUid = await createScheduledAutomation();
    const schedule = await createSchedule(automationUid);

    const response = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/agent/schedules/${schedule.id}`,
      headers: { cookie: editor },
    });
    expect(response.statusCode).toBe(204);
    expect(
      ctx.db
        .select()
        .from(automationSchedules)
        .all()
        .some((row) => row.id === schedule.id),
    ).toBe(false);

    const audit = ctx.sqlite
      .prepare("select count(*) as count from audit_log where action = 'schedule.delete' and subject_id = ?")
      .get(schedule.id) as { count: number };
    expect(audit.count).toBe(1);

    const again = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/agent/schedules/${schedule.id}`,
      headers: { cookie: editor },
    });
    expect(again.statusCode).toBe(404);
  });

  it('answers 404 for an unknown schedule id', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/schedules/sched_missing',
      headers: { cookie: editor },
    });
    expect(response.statusCode).toBe(404);
    expect((response.json() as { error: { code: string } }).error.code).toBe('resource_not_found');
  });

  it('requires authentication', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/agent/schedules',
    });
    expect(response.statusCode).toBe(401);
  });
});
