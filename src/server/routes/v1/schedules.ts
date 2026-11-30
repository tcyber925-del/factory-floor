import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { listFactoryAccess } from '../../../core/access';
import { writeAudit } from '../../../core/audit';
import { newId } from '../../../core/ids';
import { parseCron } from '../../../core/scheduler';
import type { Db } from '../../../db/client';
import { automationSchedules, automations, factories } from '../../../db/schema';
import { AppError } from '../../../shared/errors';
import type { AuthUser, AutomationSource, Role } from '../../../shared/types';
import { compareDesc, listResponse, parseListQuery, type Cursor } from './envelope';

const CreateBody = z.object({
  automation_uid: z.string().trim().min(1),
  cron: z.string().trim().min(1).max(160),
});
const UpdateBody = z.object({ cron: z.string().trim().min(1).max(160) });

const SCHEDULE_COLUMNS = {
  id: automationSchedules.id,
  uid: automationSchedules.uid,
  automationId: automationSchedules.automationId,
  cron: automationSchedules.cron,
  nextRunAt: automationSchedules.nextRunAt,
  lastRunAt: automationSchedules.lastRunAt,
  paused: automationSchedules.paused,
  createdAt: automationSchedules.createdAt,
  updatedAt: automationSchedules.updatedAt,
  automationUid: automations.uid,
  automationSource: automations.source,
  factoryUid: factories.uid,
};

interface ScheduleRowBase {
  id: string;
  uid: string;
  automationId: string;
  cron: string;
  nextRunAt: string;
  lastRunAt: string | null;
  paused: boolean;
  createdAt: string;
  updatedAt: string;
  automationUid: string;
  factoryUid: string;
}

interface ScheduleRow extends ScheduleRowBase {
  automationSource: AutomationSource;
}

type ScheduleParams = { Params: { scheduleId: string } };

/**
 * `enabled` is the v1 name for the stored `paused` flag: the spec's schedule
 * resource has `enabled`, the table has `paused`, and the two are inverses.
 */
function toDto(row: ScheduleRowBase) {
  return {
    id: row.id,
    uid: row.uid,
    automation_uid: row.automationUid,
    factory_uid: row.factoryUid,
    cron: row.cron,
    next_run_at: row.nextRunAt,
    last_run_at: row.lastRunAt,
    enabled: !row.paused,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function requireUser(request: FastifyRequest): AuthUser {
  const user = request.auth;
  if (user === null) throw new AppError('authentication_required', 'Authentication required', 401);
  return user;
}

/** The v1 message names the expression so a caller can see what was rejected. */
function nextRunFor(cron: string): string {
  try {
    return parseCron(cron, new Date()).toISOString();
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Invalid cron expression';
    throw new AppError('invalid_request', `Invalid cron expression "${cron}": ${reason}`, 400);
  }
}

/** The definition rule: a job with `source = DEFINITION` is read-only through the API. */
function assertMutableSource(source: AutomationSource): void {
  if (source === 'DEFINITION') {
    throw new AppError(
      'conflict',
      'This automation is declared in the definition tree; change its schedule there',
      409,
    );
  }
}

function scheduleNotFound(): AppError {
  return new AppError('resource_not_found', 'Schedule not found', 404);
}

function automationNotFound(): AppError {
  return new AppError('resource_not_found', 'Automation not found', 404);
}

/**
 * The unique index on `automation_id` is the guard: two creates that both pass
 * authorization cannot both insert, and the loser gets the documented conflict.
 */
function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Error && /UNIQUE constraint failed: automation_schedules\./.test(error.message)
  );
}

function afterCursor<T extends { createdAt: string; id: string }>(
  rows: T[],
  cursor: Cursor | null,
): T[] {
  if (!cursor) return rows;
  return rows.filter((row) => compareDesc(row, cursor) > 0);
}

