import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../../db/client';
import { webhookDeliveries, webhookEndpoints, workItems } from '../../db/schema';
import { writeAudit } from '../../core/audit';
import { atLeast } from '../../core/rbac';
import { newId } from '../../core/ids';
import { AppError } from '../../shared/errors';
import type { WebhookAuthMode, WebhookEndpointDto } from '../../shared/types';
/** §11.5: at most 20 webhooks per factory, enforced where they are created. */
const MAX_WEBHOOKS_PER_FACTORY = 20;

/** Names a provider route resolves to; owning one captures that provider's ingress. */
const PROVIDER_ENDPOINT_NAMES = new Set([
  'github',
  'slack',
  'linear',
  'jira',
  'gitlab',
  'azure_devops',
  'teams',
]);

/** DB auth modes are the storage vocabulary; the DTO carries it as-is. */
const CREATE_MODES = z.enum(['token', 'url_token', 'signature']);

const CreateBody = z.object({
  name: z.string().trim().min(1).max(120),
  authMode: CREATE_MODES.default('url_token'),
  signatureScheme: z
    .enum([
      'github',
      'pagerduty',
      'sentry',
      'standard_webhooks',
      'stripe',
      'vercel',
      'slack',
      'linear',
      'gitlab',
      'teams',
      'jira',
      'azure_devops',
    ])
    .nullable()
    .optional(),
  secretName: z.string().trim().min(1).max(120).nullable().optional(),
  deliveryIdHeader: z.string().trim().min(1).max(80).nullable().optional(),
  enabled: z.boolean().optional(),
});

const UpdateBody = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  deliveryIdHeader: z.string().trim().min(1).max(80).nullable().optional(),
});

type EndpointRow = typeof webhookEndpoints.$inferSelect;

/** The DTO carries the storage vocabulary; `signatureScheme` refines it for the UI. */
function publicAuthMode(row: EndpointRow): WebhookAuthMode {
  // The column is untyped text; the DB CHECK constraint is what restricts it.
  return row.authMode as WebhookAuthMode;
}

function toDto(row: EndpointRow, factoryUid: string): WebhookEndpointDto {
  return {
    id: row.id,
    uid: row.uid,
    factoryId: row.factoryId,
    factoryUid,
    name: row.name,
    authMode: publicAuthMode(row),
    signatureScheme: row.signatureScheme ?? null,
    enabled: row.enabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Error && /UNIQUE constraint failed: webhook_endpoints\./.test(error.message)
  );
}

