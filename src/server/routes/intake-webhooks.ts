import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../../db/client';
import { factories, secrets, webhookEndpoints } from '../../db/schema';
import { decryptSecret } from '../../core/crypto';
import { enqueueFromEvent } from '../../core/intake';
import { deliveryIdFor, verifyWebhook } from '../../core/webhook-auth';
import type { AuthMode, Headers, SignatureScheme } from '../../core/webhook-auth';
import {
  createWebhookRateLimiter,
  recentDeliveries,
  recordDelivery,
  type TokenBucket,
} from '../../core/webhooks';

/** §11.5: 256 KB body limit. */
export const WEBHOOK_BODY_LIMIT = 256 * 1024;

/** §11.5: at most 20 webhooks per factory. */
export const MAX_WEBHOOKS_PER_FACTORY = 20;

interface IngressDeps {
  db: Db;
  dataDir: string;
  secretKey: Buffer;
  now?: () => string;
  bucket?: TokenBucket;
}

type RawRequest = { rawBody?: Buffer } & Record<string, unknown>;

type EndpointRow = typeof webhookEndpoints.$inferSelect;

interface EndpointConfig {
  uid: string;
  authMode: AuthMode;
  tokenHash: string;
  signatureScheme: SignatureScheme | undefined;
  deliveryIdHeader: string | undefined;
}

function configOf(row: EndpointRow): EndpointConfig {
  return {
    uid: row.uid,
    authMode: row.authMode as AuthMode,
    tokenHash: row.tokenHash,
    signatureScheme: (row.signatureScheme ?? undefined) as SignatureScheme | undefined,
    deliveryIdHeader: row.deliveryIdHeader ?? undefined,
  };
}

function headersOf(request: { headers: Record<string, unknown> }): Headers {
  const out: Headers = {};
  for (const [key, value] of Object.entries(request.headers)) {
    if (typeof value === 'string') out[key] = value;
    else if (Array.isArray(value)) out[key] = value.map(String);
  }
  return out;
}

/**
 * The signing secret lives in the managed-secret store, never on the endpoint
 * row: `secret_name` is a pointer. A factory-scoped secret wins over a
 * team-scoped one, and a missing secret fails closed rather than accepting.
 */
function resolveSecret(db: Db, row: EndpointRow, secretKey: Buffer): string | undefined {
  if (row.secretName === null || row.secretName === '') return undefined;

  const factoryScoped = db
    .select()
    .from(secrets)
    .where(and(eq(secrets.factoryId, row.factoryId), eq(secrets.name, row.secretName)))
    .get();

  let found = factoryScoped;
  if (found === undefined) {
    const factory = db.select().from(factories).where(eq(factories.id, row.factoryId)).get();
    if (factory === undefined) return undefined;
    found = db
      .select()
      .from(secrets)
      .where(
        and(
          eq(secrets.teamId, factory.teamId),
          isNull(secrets.factoryId),
          eq(secrets.name, row.secretName),
        ),
      )
      .get();
  }
  if (found === undefined) return undefined;

  return decryptSecret({ ciphertext: found.ciphertext, iv: found.iv, tag: found.tag }, secretKey);
}

export function createWebhookIngressRoutes(deps: IngressDeps) {
  const { db, dataDir, secretKey } = deps;
  const now = deps.now ?? (() => new Date().toISOString());
  const bucket = deps.bucket ?? createWebhookRateLimiter();

  return async function webhookIngressRoutes(app: FastifyInstance): Promise<void> {
    // A signature is computed over the exact bytes received, so the raw body is
    // kept instead of being re-serialized from the parsed object.
    app.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer', bodyLimit: WEBHOOK_BODY_LIMIT },
      (request, body, done) => {
        const buffer = body as Buffer;
        (request as unknown as RawRequest).rawBody = buffer;
        try {
          const text = buffer.toString('utf8');
          done(null, text === '' ? {} : JSON.parse(text));
        } catch {
          done(Object.assign(new Error('invalid json'), { statusCode: 400 }), undefined);
        }
      },
    );

    const handle = async (request: FastifyRequest, reply: FastifyReply) => {
      const params = request.params as { uid: string; token?: string };

      const endpoint = db
        .select()
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.uid, params.uid))
        .get();
      if (endpoint === undefined || !endpoint.enabled) {
        reply.code(404);
        return { error: { code: 'not_found', message: 'Webhook not found' } };
      }

      const config = configOf(endpoint);
      const rawBody = ((request as unknown as RawRequest).rawBody ?? Buffer.from('')).toString(
        'utf8',
      );
      const headers = headersOf(request);
      const receivedAt = now();

      if (Buffer.byteLength(rawBody, 'utf8') > WEBHOOK_BODY_LIMIT) {
        recordDelivery(db, {
          endpointId: endpoint.id,
          deliveryId: deliveryIdFor({ endpoint: config, headers, rawBody }),
          outcome: 'TOO_LARGE',
          payload: rawBody,
          receivedAt,
        });
        reply.code(413);
        return { error: { code: 'too_large', message: 'Payload exceeds 256 KB' } };
      }

      const verified = verifyWebhook(
        config,
        headers,
        rawBody,
        resolveSecret(db, endpoint, secretKey),
        params.token,
        Date.parse(receivedAt),
      );
      if (!verified.ok) {
        recordDelivery(db, {
          endpointId: endpoint.id,
          deliveryId: deliveryIdFor({ endpoint: config, headers, rawBody }),
          outcome: 'UNAUTHORIZED',
          payload: rawBody,
          receivedAt,
        });
        reply.code(401);
        return { error: { code: 'unauthorized', message: 'Webhook authentication failed' } };
      }

      const deliveryId = deliveryIdFor({ endpoint: config, headers, rawBody });

      const limited = bucket.take(Date.parse(receivedAt), endpoint.id);
      if (!limited.allowed) {
        recordDelivery(db, {
          endpointId: endpoint.id,
          deliveryId,
          outcome: 'RATE_LIMITED',
          payload: rawBody,
          receivedAt,
        });
        reply.header('retry-after', String(limited.retryAfterSeconds));
        reply.code(429);
        return { error: { code: 'rate_limited', message: 'Too many deliveries' } };
      }

      const logged = recordDelivery(db, {
        endpointId: endpoint.id,
        deliveryId,
        outcome: 'ACCEPTED',
        payload: rawBody,
        receivedAt,
      });
      if (!logged.inserted) {
        // A retry of a delivery already accepted: acknowledge, start nothing.
        reply.code(202);
        return { delivery_id: deliveryId, duplicate: true };
      }

      const result = enqueueFromEvent(db, {
        factoryId: endpoint.factoryId,
        provider: 'webhook',
        event: 'delivery',
        payload: request.body,
        deliveryId,
        webhookId: endpoint.id,
        dataDir,
        now,
      });

      reply.code(202);
      return { delivery_id: deliveryId, enqueued: result.enqueued };
    };

    app.post('/webhooks/w/:uid', handle);
    // The URL-token variant: the token is in the path and compared as a hash.
    app.post('/webhooks/w/:uid/:token', handle);

    app.get('/api/app/webhooks/:uid/deliveries', { preHandler: app.authenticate }, async (request) => {
      const { uid } = request.params as { uid: string };
      const endpoint = db
        .select()
        .from(webhookEndpoints)
        .where(eq(webhookEndpoints.uid, uid))
        .get();
      if (endpoint === undefined) return { deliveries: [] };
      return {
        deliveries: recentDeliveries(db, endpoint.id).map((row) => ({
          deliveryId: row.deliveryId,
          outcome: row.outcome,
          receivedAt: row.receivedAt,
        })),
      };
    });
  };
}
