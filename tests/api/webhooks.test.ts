import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { closeApp, makeApp, type TestContext } from './helpers';
import { webhookDeliveries, workItems } from '../../src/db/schema';
import { hashToken } from '../../src/core/crypto';
import { createSecret } from '../../src/core/secrets';

const SECRET = 'whsec_ingress_test';
/** Secret names are uppercase by the store's own rule. */
const SECRET_NAME = 'WEBHOOK_SIGNING';

interface Seeded {
  uid: string;
  endpointId: string;
}

async function seedEndpoint(
  ctx: TestContext,
  options: { authMode: 'token' | 'url_token' | 'signature'; signatureScheme?: string } = {
    authMode: 'token',
  },
): Promise<Seeded> {
  const factoryRow = ctx.sqlite
    .prepare('select id, team_id from factories limit 1')
    .get() as { id: string; team_id: string };

  createSecret(ctx.db, {
    teamId: factoryRow.team_id,
    factoryId: factoryRow.id,
    name: SECRET_NAME,
    value: SECRET,
    actorUserId: null,
    // The harness's FACTORY_SECRET_KEY decodes to this fixed key.
    key: Buffer.alloc(32, 7),
  });

  const endpointId = 'wh_test_1';
  const uid = 'whuid_test_1';
  ctx.sqlite
    .prepare(
      `insert into webhook_endpoints
        (id,uid,factory_id,name,token_hash,auth_mode,signature_scheme,secret_name,delivery_id_header,enabled,created_at,updated_at)
       values (?,?,?,?,?,?,?,?,?,1,?,?)`,
    )
    .run(
      endpointId,
      uid,
      factoryRow.id,
      'test-source',
      hashToken('url-token-abc'),
      options.authMode,
      options.signatureScheme ?? null,
      SECRET_NAME,
      null,
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    );

  ctx.sqlite
    .prepare(
      `insert into automations (id,uid,factory_id,name,provider,event,filters,prompt,enabled,source,created_at,updated_at)
       values ('auto_wh','auto-wh-uid',?,'custom','webhook','received',?,'Handle the delivery',1,'UI',?,?)`,
    )
    .run(
      factoryRow.id,
      // A real filter, so the test fails if the route stops emitting
      // `webhook_ids` or stops naming the source endpoint.
      JSON.stringify({ webhook_ids: ['test-source'] }),
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    );

  return { uid, endpointId };
}

/** Outcomes recorded for this test's endpoint, oldest first. */
function deliveryOutcomes(ctx: TestContext, endpointId: string): string[] {
  return ctx.db
    .select({ outcome: webhookDeliveries.outcome })
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.endpointId, endpointId))
    .all()
    .map((row) => row.outcome);
}

/** Work items this test created, ignoring the demo seed. */
function webhookWorkItems(ctx: TestContext) {
  return ctx.db
    .select()
    .from(workItems)
    .where(eq(workItems.sourceType, 'WEBHOOK'))
    .all();
}

