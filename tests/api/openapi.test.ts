import Ajv from 'ajv';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { closeApp, makeApp, type TestContext } from './helpers';

const apps: TestContext[] = [];

afterEach(async () => {
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
});

async function setup(): Promise<TestContext> {
  const ctx = await makeApp();
  apps.push(ctx);
  return ctx;
}

interface Operation {
  tags?: string[];
  summary?: string;
  description?: string;
  parameters?: Array<{ $ref?: string; name?: string }>;
  requestBody?: { content?: Record<string, unknown> };
  responses?: Record<string, { description?: string }>;
}

interface OpenApiDocument {
  openapi: string;
  info: { title: string; version: string; description?: string };
  paths: Record<string, Record<string, Operation>>;
  components: {
    schemas: Record<string, unknown>;
    parameters: Record<string, { name: string; in: string }>;
    securitySchemes: Record<string, unknown>;
  };
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

async function fetchDocument(ctx: TestContext): Promise<OpenApiDocument> {
  const response = await ctx.app.inject({ method: 'GET', url: '/api/openapi.json' });
  expect(response.statusCode).toBe(200);
  expect(response.headers['content-type']).toContain('application/json');
  return response.json() as OpenApiDocument;
}

function operations(doc: OpenApiDocument): Array<{ path: string; method: string; op: Operation }> {
  const found: Array<{ path: string; method: string; op: Operation }> = [];
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const method of METHODS) {
      const op = item[method];
      if (op) found.push({ path, method, op });
    }
  }
  return found;
}

/**
 * Every `:param` and `{param}` becomes `{}` so the route tree Fastify prints and
 * the OpenAPI paths can be compared without caring about parameter names.
 */
function normalizePath(path: string): string {
  return path.replace(/\/:[A-Za-z]+(?:\|:[A-Za-z]+)*/g, '/{}').replace(/\{[A-Za-z]+\}/g, '{}');
}

/**
 * The registered `/api/v1/*` routes, read from the route tree Fastify prints.
 * The tree nests children under their parent and shortens a sibling that shares
 * a prefix by dropping that prefix, so a label is appended to its parent as
 * printed (`/api/v1/factory` + `-inbox` is `/api/v1/factory-inbox`).
 */
function registeredV1Routes(app: FastifyInstance): Set<string> {
  const tree = app.printRoutes({ commonPrefix: false });
  const parents: string[] = [];
  const routes = new Set<string>();
  for (const line of tree.split('\n')) {
    const match = /^([│ ]*)(?:├── |└── )(.*)$/.exec(line);
    if (!match) continue;
    const indent = match[1] ?? '';
    const label = match[2] ?? '';
    const depth = indent.length / 4;
    const withMethods = /^(.*) \(([A-Z, ]+)\)$/.exec(label);
    const segment = withMethods ? (withMethods[1] ?? '') : label;
    const parent = parents[depth - 1] ?? '';
    const path = `${parent}${segment}`;
    parents[depth] = path;
    if (!withMethods) continue;
    for (const method of (withMethods[2] ?? '').split(', ')) {
      if (method === 'HEAD') continue;
      if (path.startsWith('/api/v1/')) {
        routes.add(`${method} ${normalizePath(path)}`);
      }
    }
  }
  return routes;
}

function documentedV1Routes(doc: OpenApiDocument): Set<string> {
  const routes = new Set<string>();
  for (const { path, method } of operations(doc)) {
    if (path.startsWith('/api/v1/')) routes.add(`${method.toUpperCase()} ${normalizePath(path)}`);
  }
  return routes;
}

function statusCodes(op: Operation): number[] {
  return Object.keys(op.responses ?? {}).map(Number);
}

