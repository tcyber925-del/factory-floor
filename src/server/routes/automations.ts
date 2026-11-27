import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../../db/client';
import { agents, automationSchedules, automations, factories } from '../../db/schema';
import { writeAudit } from '../../core/audit';
import { newId } from '../../core/ids';
import { AppError } from '../../shared/errors';
import {
  AUTOMATION_PROVIDERS,
  type AutomationDto,
  type AutomationProvider,
  type AutomationSource,
} from '../../shared/types';

const CreateBody = z.object({
  name: z.string().trim().min(1).max(120),
  provider: z.enum(AUTOMATION_PROVIDERS),
  event: z.string().trim().min(1).max(160),
  filters: z.record(z.string(), z.unknown()).default({}),
  prompt: z.string().trim().min(1).max(20_000),
  agentId: z.string().trim().min(1).max(64).nullable().optional(),
  enabled: z.boolean().optional(),
});

const UpdateBody = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  event: z.string().trim().min(1).max(160).optional(),
  filters: z.record(z.string(), z.unknown()).optional(),
  prompt: z.string().trim().min(1).max(20_000).optional(),
  agentId: z.string().trim().min(1).max(64).nullable().optional(),
  enabled: z.boolean().optional(),
});

type AutomationRow = typeof automations.$inferSelect;

function toDto(row: AutomationRow, factoryUid: string): AutomationDto {
  let filters: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(row.filters);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      filters = parsed as Record<string, unknown>;
    }
  } catch {
    filters = {};
  }
  return {
    id: row.id,
    uid: row.uid,
    factoryId: row.factoryId,
    factoryUid,
    name: row.name,
    provider: row.provider as AutomationProvider,
    event: row.event,
    filters,
    prompt: row.prompt,
    agentId: row.agentId,
    enabled: row.enabled,
    source: row.source as AutomationSource,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The (factory_id, name) unique index is the only duplicate signal we need. */
function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Error && /UNIQUE constraint failed: automations\./.test(error.message)
  );
}