export function createWebhookEndpointRoutes(deps: { db: Db }) {
  const { db } = deps;

  /**
   * Maps delivery id to the work item uid it created. Intake records the delivery
   * id in `source_ref` rather than a column, so the link lives in the JSON and is
   * resolved here for the delivery log.
   */
  function workItemsStartedByDeliveries(factoryId: string): Map<string, string> {
    const rows = db
      .select({ uid: workItems.uid, sourceRef: workItems.sourceRef })
      .from(workItems)
      .where(eq(workItems.factoryId, factoryId))
      .all();
    const started = new Map<string, string>();
    for (const row of rows) {
      let ref: unknown;
      try {
        ref = JSON.parse(row.sourceRef);
      } catch {
        continue;
      }
      if (typeof ref !== 'object' || ref === null) continue;
      const deliveryId = (ref as { deliveryId?: unknown }).deliveryId;
      if (typeof deliveryId === 'string') started.set(deliveryId, row.uid);
    }
    return started;
  }

  function findEndpoint(factoryId: string, uid: string): EndpointRow {
    const row = db
      .select()
      .from(webhookEndpoints)
      .where(and(eq(webhookEndpoints.factoryId, factoryId), eq(webhookEndpoints.uid, uid)))
      .get();
    if (row === undefined) throw new AppError('resource_not_found', 'Webhook not found', 404);
    return row;
  }

  return async function webhookEndpointRoutes(app: FastifyInstance): Promise<void> {
    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/webhooks',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const rows = db
          .select()
          .from(webhookEndpoints)
          .where(eq(webhookEndpoints.factoryId, factory.id))
          .orderBy(desc(webhookEndpoints.createdAt))
          .all();
        return { endpoints: rows.map((row) => toDto(row, factory.uid)) };
      },
    );

    app.get<{ Params: { uid: string; webhookUid: string } }>(
      '/api/app/factories/:uid/webhooks/:webhookUid',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const row = findEndpoint(factory.id, request.params.webhookUid);
        return { endpoint: toDto(row, factory.uid) };
      },
    );

    app.get<{ Params: { uid: string; webhookUid: string }; Querystring: { limit?: string } }>(
      '/api/app/factories/:uid/webhooks/:webhookUid/deliveries',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const row = findEndpoint(factory.id, request.params.webhookUid);
        const limit = Math.min(Number(request.query.limit ?? 50) || 50, 100);
        const rows = db
          .select()
          .from(webhookDeliveries)
          .where(eq(webhookDeliveries.endpointId, row.id))
          .orderBy(desc(webhookDeliveries.receivedAt))
          .limit(limit)
          .all();
        const startedBy = workItemsStartedByDeliveries(factory.id);
        return {
          deliveries: rows.map((delivery) => ({
            id: delivery.id,
            uid: delivery.uid,
            endpointId: delivery.endpointId,
            deliveryId: delivery.deliveryId,
            outcome: delivery.outcome,
            receivedAt: delivery.receivedAt,
            workItemUid: startedBy.get(delivery.deliveryId) ?? null,
          })),
        };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/webhooks',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { factory, role } = await app.authorizeFactory(request, request.params.uid, 'EDITOR');
        const user = request.auth;
        if (user === null) throw new AppError('not_authorized', 'Sign in required', 401);
        const body = CreateBody.parse(request.body);

        // Provider ingress is deployment-wide: the provider posts to a fixed
        // path, so whichever factory owns the `github`/`slack`/... endpoint
        // receives that traffic. Letting any factory editor claim the name
        // would let them take another factory's ingress, so it is admin-only.
        if (PROVIDER_ENDPOINT_NAMES.has(body.name.toLowerCase()) && !atLeast(role, 'ADMIN')) {
          throw new AppError(
            'not_authorized',
            'Only a factory admin may create a provider webhook endpoint',
            403,
          );
        }

        if (body.authMode === 'signature' && !body.signatureScheme) {
          throw new AppError(
            'invalid_request',
            'A signature webhook must name its scheme',
            400,
          );
        }

        const existing = db
          .select({ id: webhookEndpoints.id })
          .from(webhookEndpoints)
          .where(eq(webhookEndpoints.factoryId, factory.id))
          .all();
        if (existing.length >= MAX_WEBHOOKS_PER_FACTORY) {
          throw new AppError(
            'conflict',
            `A factory may have at most ${MAX_WEBHOOKS_PER_FACTORY} webhooks`,
            422,
          );
        }

        // The URL token is shown once and stored only as a digest.
        const token = body.authMode === 'url_token' ? randomBytes(24).toString('base64url') : null;
        const tokenHash =
          token === null ? '' : createHash('sha256').update(token, 'utf8').digest('hex');

        const id = newId.webhook();
        const now = new Date().toISOString();
        try {
          db.transaction(() => {
            db.insert(webhookEndpoints)
              .values({
                id,
                uid: randomUUID(),
                factoryId: factory.id,
                name: body.name,
                tokenHash,
                authMode: body.authMode,
                signatureScheme:
                  body.authMode === 'signature' ? (body.signatureScheme ?? null) : null,
                secretName: body.secretName ?? null,
                deliveryIdHeader: body.deliveryIdHeader ?? null,
                enabled: body.enabled ?? true,
                source: 'UI',
                createdAt: now,
                updatedAt: now,
              })
              .run();
            writeAudit(db, {
              actorUserId: user.id,
              action: 'webhook.create',
              subjectType: 'webhook_endpoint',
              subjectId: id,
              // The token never reaches the audit log; only its mode does.
              detail: { factoryId: factory.id, name: body.name, authMode: body.authMode },
            });
          });
        } catch (error) {
          if (isUniqueViolation(error)) {
            throw new AppError('conflict', 'A webhook with that name already exists', 409);
          }
          throw error;
        }

        const created = db
          .select()
          .from(webhookEndpoints)
          .where(eq(webhookEndpoints.id, id))
          .get();
        if (created === undefined) throw new AppError('internal_error', 'Webhook lost', 500);
        reply.code(201);
        return {
          endpoint: toDto(created, factory.uid),
          ...(token === null ? {} : { token }),
        };
      },
    );

    app.patch<{ Params: { uid: string; webhookUid: string } }>(
      '/api/app/factories/:uid/webhooks/:webhookUid',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'EDITOR');
        const user = request.auth;
        if (user === null) throw new AppError('not_authorized', 'Sign in required', 401);
        const existing = findEndpoint(factory.id, request.params.webhookUid);
        if (existing.source === 'DEFINITION') {
          throw new AppError(
            'invalid_request',
            'This webhook is declared in the definition tree; change it there',
            409,
          );
        }
        const body = UpdateBody.parse(request.body);

        const patch: Partial<typeof webhookEndpoints.$inferInsert> = {
          updatedAt: new Date().toISOString(),
        };
        if (body.name !== undefined) patch.name = body.name;
        if (body.enabled !== undefined) patch.enabled = body.enabled;
        if (body.deliveryIdHeader !== undefined) patch.deliveryIdHeader = body.deliveryIdHeader;

        try {
          db.transaction(() => {
            db.update(webhookEndpoints)
              .set(patch)
              .where(eq(webhookEndpoints.id, existing.id))
              .run();
            writeAudit(db, {
              actorUserId: user.id,
              action: 'webhook.update',
              subjectType: 'webhook_endpoint',
              subjectId: existing.id,
              detail: { fields: Object.keys(body) },
            });
          });
        } catch (error) {
          if (isUniqueViolation(error)) {
            throw new AppError('conflict', 'A webhook with that name already exists', 409);
          }
          throw error;
        }

        const updated = db
          .select()
          .from(webhookEndpoints)
          .where(eq(webhookEndpoints.id, existing.id))
          .get();
        if (updated === undefined) throw new AppError('internal_error', 'Webhook lost', 500);
        return { endpoint: toDto(updated, factory.uid) };
      },
    );

    app.delete<{ Params: { uid: string; webhookUid: string } }>(
      '/api/app/factories/:uid/webhooks/:webhookUid',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'EDITOR');
        const user = request.auth;
        if (user === null) throw new AppError('not_authorized', 'Sign in required', 401);
        const existing = findEndpoint(factory.id, request.params.webhookUid);

        if (existing.source === 'DEFINITION') {
          throw new AppError(
            'invalid_request',
            'This webhook is declared in the definition tree; remove it there',
            409,
          );
        }

        db.transaction(() => {
          db.delete(webhookEndpoints).where(eq(webhookEndpoints.id, existing.id)).run();
          writeAudit(db, {
            actorUserId: user.id,
            action: 'webhook.delete',
            subjectType: 'webhook_endpoint',
            subjectId: existing.id,
            detail: { name: existing.name },
          });
        });
        reply.code(204);
        return null;
      },
    );
  };
}