export function createV1ScheduleRoutes(deps: { db: Db }) {
  const { db } = deps;

  function selectSchedules() {
    return db
      .select(SCHEDULE_COLUMNS)
      .from(automationSchedules)
      .innerJoin(automations, eq(automations.id, automationSchedules.automationId))
      .innerJoin(factories, eq(factories.id, automations.factoryId));
  }

  function findSchedule(id: string): ScheduleRow {
    const row = selectSchedules().where(eq(automationSchedules.id, id)).get();
    if (row === undefined) throw scheduleNotFound();
    // SQLite CHECKs `automations.source` against AUTOMATION_SOURCES; Drizzle types it as string.
    return { ...row, automationSource: row.automationSource as AutomationSource };
  }

  function findAutomation(uid: string): {
    id: string;
    source: AutomationSource;
    factoryUid: string;
  } {
    const row = db
      .select({ id: automations.id, source: automations.source, factoryUid: factories.uid })
      .from(automations)
      .innerJoin(factories, eq(factories.id, automations.factoryId))
      .where(eq(automations.uid, uid))
      .get();
    if (row === undefined) throw automationNotFound();
    return { ...row, source: row.source as AutomationSource };
  }

  return async function v1ScheduleRoutes(app: FastifyInstance): Promise<void> {
    /**
     * A row in a factory the caller cannot see must read exactly like a missing
     * one: the auth plugin's own 404 message would confirm the factory exists.
     */
    const authorize = async (
      request: FastifyRequest,
      factoryUid: string,
      minimum: Role,
      missing: () => AppError,
    ): Promise<void> => {
      try {
        await app.authorizeFactory(request, factoryUid, minimum);
      } catch (error) {
        if (error instanceof AppError && error.code === 'resource_not_found') throw missing();
        throw error;
      }
    };

    app.get('/api/v1/agent/schedules', { preHandler: app.authenticate }, async (request) => {
      const user = requireUser(request);
      const { limit, cursor } = parseListQuery(request.query);

      const visibleFactoryIds = listFactoryAccess(db, user.id).map((access) => access.factory.id);
      const rows =
        visibleFactoryIds.length === 0
          ? []
          : selectSchedules().where(inArray(automations.factoryId, visibleFactoryIds)).all();

      const items = rows
        .map((row) => ({ schedule: toDto(row), createdAt: row.createdAt, id: row.id }))
        .sort(compareDesc);
      const page = listResponse(afterCursor(items, cursor).slice(0, limit + 1), limit);
      return { data: page.data.map((entry) => entry.schedule), next_cursor: page.next_cursor };
    });

    app.get<ScheduleParams>(
      '/api/v1/agent/schedules/:scheduleId',
      { preHandler: app.authenticate },
      async (request) => {
        const row = findSchedule(request.params.scheduleId);
        await authorize(request, row.factoryUid, 'VIEWER', scheduleNotFound);
        return { schedule: toDto(row) };
      },
    );

    app.post('/api/v1/agent/schedules', { preHandler: app.authenticate }, async (request, reply) => {
      const user = requireUser(request);
      const body = CreateBody.parse(request.body);

      const automation = findAutomation(body.automation_uid);
      await authorize(request, automation.factoryUid, 'EDITOR', automationNotFound);
      assertMutableSource(automation.source);
      const nextRunAt = nextRunFor(body.cron);

      const id = newId.schedule();
      const now = new Date().toISOString();
      try {
        db.transaction((tx) => {
          tx.insert(automationSchedules)
            .values({
              id,
              uid: randomUUID(),
              automationId: automation.id,
              cron: body.cron,
              nextRunAt,
              lastRunAt: null,
              paused: false,
              createdAt: now,
              updatedAt: now,
            })
            .run();
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'schedule.create',
            subjectType: 'automation_schedule',
            subjectId: id,
            detail: { automationId: automation.id, cron: body.cron },
          });
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new AppError('conflict', 'This automation already has a schedule', 409);
        }
        throw error;
      }

      reply.code(201);
      return { schedule: toDto(findSchedule(id)) };
    });

    app.put<ScheduleParams>(
      '/api/v1/agent/schedules/:scheduleId',
      { preHandler: app.authenticate },
      async (request) => {
        const user = requireUser(request);
        const existing = findSchedule(request.params.scheduleId);
        await authorize(request, existing.factoryUid, 'EDITOR', scheduleNotFound);
        assertMutableSource(existing.automationSource);
        const body = UpdateBody.parse(request.body);
        // Recompute from the new expression so a paused schedule does not keep a
        // stale due time and fire immediately on resume.
        const nextRunAt = nextRunFor(body.cron);

        db.transaction((tx) => {
          tx.update(automationSchedules)
            .set({ cron: body.cron, nextRunAt, updatedAt: new Date().toISOString() })
            .where(eq(automationSchedules.id, existing.id))
            .run();
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'schedule.update',
            subjectType: 'automation_schedule',
            subjectId: existing.id,
            detail: { fields: ['cron'], nextRunAt },
          });
        });

        return { schedule: toDto(findSchedule(existing.id)) };
      },
    );

    async function setPaused(request: FastifyRequest<ScheduleParams>, paused: boolean) {
      const user = requireUser(request);
      const existing = findSchedule(request.params.scheduleId);
      await authorize(request, existing.factoryUid, 'EDITOR', scheduleNotFound);
      assertMutableSource(existing.automationSource);

      const patch: Partial<typeof automationSchedules.$inferInsert> = {
        paused,
        updatedAt: new Date().toISOString(),
      };
      // Resuming from a long pause would otherwise fire once for the whole gap;
      // re-anchor to now.
      if (!paused) patch.nextRunAt = nextRunFor(existing.cron);

      db.transaction((tx) => {
        tx.update(automationSchedules)
          .set(patch)
          .where(eq(automationSchedules.id, existing.id))
          .run();
        writeAudit(tx, {
          actorUserId: user.id,
          action: 'schedule.update',
          subjectType: 'automation_schedule',
          subjectId: existing.id,
          detail: paused
            ? { fields: ['paused'] }
            : { fields: ['paused'], nextRunAt: patch.nextRunAt },
        });
      });

      return { schedule: toDto(findSchedule(existing.id)) };
    }

    app.post<ScheduleParams>(
      '/api/v1/agent/schedules/:scheduleId/pause',
      { preHandler: app.authenticate },
      (request) => setPaused(request, true),
    );

    app.post<ScheduleParams>(
      '/api/v1/agent/schedules/:scheduleId/resume',
      { preHandler: app.authenticate },
      (request) => setPaused(request, false),
    );

    app.delete<ScheduleParams>(
      '/api/v1/agent/schedules/:scheduleId',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const user = requireUser(request);
        const existing = findSchedule(request.params.scheduleId);
        await authorize(request, existing.factoryUid, 'EDITOR', scheduleNotFound);
        assertMutableSource(existing.automationSource);

        db.transaction((tx) => {
          tx.delete(automationSchedules)
            .where(eq(automationSchedules.id, existing.id))
            .run();
          writeAudit(tx, {
            actorUserId: user.id,
            action: 'schedule.delete',
            subjectType: 'automation_schedule',
            subjectId: existing.id,
            detail: { automationId: existing.automationId },
          });
        });
        reply.code(204);
        return null;
      },
    );
  };
}