export function createAutomationRoutes(deps: { db: Db }) {
  const { db } = deps;

  function findAutomation(factoryId: string, uid: string): AutomationRow {
    const row = db
      .select()
      .from(automations)
      .where(and(eq(automations.factoryId, factoryId), eq(automations.uid, uid)))
      .get();
    if (row === undefined) throw new AppError('resource_not_found', 'Automation not found', 404);
    return row;
  }

  /**
   * Scoped to the factory: an agent id from another factory must look as
   * absent as one that does not exist, or an editor could attach a foreign
   * agent and cross the tenant boundary.
   */
  function assertAgentExists(factoryId: string, agentId: string | null | undefined): void {
    if (agentId === null || agentId === undefined) return;
    const agent = db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.factoryId, factoryId)))
      .get();
    if (agent === undefined) throw new AppError('invalid_request', 'Unknown agent', 400);
  }

  return async function automationRoutes(app: FastifyInstance): Promise<void> {
    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/automations',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const rows = db
          .select()
          .from(automations)
          .where(eq(automations.factoryId, factory.id))
          .orderBy(desc(automations.createdAt))
          .all();
        return { automations: rows.map((row) => toDto(row, factory.uid)) };
      },
    );

    app.get<{ Params: { uid: string; automationUid: string } }>(
      '/api/app/factories/:uid/automations/:automationUid',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const row = findAutomation(factory.id, request.params.automationUid);
        const schedule = db
          .select()
          .from(automationSchedules)
          .where(eq(automationSchedules.automationId, row.id))
          .get();
        return {
          automation: toDto(row, factory.uid),
          schedule:
            schedule === undefined
              ? null
              : {
                  id: schedule.id,
                  uid: schedule.uid,
                  automationId: schedule.automationId,
                  cron: schedule.cron,
                  nextRunAt: schedule.nextRunAt,
                  lastRunAt: schedule.lastRunAt,
                  paused: schedule.paused,
                  createdAt: schedule.createdAt,
                  updatedAt: schedule.updatedAt,
                },
        };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/automations',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'EDITOR');
        const user = request.auth;
        if (user === null) throw new AppError('not_authorized', 'Sign in required', 401);
        const body = CreateBody.parse(request.body);
        assertAgentExists(factory.id, body.agentId);

        const now = new Date().toISOString();
        const id = newId.automation();
        try {
          db.transaction(() => {
            db.insert(automations)
              .values({
                id,
                uid: randomUUID(),
                factoryId: factory.id,
                name: body.name,
                provider: body.provider,
                event: body.event,
                filters: JSON.stringify(body.filters),
                prompt: body.prompt,
                agentId: body.agentId ?? null,
                enabled: body.enabled ?? true,
                source: 'UI',
                createdAt: now,
                updatedAt: now,
              })
              .run();
            writeAudit(db, {
              actorUserId: user.id,
              action: 'automation.create',
              subjectType: 'automation',
              subjectId: id,
              detail: { factoryId: factory.id, name: body.name, provider: body.provider },
            });
          });
        } catch (error) {
          if (isUniqueViolation(error)) {
            throw new AppError('conflict', 'An automation with that name already exists', 409);
          }
          throw error;
        }

        const created = db.select().from(automations).where(eq(automations.id, id)).get();
        if (created === undefined) throw new AppError('internal_error', 'Automation lost', 500);
        reply.code(201);
        return { automation: toDto(created, factory.uid) };
      },
    );

    app.patch<{ Params: { uid: string; automationUid: string } }>(
      '/api/app/factories/:uid/automations/:automationUid',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'EDITOR');
        const user = request.auth;
        if (user === null) throw new AppError('not_authorized', 'Sign in required', 401);
        const existing = findAutomation(factory.id, request.params.automationUid);
        if (existing.source === 'DEFINITION') {
          throw new AppError(
            'invalid_request',
            'This automation is declared in the definition tree; change it there',
            409,
          );
        }
        const body = UpdateBody.parse(request.body);
        assertAgentExists(factory.id, body.agentId);

        const patch: Partial<typeof automations.$inferInsert> = { updatedAt: new Date().toISOString() };
        if (body.name !== undefined) patch.name = body.name;
        if (body.event !== undefined) patch.event = body.event;
        if (body.filters !== undefined) patch.filters = JSON.stringify(body.filters);
        if (body.prompt !== undefined) patch.prompt = body.prompt;
        if (body.agentId !== undefined) patch.agentId = body.agentId;
        if (body.enabled !== undefined) patch.enabled = body.enabled;

        try {
          db.transaction(() => {
            db.update(automations).set(patch).where(eq(automations.id, existing.id)).run();
            writeAudit(db, {
              actorUserId: user.id,
              action: 'automation.update',
              subjectType: 'automation',
              subjectId: existing.id,
              detail: { fields: Object.keys(body) },
            });
          });
        } catch (error) {
          if (isUniqueViolation(error)) {
            throw new AppError('conflict', 'An automation with that name already exists', 409);
          }
          throw error;
        }

        const updated = db.select().from(automations).where(eq(automations.id, existing.id)).get();
        if (updated === undefined) throw new AppError('internal_error', 'Automation lost', 500);
        return { automation: toDto(updated, factory.uid) };
      },
    );

    app.delete<{ Params: { uid: string; automationUid: string } }>(
      '/api/app/factories/:uid/automations/:automationUid',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'EDITOR');
        const user = request.auth;
        if (user === null) throw new AppError('not_authorized', 'Sign in required', 401);
        const existing = findAutomation(factory.id, request.params.automationUid);

        // A file-declared automation is owned by the definition tree: deleting it
        // in the UI would be undone by the next apply, so refuse instead.
        if (existing.source === 'DEFINITION') {
          throw new AppError(
            'invalid_request',
            'This automation is declared in the definition tree; remove it there',
            409,
          );
        }

        db.transaction(() => {
          db.delete(automations).where(eq(automations.id, existing.id)).run();
          writeAudit(db, {
            actorUserId: user.id,
            action: 'automation.delete',
            subjectType: 'automation',
            subjectId: existing.id,
            detail: { name: existing.name },
          });
        });
        reply.code(204);
        return null;
      },
    );

    // A factory with no automations still needs a stable answer for the UI.
    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/automations/count',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const rows = db
          .select({ id: automations.id })
          .from(automations)
          .where(eq(automations.factoryId, factory.id))
          .all();
        return { count: rows.length };
      },
    );

    void factories;
  };
}