describe('openapi document', () => {
  it('serves a 3.x document with a title and the v1 paths', async () => {
    const ctx = await setup();
    const doc = await fetchDocument(ctx);

    expect(doc.openapi.startsWith('3.')).toBe(true);
    expect(doc.info.title).toBeTruthy();
    expect(doc.info.version).toBeTruthy();
    expect(Object.keys(doc.paths)).toContain('/api/v1/factory/{uid}/tasks');
    expect(Object.keys(doc.paths)).toContain('/api/v1/agent/runs');
  });

  it('documents exactly the /api/v1 routes the app registers', async () => {
    const ctx = await setup();
    const doc = await fetchDocument(ctx);

    const registered = [...registeredV1Routes(ctx.app)].sort();
    const documented = [...documentedV1Routes(doc)].sort();

    // Set equality in both directions: a new route must be documented, and a
    // documented route must exist.
    expect(documented).toEqual(registered);
  });

  it('declares at least one response per v1 operation and never documents /api/app', async () => {
    const ctx = await setup();
    const doc = await fetchDocument(ctx);

    expect(Object.keys(doc.paths).some((path) => path.startsWith('/api/app'))).toBe(false);

    for (const { path, method, op } of operations(doc)) {
      const codes = statusCodes(op);
      expect(codes.length, `${method.toUpperCase()} ${path} declares no response`).toBeGreaterThan(0);
      expect(
        codes.some((code) => code >= 200 && code < 300),
        `${method.toUpperCase()} ${path} declares no success response`,
      ).toBe(true);
      // Every v1 route authenticates, so every one can answer 401.
      expect(codes, `${method.toUpperCase()} ${path} is missing 401`).toContain(401);
    }
  });

  it('declares the status codes the routes can actually produce', async () => {
    const ctx = await setup();
    const doc = await fetchDocument(ctx);
    const codes = (path: string, method: string) => statusCodes(doc.paths[path]?.[method] ?? {});

    expect(codes('/api/v1/factory', 'get')).toEqual(expect.arrayContaining([200, 400, 401]));
    expect(codes('/api/v1/factory/{uid}/tasks', 'post')).toEqual(
      expect.arrayContaining([201, 400, 401, 403, 404]),
    );
    expect(codes('/api/v1/factory/{uid}/tasks/{taskUid}', 'delete')).toEqual(
      expect.arrayContaining([200, 401, 403, 404, 409]),
    );
    expect(codes('/api/v1/factory/{uid}/tasks/{taskUid}/cancel', 'post')).toEqual(
      expect.arrayContaining([200, 401, 403, 404, 409]),
    );
    expect(codes('/api/v1/agent/runs/{runId}', 'get')).toEqual(
      expect.arrayContaining([200, 401, 404]),
    );
    expect(codes('/api/v1/agent/runs/{runId}/followups', 'post')).toEqual(
      expect.arrayContaining([201, 400, 401, 403, 404, 409]),
    );
    expect(codes('/api/v1/agent/runs/{runId}/retry', 'post')).toEqual(
      expect.arrayContaining([201, 401, 403, 404, 409]),
    );
    expect(codes('/api/v1/agent/schedules', 'post')).toEqual(
      expect.arrayContaining([201, 400, 401, 403, 404, 409]),
    );
    expect(codes('/api/v1/agent/schedules/{scheduleId}', 'delete')).toEqual(
      expect.arrayContaining([204, 401, 403, 404, 409]),
    );
    expect(codes('/api/v1/factory-inbox', 'get')).toEqual(
      expect.arrayContaining([200, 400, 401]),
    );
    expect(codes('/api/v1/factory/{factoryUid}/scorers/{scorerUid}/dispatch', 'post')).toEqual(
      expect.arrayContaining([200, 400, 401, 403, 404, 409]),
    );
    expect(codes('/api/v1/mcp/factory', 'post')).toEqual(
      expect.arrayContaining([200, 401, 500]),
    );
  });

  it('documents a 400 invalid_request wherever a body is validated', async () => {
    const ctx = await setup();
    const doc = await fetchDocument(ctx);

    const withBody = operations(doc).filter(({ op }) => op.requestBody !== undefined);
    expect(withBody.length).toBeGreaterThan(5);
    for (const { path, method, op } of withBody) {
      expect(
        statusCodes(op),
        `${method.toUpperCase()} ${path} validates a body but does not document 400`,
      ).toContain(400);
    }
  });

  it('documents the list envelope, limit, cursor and the cursor rejection', async () => {
    const ctx = await setup();
    const doc = await fetchDocument(ctx);

    // The shared parameters are the single definition of `limit` and `cursor`.
    expect(doc.components.parameters.Limit?.name).toBe('limit');
    expect(doc.components.parameters.Cursor?.name).toBe('cursor');

    const listPaths = [
      '/api/v1/factory',
      '/api/v1/factory/{uid}/tasks',
      '/api/v1/factory/{uid}/pull-requests',
      '/api/v1/agent/runs',
      '/api/v1/agent/runs/{runId}/timeline',
      '/api/v1/agent/environments',
      '/api/v1/agent/schedules',
      '/api/v1/factory-inbox',
      '/api/v1/factory/{uid}/scorers',
    ];

    for (const path of listPaths) {
      const op = doc.paths[path]?.get;
      expect(op, `${path} is not documented`).toBeDefined();
      const params = (op?.parameters ?? []).map((param) => param.$ref ?? param.name);
      expect(params, `${path} does not use the shared limit`).toContain(
        '#/components/parameters/Limit',
      );
      expect(params, `${path} does not use the shared cursor`).toContain(
        '#/components/parameters/Cursor',
      );
      // A bad cursor is a 400, not an empty page.
      expect(statusCodes(op ?? {}), `${path} does not document the cursor 400`).toContain(400);

      const schema = op?.responses?.['200'] as
        | { content?: Record<string, { schema?: Record<string, unknown> }> }
        | undefined;
      const body = schema?.content?.['application/json']?.schema;
      const properties = body?.properties as Record<string, unknown> | undefined;
      expect(Object.keys(properties ?? {}).sort(), `${path} does not document the envelope`).toEqual(
        ['data', 'next_cursor'],
      );
    }
  });

  it('states the three corrections to the earlier design text', async () => {
    const ctx = await setup();
    const doc = await fetchDocument(ctx);

    const deleteTask = doc.paths['/api/v1/factory/{uid}/tasks/{taskUid}']?.delete;
    expect(deleteTask?.summary).toMatch(/does not cancel/i);
    expect(deleteTask?.description).toContain('idempotent no-op');
    expect(deleteTask?.description).toContain('409');
    expect(deleteTask?.description).toContain('/tasks/{taskUid}/cancel');

    const listRuns = doc.paths['/api/v1/agent/runs']?.get;
    expect(listRuns?.description).toContain('omits `prompt`');
    expect(listRuns?.description).toContain('/api/v1/agent/runs/{runId}');

    const timeline = doc.paths['/api/v1/agent/runs/{runId}/timeline']?.get;
    expect(timeline?.description).toContain('{ data, next_cursor }');

    const environments = doc.paths['/api/v1/agent/environments']?.get;
    expect(environments?.description).toContain('{ data, next_cursor }');
    expect(environments?.description).toContain('ordered by `id`');
    expect(environments?.description).toContain('no `created_at` column');
  });

  it('validates against a JSON-Schema draft-04 subset with no errors', async () => {
    const ctx = await setup();
    const doc = await fetchDocument(ctx);

    // Written with draft-04 constructs only (no const, if/then, $defs or
    // dependent keywords) so the document is checked against the subset the
    // OpenAPI 3.0 schema family uses.
    const operationSchema = {
      type: 'object',
      required: ['responses'],
      properties: {
        tags: { type: 'array', items: { type: 'string' } },
        summary: { type: 'string', minLength: 1 },
        description: { type: 'string' },
        operationId: { type: 'string', minLength: 1 },
        parameters: { type: 'array', items: { type: 'object' } },
        requestBody: {
          type: 'object',
          required: ['content'],
          properties: {
            required: { type: 'boolean' },
            content: { type: 'object', minProperties: 1 },
          },
        },
        responses: {
          type: 'object',
          minProperties: 1,
          additionalProperties: {
            type: 'object',
            required: ['description'],
            properties: {
              description: { type: 'string', minLength: 1 },
              content: { type: 'object' },
            },
          },
        },
      },
    };

    const documentSchema = {
      type: 'object',
      required: ['openapi', 'info', 'servers', 'paths', 'components'],
      properties: {
        openapi: { type: 'string', pattern: '^3\\.' },
        info: {
          type: 'object',
          required: ['title', 'version'],
          properties: {
            title: { type: 'string', minLength: 1 },
            version: { type: 'string', minLength: 1 },
            description: { type: 'string' },
          },
        },
        servers: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['url'],
            properties: { url: { type: 'string' }, description: { type: 'string' } },
          },
        },
        tags: {
          type: 'array',
          items: {
            type: 'object',
            required: ['name'],
            properties: { name: { type: 'string' }, description: { type: 'string' } },
          },
        },
        security: {
          type: 'array',
          items: { type: 'object', additionalProperties: { type: 'array' } },
        },
        paths: {
          type: 'object',
          minProperties: 1,
          additionalProperties: {
            type: 'object',
            properties: {
              get: operationSchema,
              post: operationSchema,
              put: operationSchema,
              patch: operationSchema,
              delete: operationSchema,
            },
          },
        },
        components: {
          type: 'object',
          required: ['schemas', 'parameters', 'securitySchemes'],
          properties: {
            schemas: { type: 'object', minProperties: 1 },
            parameters: { type: 'object', minProperties: 1 },
            securitySchemes: { type: 'object', minProperties: 1 },
          },
        },
      },
    };

    const ajv = new Ajv({ allErrors: true });
    const validate = ajv.compile(documentSchema);
    const valid = validate(doc);
    expect(validate.errors ?? []).toEqual([]);
    expect(valid).toBe(true);
  });

  it('serves the Scalar reference page and its bundled script', async () => {
    const ctx = await setup();

    const page = await ctx.app.inject({ method: 'GET', url: '/api/docs' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.body).toMatch(/scalar/i);
    expect(page.body).toContain('data-url="/api/openapi.json"');

    // The script comes from the Scalar package, so the reference works offline.
    const script = await ctx.app.inject({ method: 'GET', url: '/api/docs-assets/js/scalar.js' });
    expect(script.statusCode).toBe(200);
    expect(script.headers['content-type']).toContain('javascript');
  });
});
