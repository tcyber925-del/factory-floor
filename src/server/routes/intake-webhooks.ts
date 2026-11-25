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
  isDuplicateDelivery,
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
        return { error: { code: 'not_found', message: 'Webhook not found' } };
      }

      const config = configOf(endpoint);
      const rawBody = ((request as unknown as RawRequest).rawBody ?? Buffer.from('')).toString(
        'utf8',
      );
      const headers = headersOf(request);
      const receivedAt = now();

      // The bucket is consulted before any write, so an unauthenticated sender
      // can neither fill the delivery log nor trim an endpoint's retained rows.
      const limited = bucket.take(Date.parse(receivedAt), endpoint.id);
      if (!limited.allowed) {
        reply.header('retry-after', String(limited.retryAfterSeconds));
        reply.code(429);
        return { error: { code: 'rate_limited', message: 'Too many deliveries' } };
      }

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
        return { error: { code: 'invalid_request', message: 'Body is not valid JSON' } };
      }

      // A retry of an already-accepted delivery starts nothing. The check is
      // read-only and the ACCEPTED row is written only after enqueue succeeds,
      // so a failure there leaves the delivery unclaimed and a retry can run
      // instead of being swallowed as a duplicate.
      if (isDuplicateDelivery(db, endpoint.id, deliveryId)) {
        reply.code(202);
        return { delivery_id: deliveryId, duplicate: true };
      }

      const result = enqueueFromEvent(db, {
        factoryId: endpoint.factoryId,
        provider: 'webhook',
        event: 'delivery',
        payload: parsed,
        deliveryId,
        webhookId: endpoint.id,
        dataDir,
        now,
      });

      recordDelivery(db, {
        endpointId: endpoint.id,
        deliveryId,
        outcome: 'ACCEPTED',
        payload: rawBody,
        receivedAt,
      });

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
        const rawBody = ((request as unknown as RawRequest).rawBody ?? Buffer.from('')).toString(
          'utf8',
        );
        // The content-type parser keeps only the bytes, so a signature is
        // checked over exactly what arrived. Parsing happens after verification,
        // except for Slack's unsigned handshake, which must be detected first.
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
          return { error: { code: 'not_found', message: 'No endpoint for this provider' } };
        }

        // A provider posts to a fixed path with no token, so only a signature
        // can authenticate it. Any other mode would leave ingress open; reject
        // it rather than silently accepting unauthenticated deliveries.
        const config = configOf(endpoint);
        if (config.authMode !== 'signature') {
          reply.code(401);
          return {
            error: {
              code: 'unauthorized',
              message: 'Provider webhooks require signature authentication',
            },
          };
        }

        const verified = verifyWebhook(
          config,
          headers,
          rawBody,
          resolveSecret(db, endpoint, secretKey),
          undefined,
          Date.parse(now()),
        );
        if (!verified.ok) {
          reply.code(401);
          return { error: { code: 'unauthorized', message: 'Webhook authentication failed' } };
        }

        const body = parseBody();
        if (body === undefined) {
          reply.code(400);
          return { error: { code: 'invalid_request', message: 'Body is not valid JSON' } };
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
          deliveryIdFor({ endpoint: config, headers, rawBody });

        const result = enqueueFromEvent(db, {
          factoryId: endpoint.factoryId,
          provider: route.provider,
          event,
          payload: body,
          deliveryId,
          dataDir,
          now,
        });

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

/** GitHub sends `X-GitHub-Event` plus an `action`; the schema keys on both. */
function githubEventName(headers: Headers, body: Record<string, unknown>): string | undefined {
  const kind = one(headers, 'x-github-event');
  const action = typeof body.action === 'string' ? body.action : undefined;
  const table: Record<string, Record<string, string>> = {
    issues: {
      opened: 'issue_created',
      labeled: 'issue_labeled',
      assigned: 'issue_assigned',
      opened_mentioned: 'issue_mentioned',
    },
    issue_comment: { created: 'issue_commented' },
    pull_request: {
      opened: 'pull_request_opened',
      closed: 'pull_request_closed',
      reopened: 'pull_request_reopened',
      labeled: 'pull_request_labeled',
      synchronize: 'pull_request_synchronized',
      ready_for_review: 'pull_request_ready',
      assigned: 'pull_request_assigned',
    },
    pull_request_review: { submitted: 'pull_request_review_submitted' },
    pull_request_review_comment: { created: 'pull_request_commented' },
    push: { '': 'push' },
    workflow_run: { completed: 'workflow_run_completed' },
    check_suite: { completed: 'check_suite_completed' },
    status: { '': 'commit_status' },
  };
  const events = kind === undefined ? undefined : table[kind];
  if (events === undefined) return undefined;
  return events[action ?? ''] ?? events[''];
}

/**
 * The schema names an event; a provider names it its own way. Slack nests the
 * type under `event.type` and wraps reactions in `event.type` too, so the shape
 * differs per provider rather than being one string field.
 */
function providerEventName(
  provider: 'github' | 'slack' | 'linear' | 'jira' | 'gitlab' | 'azure_devops' | 'teams',
  headers: Headers,
  body: Record<string, unknown>,
): string | undefined {
  if (provider === 'github') return githubEventName(headers, body);

  const event = body.event;
  if (typeof event === 'object' && event !== null) {
    const type = (event as Record<string, unknown>).type;
    if (typeof type === 'string') return type;
  }

  if (typeof body.type === 'string') return body.type;
  if (typeof body.event === 'string') return body.event;
  if (typeof body.action === 'string') return body.action;
  if (typeof body.webhookEvent === 'string') return body.webhookEvent;
  return undefined;
}

const PROVIDER_ROUTES: Array<{
  path: string;
  provider: 'github' | 'slack' | 'linear' | 'jira' | 'gitlab' | 'azure_devops' | 'teams';
}> = [
  { path: '/webhooks/github', provider: 'github' },
  { path: '/webhooks/slack', provider: 'slack' },
  { path: '/webhooks/linear', provider: 'linear' },
  { path: '/webhooks/jira', provider: 'jira' },
  { path: '/webhooks/gitlab', provider: 'gitlab' },
  { path: '/webhooks/azure-devops', provider: 'azure_devops' },
  { path: '/webhooks/teams', provider: 'teams' },
];
