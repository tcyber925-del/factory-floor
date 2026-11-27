import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../../db/client';
import { automationSchedules, automations } from '../../db/schema';
import { writeAudit } from '../../core/audit';
import { newId } from '../../core/ids';
import { parseCron } from '../../core/scheduler';
import { AppError } from '../../shared/errors';

const CreateBody = z.object({ cron: z.string().trim().min(1).max(160) });
const UpdateBody = z.object({
  cron: z.string().trim().min(1).max(160).optional(),
  paused: z.boolean().optional(),
});

type ScheduleRow = typeof automationSchedules.$inferSelect;

function toDto(row: ScheduleRow) {
  return {
    id: row.id,
    uid: row.uid,
    automationId: row.automationId,
    cron: row.cron,
    nextRunAt: row.nextRunAt,
    lastRunAt: row.lastRunAt,
    paused: row.paused,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** §11.4: a malformed expression is a 400 with the parser's own reason, not a 500. */
function nextRunFor(cron: string): string {
  try {
    return parseCron(cron, new Date()).toISOString();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid cron expression';
    throw new AppError('invalid_request', message, 400);
  }
}

export function createScheduleRoutes(deps: { db: Db }) {
  const { db } = deps;

  /**
   * Resolves the automation a schedule belongs to, for a mutating route. A
   * file-declared automation owns its schedule in the definition tree, so a
   * UI-made one would be undone by the next apply: refuse the write. Every
   * schedule mutation goes through here, so the guard covers create, update,
   * and delete.
   */
  function findMutableAutomationId(factoryId: string, automationUid: string): string {
    const row = db
      .select({ id: automations.id, source: automations.source })
      .from(automations)
      .where(and(eq(automations.factoryId, factoryId), eq(automations.uid, automationUid)))
      .get();
    if (row === undefined) throw new AppError('resource_not_found', 'Automation not found', 404);
    if (row.source === 'DEFINITION') {
      throw new AppError(
        'invalid_request',
        'This automation is declared in the definition tree; change its schedule there',
        409,
      );
    }
    return row.id;
  }

  function findSchedule(automationId: string): ScheduleRow {
    const row = db
      .select()
      .from(automationSchedules)
      .where(eq(automationSchedules.automationId, automationId))
      .get();
    if (row === undefined) throw new AppError('resource_not_found', 'Schedule not found', 404);
    return row;
  }

  return async function scheduleRoutes(app: FastifyInstance): Promise<void> {
    app.post<{ Params: { uid: string; automationUid: string } }>(
      '/api/app/factories/:uid/automations/:automationUid/schedule',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'EDITOR');
        const user = request.auth;
        if (user === null) throw new AppError('not_authorized', 'Sign in required', 401);
        const automationId = findMutableAutomationId(factory.id, request.params.automationUid);
        const body = CreateBody.parse(request.body);
        const nextRunAt = nextRunFor(body.cron);

        const existing = db
          .select({ id: automationSchedules.id })
          .from(automationSchedules)
          .where(eq(automationSchedules.automationId, automationId))
          .get();
        if (existing !== undefined) {
          throw new AppError('conflict', 'This automation already has a schedule', 409);
        }

        const id = newId.schedule();
        const now = new Date().toISOString();
        db.transaction(() => {
          db.insert(automationSchedules)
            .values({
              id,
              uid: randomUUID(),
              automationId,
              cron: body.cron,
              nextRunAt,
              lastRunAt: null,
              paused: false,
              createdAt: now,
              updatedAt: now,
            })
            .run();
          writeAudit(db, {
            actorUserId: user.id,
            action: 'schedule.create',
            subjectType: 'automation_schedule',
            subjectId: id,
            detail: { automationId, cron: body.cron },
          });
        });

        reply.code(201);
        return { schedule: toDto(findSchedule(automationId)) };
      },
    );

    app.patch<{ Params: { uid: string; automationUid: string } }>(
      '/api/app/factories/:uid/automations/:automationUid/schedule',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'EDITOR');
        const user = request.auth;
        if (user === null) throw new AppError('not_authorized', 'Sign in required', 401);
        const automationId = findMutableAutomationId(factory.id, request.params.automationUid);
        const existing = findSchedule(automationId);
        const body = UpdateBody.parse(request.body);

        const patch: Partial<typeof automationSchedules.$inferInsert> = {
          updatedAt: new Date().toISOString(),
        };
        if (body.cron !== undefined) {
          // Recompute from the new expression so a paused schedule does not keep
          // a stale due time and fire immediately on resume.
          patch.cron = body.cron;
          patch.nextRunAt = nextRunFor(body.cron);
        }
        if (body.paused !== undefined) {
          patch.paused = body.paused;
          // Resuming from a long pause would otherwise fire once for the whole
          // gap; re-anchor to now when no cron change came with it.
          if (!body.paused && body.cron === undefined) {
            patch.nextRunAt = nextRunFor(existing.cron);
          }
        }

        db.transaction(() => {
          db.update(automationSchedules)
            .set(patch)
            .where(eq(automationSchedules.id, existing.id))
            .run();
          writeAudit(db, {
            actorUserId: user.id,
            action: 'schedule.update',
            subjectType: 'automation_schedule',
            subjectId: existing.id,
            detail: { fields: Object.keys(body) },
          });
        });

        return { schedule: toDto(findSchedule(automationId)) };
      },
    );

    app.delete<{ Params: { uid: string; automationUid: string } }>(
      '/api/app/factories/:uid/automations/:automationUid/schedule',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'EDITOR');
        const user = request.auth;
        if (user === null) throw new AppError('not_authorized', 'Sign in required', 401);
        const automationId = findMutableAutomationId(factory.id, request.params.automationUid);
        const existing = findSchedule(automationId);

        db.transaction(() => {
          db.delete(automationSchedules)
            .where(eq(automationSchedules.id, existing.id))
            .run();
          writeAudit(db, {
            actorUserId: user.id,
            action: 'schedule.delete',
            subjectType: 'automation_schedule',
            subjectId: existing.id,
            detail: { automationId },
          });
        });
        reply.code(204);
        return null;
      },
    );
  };
}