describe('POST /webhooks/w/:uid', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await makeApp();
  });

  afterEach(async () => {
    await closeApp(ctx);
  });

  it('accepts an authenticated delivery with 202 and starts a work item', async () => {
    const seeded = await seedEndpoint(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/webhooks/w/${seeded.uid}`,
      headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
      payload: { hello: 'world' },
    });

    expect(response.statusCode).toBe(202);
    const body = response.json() as { delivery_id: string; enqueued: boolean };
    expect(body.delivery_id).toBeTruthy();
    expect(body.enqueued).toBe(true);
    // The demo seed already holds work items; count only webhook-created ones.
    expect(webhookWorkItems(ctx)).toHaveLength(1);
  });

  it('rejects a bad token with 401 and starts nothing', async () => {
    const seeded = await seedEndpoint(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/webhooks/w/${seeded.uid}`,
      headers: { authorization: 'Bearer wrong', 'content-type': 'application/json' },
      payload: { hello: 'world' },
    });

    expect(response.statusCode).toBe(401);
    expect(webhookWorkItems(ctx)).toHaveLength(0);
  });

  it('returns 404 for an unknown endpoint', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/w/whuid_missing',
      headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
      payload: {},
    });
    expect(response.statusCode).toBe(404);
  });

  it('returns 404 for a disabled endpoint', async () => {
    const seeded = await seedEndpoint(ctx);
    ctx.sqlite.prepare('update webhook_endpoints set enabled = 0 where id = ?').run(seeded.endpointId);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/webhooks/w/${seeded.uid}`,
      headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
      payload: {},
    });
    expect(response.statusCode).toBe(404);
  });

  it('acknowledges a duplicate delivery without creating a second work item', async () => {
    const seeded = await seedEndpoint(ctx);
    const headers = {
      authorization: `Bearer ${SECRET}`,
      'content-type': 'application/json',
      'x-warp-delivery-id': 'fixed-delivery',
    };

    const first = await ctx.app.inject({
      method: 'POST',
      url: `/webhooks/w/${seeded.uid}`,
      headers,
      payload: { hello: 'world' },
    });
    const second = await ctx.app.inject({
      method: 'POST',
      url: `/webhooks/w/${seeded.uid}`,
      headers,
      payload: { hello: 'world' },
    });

    expect(first.statusCode).toBe(202);
    expect(second.statusCode).toBe(202);
    expect((second.json() as { duplicate: boolean }).duplicate).toBe(true);
    expect(webhookWorkItems(ctx)).toHaveLength(1);
  });

  it('records INVALID_JSON and returns 400 when an authenticated body will not parse', async () => {
    const seeded = await seedEndpoint(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/webhooks/w/${seeded.uid}`,
      headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(response.statusCode).toBe(400);
    expect(deliveryOutcomes(ctx, seeded.endpointId)).toEqual(['INVALID_JSON']);
    expect(webhookWorkItems(ctx)).toHaveLength(0);
  });

  it('answers 401, not 400, when an unauthenticated body is also malformed', async () => {
    const seeded = await seedEndpoint(ctx);
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/webhooks/w/${seeded.uid}`,
      headers: { authorization: 'Bearer wrong', 'content-type': 'application/json' },
      payload: '{not json',
    });

    // Authentication is checked before parsing, so an unauthenticated caller
    // learns nothing about the payload: a parse error would be an oracle.
    expect(response.statusCode).toBe(401);
    expect(deliveryOutcomes(ctx, seeded.endpointId)).toEqual(['UNAUTHORIZED']);
    expect(webhookWorkItems(ctx)).toHaveLength(0);
  });

  it('returns 429 with Retry-After past the token bucket limit', async () => {
    const seeded = await seedEndpoint(ctx);
    let limited: { statusCode: number; headers: Record<string, unknown> } | undefined;
    for (let i = 0; i < 61; i += 1) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: `/webhooks/w/${seeded.uid}`,
        headers: {
          authorization: `Bearer ${SECRET}`,
          'content-type': 'application/json',
          'x-warp-delivery-id': `d${i}`,
        },
        payload: { i },
      });
      if (response.statusCode === 429) {
        limited = { statusCode: response.statusCode, headers: response.headers };
        break;
      }
    }
    expect(limited?.statusCode).toBe(429);
    expect(limited?.headers['retry-after']).toBeDefined();
  });

  it('accepts a URL token on the second path segment', async () => {
    const seeded = await seedEndpoint(ctx, { authMode: 'url_token' });
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/webhooks/w/${seeded.uid}/url-token-abc`,
      headers: { 'content-type': 'application/json' },
      payload: { hello: 'world' },
    });
    expect(response.statusCode).toBe(202);
  });

  it('rejects a wrong URL token', async () => {
    const seeded = await seedEndpoint(ctx, { authMode: 'url_token' });
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/webhooks/w/${seeded.uid}/wrong-token`,
      headers: { 'content-type': 'application/json' },
      payload: { hello: 'world' },
    });
    expect(response.statusCode).toBe(401);
  });

  it('accepts a GitHub signature', async () => {
    const seeded = await seedEndpoint(ctx, { authMode: 'signature', signatureScheme: 'github' });
    const payload = JSON.stringify({ action: 'opened' });
    const signature = createHmac('sha256', SECRET).update(payload, 'utf8').digest('hex');
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/webhooks/w/${seeded.uid}`,
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': `sha256=${signature}`,
      },
      payload,
    });
    expect(response.statusCode).toBe(202);
  });

  it('rejects a bad signature', async () => {
    const seeded = await seedEndpoint(ctx, { authMode: 'signature', signatureScheme: 'github' });
    const response = await ctx.app.inject({
      method: 'POST',
      url: `/webhooks/w/${seeded.uid}`,
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': `sha256=${'0'.repeat(64)}`,
      },
      payload: JSON.stringify({ action: 'opened' }),
    });
    expect(response.statusCode).toBe(401);
  });

  it('keeps the payload for an accepted delivery but not a rejected one', async () => {
    const seeded = await seedEndpoint(ctx);
    await ctx.app.inject({
      method: 'POST',
      url: `/webhooks/w/${seeded.uid}`,
      headers: {
        authorization: `Bearer ${SECRET}`,
        'content-type': 'application/json',
        'x-warp-delivery-id': 'ok-1',
      },
      payload: { keep: 'me' },
    });
    await ctx.app.inject({
      method: 'POST',
      url: `/webhooks/w/${seeded.uid}`,
      headers: {
        authorization: 'Bearer wrong',
        'content-type': 'application/json',
        'x-warp-delivery-id': 'bad-1',
      },
      payload: { secret: 'do not keep' },
    });

    const rows = ctx.db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.endpointId, seeded.endpointId))
      .all();
    const accepted = rows.find((row) => row.deliveryId === 'ok-1')!;
    const rejected = rows.find((row) => row.deliveryId === 'bad-1')!;
    expect(accepted.payload).toContain('keep');
    expect(rejected.payload).toBeNull();
  });
});
