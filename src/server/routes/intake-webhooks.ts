import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../../db/client';
import { factories, secrets, webhookEndpoints } from '../../db/schema';
import { decryptSecret } from '../../core/crypto';
import { enqueueFromEvent } from '../../core/intake';
import type { CreatedWorkItem } from '../../core/intake';
import { dispatchNextRun } from '../../core/orchestrator/worker';
import type { WorkerDeps } from '../../core/orchestrator/worker';
import { providerEventName } from '../../core/provider-events';
import { deliveryIdFor, verifyWebhook } from '../../core/webhook-auth';
import { AppError, errorResponse } from '../../shared/errors';
import type { AuthMode, Headers, SignatureScheme } from '../../core/webhook-auth';
import {
  createWebhookRateLimiter,
  isDuplicateDelivery,
  recordDelivery,
  type TokenBucket,
} from '../../core/webhooks';

/** §11.5: 256 KB body limit. */
export const WEBHOOK_BODY_LIMIT = 256 * 1024;

interface IngressDeps {
  db: Db;
  dataDir: string;
  secretKey: Buffer;
  now?: () => string;
  bucket?: TokenBucket;
  /**
   * Needed to start the TRIAGE run for a newly created work item. Omitted in
   * tests that only assert the item exists.
   */
  worker?: WorkerDeps;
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

/** First value of a header, which may arrive repeated as an array. */
function one(headers: Headers, name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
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

/**
 * A provider posts to a fixed path with no factory in it, so the endpoint that
 * receives it is deployment-wide configuration. `webhook_endpoints_provider_idx`
 * makes those names single-owner; without it a factory could register a
 * `github` endpoint and shadow (or take) GitHub's traffic.
 */
function resolveProviderEndpoint(db: Db, provider: string): EndpointRow | undefined {
  return db
    .select()
    .from(webhookEndpoints)
    .where(and(eq(webhookEndpoints.name, provider), eq(webhookEndpoints.enabled, true)))
    .get();
}

export function createWebhookIngressRoutes(deps: IngressDeps) {
  const { db, dataDir, secretKey } = deps;
  const now = deps.now ?? (() => new Date().toISOString());
  const bucket = deps.bucket ?? createWebhookRateLimiter();

  /**
   * Starts the next run for an item intake created or continued. It runs after
   * the delivery transaction commits, so a dispatcher refusal cannot roll back
   * the delivery record. `enqueueRun` throws on a refused dispatch (an active
   * run, a closed item), and by then the delivery is already ACCEPTED; letting
   * it escape would answer 500 for a delivery the provider then retries and
   * gets 202 "duplicate" for. A refusal is therefore swallowed: the item still
   * exists and can be started by hand.
   */
  const dispatch = (item: CreatedWorkItem, log: FastifyBaseLogger): void => {
    if (deps.worker === undefined) return;
    try {
      dispatchNextRun(deps.worker, {
        factoryId: item.factoryId,
        workItemId: item.workItemId,
        title: item.title,
        prompt: item.prompt,
        requesterUserId: null,
      });
    } catch (error) {
      // A dispatcher refusal leaves the delivery valid and the item startable.
      log.warn(
        { err: error, workItemId: item.workItemId },
        'intake could not start a run; the work item stays startable',
      );
    }
  };

  /** §9.4: a follow-up queues a continuation run for the item's current stage. */
  const continueRun = (item: CreatedWorkItem | undefined, log: FastifyBaseLogger): void => {
    if (item === undefined) return;
    // `nextDispatchFor` refuses a WAITING_ON_HUMAN item that still holds a
    // checkpoint, so an inbound follow-up cannot clear a human gate.
    dispatch(item, log);
  };

  const startRun = (
    created: CreatedWorkItem | undefined,
    log: FastifyBaseLogger,
  ): void => {
    if (created === undefined || deps.worker === undefined) return;
    deps.worker.events.publish({
      type: 'work_item.created',
      factoryId: created.factoryId,
      factoryUid: created.factoryUid,
      workItemUid: created.workItemUid,
      data: { title: created.title, stage: 'TRIAGE', status: 'ACTIVE' },
    });
    dispatch(created, log);
  };

  return async function webhookIngressRoutes(app: FastifyInstance): Promise<void> {
    // A signature is computed over the exact bytes received, so the raw body is
    // kept instead of being re-serialized from the parsed object. Parsing is
    // deferred to the handler: authentication must run first, or an
    // unauthenticated caller could distinguish a bad body from a bad token.
    // The parser's own cap sits above the documented limit so that a body
    // between the two is refused by the handler and logged as TOO_LARGE
    // instead of vanishing in a parser-level 413.
    app.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer', bodyLimit: WEBHOOK_BODY_LIMIT * 4 },
      (request, body, done) => {
        (request as unknown as RawRequest).rawBody = body as Buffer;
        done(null, {});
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
        return errorResponse(new AppError('resource_not_found', 'Webhook not found', 404));
      }

      const config = configOf(endpoint);
      // Signature verification and the body digest run over the bytes exactly
      // as they arrived; the decoded string is only for JSON parsing and for
      // what the delivery log stores.
      const rawBytes = (request as unknown as RawRequest).rawBody ?? Buffer.from('');
      const rawBody = rawBytes.toString('utf8');
      const headers = headersOf(request);
      const receivedAt = now();

      // The bucket is consulted before any write, so an unauthenticated sender
      // can neither fill the delivery log nor trim an endpoint's retained rows.
      bucket.prune(Date.parse(receivedAt));
      const limited = bucket.take(Date.parse(receivedAt), endpoint.id);
      if (!limited.allowed) {
        reply.header('retry-after', String(limited.retryAfterSeconds));
        reply.code(429);
        return errorResponse(new AppError('resource_unavailable', 'Too many deliveries', 429));
      }

      if (rawBytes.length > WEBHOOK_BODY_LIMIT) {
        recordDelivery(db, {
          endpointId: endpoint.id,
          deliveryId: deliveryIdFor({ endpoint: config, headers, rawBody: rawBytes }),
          outcome: 'TOO_LARGE',
          payload: rawBody,
          receivedAt,
        });
        reply.code(413);
        return errorResponse(new AppError('invalid_request', 'Payload exceeds 256 KB', 413));
      }

      const verified = verifyWebhook(
        config,
        headers,
        rawBytes,
        resolveSecret(db, endpoint, secretKey),
        params.token,
        Date.parse(receivedAt),
      );
      if (!verified.ok) {
        recordDelivery(db, {
          endpointId: endpoint.id,
          deliveryId: deliveryIdFor({ endpoint: config, headers, rawBody: rawBytes }),
          outcome: 'UNAUTHORIZED',
          payload: rawBody,
          receivedAt,
        });
        reply.code(401);
        return errorResponse(new AppError('authentication_required', 'Webhook authentication failed', 401));
      }

      const deliveryId = deliveryIdFor({ endpoint: config, headers, rawBody: rawBytes });

      let parsed: unknown;
      try {
        parsed = rawBody === '' ? {} : JSON.parse(rawBody);
      } catch {
        recordDelivery(db, {
          endpointId: endpoint.id,
          deliveryId,
          outcome: 'INVALID_JSON',
          payload: rawBody,
          receivedAt,
        });
        reply.code(400);
        return errorResponse(new AppError('invalid_request', 'Body is not valid JSON', 400));
      }

      // A retry of an already-accepted delivery starts nothing. This read is a
      // fast path only: the authoritative check is inside the transaction
      // below, because two processes can both pass a check that runs before it.
      if (isDuplicateDelivery(db, endpoint.id, deliveryId)) {
        reply.code(202);
        return { delivery_id: deliveryId, duplicate: true };
      }

      // Enqueue and the ACCEPTED row commit together. Split across two
      // transactions, a crash between them would leave the delivery unclaimed
      // and a provider retry would start the work twice.
      const result = db.transaction(
        (tx) => {
          const txDb = tx as unknown as Db;
          // Re-check under the write lock. Two concurrent deliveries of the
          // same id both pass the read above; only one may enqueue, or the
          // loser would create a work item that `recordDelivery` then reports
          // as a duplicate, leaving an item nothing claims.
          if (isDuplicateDelivery(txDb, endpoint.id, deliveryId)) {
            return { duplicate: true as const };
          }
          const enqueued = enqueueFromEvent(txDb, {
            factoryId: endpoint.factoryId,
            provider: 'webhook',
            event: 'received',
            payload: parsed,
            deliveryId,
            // `webhook_ids` matches the source the operator names in the
            // automation (`webhook_ids: [sentry-alerts]`), not the internal row id.
            webhookId: endpoint.name,
            dataDir,
            now,
          });

          recordDelivery(txDb, {
            endpointId: endpoint.id,
            deliveryId,
            outcome: 'ACCEPTED',
            payload: rawBody,
            receivedAt,
          });

          return { duplicate: false as const, ...enqueued };
        },
        { behavior: 'immediate' },
      );

      if (result.duplicate) {
        reply.code(202);
        return { delivery_id: deliveryId, duplicate: true };
      }

      startRun(result.created, request.log);
      continueRun(result.continuation, request.log);
      reply.code(202);
      return { delivery_id: deliveryId, enqueued: result.enqueued };
    };

    app.post('/webhooks/w/:uid', handle);
    // The URL-token variant: the token is in the path and compared as a hash.
    app.post('/webhooks/w/:uid/:token', handle);

    // Provider webhooks arrive at a fixed path. The factory is resolved from
    // the provider endpoint configured for that provider, and each verifies its
    // own signature scheme before anything is normalized.
    for (const route of PROVIDER_ROUTES) {
      app.post(route.path, async (request, reply) => {
        const headers = headersOf(request);
        // The content-type parser keeps only the bytes, so a signature is
        // checked over exactly what arrived. Parsing happens after verification,
        // except for Slack's unsigned handshake, which must be detected first.
        const rawBytes = (request as unknown as RawRequest).rawBody ?? Buffer.from('');
        const rawBody = rawBytes.toString('utf8');
        const receivedAt = now();
        const parseBody = (): Record<string, unknown> | undefined => {
          try {
            const parsed: unknown = rawBody === '' ? {} : JSON.parse(rawBody);
            return typeof parsed === 'object' && parsed !== null
              ? (parsed as Record<string, unknown>)
              : undefined;
          } catch {
            return undefined;
          }
        };

        const endpoint = resolveProviderEndpoint(db, route.provider);

        // Slack's one-time URL verification carries no signature and creates
        // no work, so it must be answered before any auth check. This is the one
        // place the body is read before verification; Slack sends no signature
        // for the handshake and the response reveals only the caller's own value.
        if (route.provider === 'slack') {
          const handshake = parseBody();
          if (handshake?.type === 'url_verification') {
            reply.code(200);
            return { challenge: handshake.challenge };
          }
        }

        if (endpoint === undefined) {
          reply.code(404);
          return errorResponse(new AppError('resource_not_found', 'No endpoint for this provider', 404));
        }

        // The custom route caps and rate-limits before any write; a provider
        // path must do the same, or an unauthenticated sender can push
        // unbounded bodies through it. The bucket is consulted first so a
        // rate-limited caller cannot grow the delivery log by sending an
        // oversized body, which is why a rate-limited delivery is not recorded.
        bucket.prune(Date.parse(receivedAt));
        const limited = bucket.take(Date.parse(receivedAt), endpoint.id);
        if (!limited.allowed) {
          reply.header('retry-after', String(limited.retryAfterSeconds));
          reply.code(429);
          return errorResponse(new AppError('resource_unavailable', 'Too many deliveries', 429));
        }

        if (rawBytes.length > WEBHOOK_BODY_LIMIT) {
          recordDelivery(db, {
            endpointId: endpoint.id,
            deliveryId: deliveryIdFor({ endpoint: configOf(endpoint), headers, rawBody: rawBytes }),
            outcome: 'TOO_LARGE',
            payload: rawBody,
            receivedAt,
          });
          reply.code(413);
          return errorResponse(new AppError('invalid_request', 'Payload exceeds 256 KB', 413));
        }

        // A provider posts to a fixed path with no token, so only a signature
        // can authenticate it. Any other mode would leave ingress open; reject
        // it rather than silently accepting unauthenticated deliveries.
        const config = configOf(endpoint);
        if (config.authMode !== 'signature') {
          reply.code(401);
          return errorResponse(
            new AppError(
              'authentication_required',
              'Provider webhooks require signature authentication',
              401,
            ),
          );
        }

        // The scheme is a property of the route: a provider always signs the
        // same way, and an endpoint's stored scheme describes a custom webhook,
        // not this fixed path. Trusting the stored value would let a `github`
        // endpoint verify GitHub HMAC on Slack traffic.
        const verified = verifyWebhook(
          { ...config, signatureScheme: PROVIDER_SCHEMES[route.provider] },
          headers,
          rawBytes,
          resolveSecret(db, endpoint, secretKey),
          undefined,
          Date.parse(now()),
        );
        if (!verified.ok) {
          recordDelivery(db, {
            endpointId: endpoint.id,
            deliveryId: deliveryIdFor({ endpoint: config, headers, rawBody: rawBytes }),
            outcome: 'UNAUTHORIZED',
            payload: rawBody,
            receivedAt: now(),
          });
          reply.code(401);
          return errorResponse(new AppError('authentication_required', 'Webhook authentication failed', 401));
        }

        const body = parseBody();
        if (body === undefined) {
          recordDelivery(db, {
            endpointId: endpoint.id,
            deliveryId: deliveryIdFor({ endpoint: config, headers, rawBody: rawBytes }),
            outcome: 'INVALID_JSON',
            payload: rawBody,
            receivedAt: now(),
          });
          reply.code(400);
          return errorResponse(new AppError('invalid_request', 'Body is not valid JSON', 400));
        }

        const event = providerEventName(route.provider, headers, body);

        if (event === undefined) {
          // An event type the factory cannot act on is acknowledged, not failed:
          // a provider retries a non-2xx, and the retry would never succeed.
          reply.code(202);
          return { accepted: false, reason: 'unsupported event' };
        }

        const deliveryId =
          one(headers, 'x-github-delivery') ??
          one(headers, 'x-warp-delivery-id') ??
          deliveryIdFor({ endpoint: config, headers, rawBody: rawBytes });

        // A provider retries a delivery it did not see acknowledged, so the
        // same delivery id must not start the work twice. This read is a fast
        // path only; the authoritative check is inside the transaction.
        if (isDuplicateDelivery(db, endpoint.id, deliveryId)) {
          reply.code(202);
          return { delivery_id: deliveryId, duplicate: true };
        }

        // Enqueue and the ACCEPTED row commit together: a crash between them
        // would leave the delivery unclaimed and a retry would double-enqueue.
        const result = db.transaction(
          (tx) => {
            const txDb = tx as unknown as Db;
            // Two concurrent deliveries of one id both pass the read above;
            // only one may enqueue, or the loser leaves an orphan work item.
            if (isDuplicateDelivery(txDb, endpoint.id, deliveryId)) {
              return { duplicate: true as const };
            }
            const enqueued = enqueueFromEvent(txDb, {
              factoryId: endpoint.factoryId,
              provider: route.provider,
              event,
              payload: body,
              deliveryId,
              dataDir,
              now,
            });

            recordDelivery(txDb, {
              endpointId: endpoint.id,
              deliveryId,
              outcome: 'ACCEPTED',
              payload: rawBody,
              receivedAt: now(),
            });

            return { duplicate: false as const, ...enqueued };
          },
          { behavior: 'immediate' },
        );

        if (result.duplicate) {
          reply.code(202);
          return { delivery_id: deliveryId, duplicate: true };
        }

        startRun(result.created, request.log);
        continueRun(result.continuation, request.log);
        reply.code(202);
        return {
          delivery_id: deliveryId,
          enqueued: result.enqueued,
          continued: result.continued ?? false,
        };
      });
    }
  };
}

/** The scheme each provider route verifies with, regardless of what is stored. */
const PROVIDER_SCHEMES: Record<ProviderRoute['provider'], SignatureScheme> = {
  github: 'github',
  slack: 'slack',
  linear: 'linear',
  jira: 'jira',
  gitlab: 'gitlab',
  azure_devops: 'azure_devops',
  teams: 'teams',
};

type ProviderRoute = {
  path: string;
  provider: 'github' | 'slack' | 'linear' | 'jira' | 'gitlab' | 'azure_devops' | 'teams';
};

const PROVIDER_ROUTES: ProviderRoute[] = [
  { path: '/webhooks/github', provider: 'github' },
  { path: '/webhooks/slack', provider: 'slack' },
  { path: '/webhooks/linear', provider: 'linear' },
  { path: '/webhooks/jira', provider: 'jira' },
  { path: '/webhooks/gitlab', provider: 'gitlab' },
  { path: '/webhooks/azure-devops', provider: 'azure_devops' },
  { path: '/webhooks/teams', provider: 'teams' },
];
