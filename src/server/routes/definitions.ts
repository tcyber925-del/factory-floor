// src/server/routes/definitions.ts
import { desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../../db/client';
import { configChecks } from '../../db/schema';
import {
  applyDefinition, definitionDocuments, definitionLimitIssues, exportDefinition, parseDefinitionTree,
  schemaDocumentJson,
} from '../../core/definitions';
import { AppError } from '../../shared/errors';
import type { RuntimeConfig } from '../../shared/config';

const FileBody = z.object({
  files: z.array(z.object({ path: z.string().min(1), content: z.string() })).min(1).max(500),
});

/**
 * Enforce the transport limits here rather than in the Zod schema, so the
 * message and status match what `factory validate` reports locally.
 */
function assertLimits(files: Array<{ path: string; content: string }>): void {
  const [issue] = definitionLimitIssues(files);
  if (issue) throw new AppError('invalid_request', issue.message, issue.status);
}

export function createDefinitionRoutes(deps: {
  db: Db;
  config: RuntimeConfig;
  definitionsDir?: string;
}) {
  return async function definitionRoutes(app: FastifyInstance): Promise<void> {
    app.get('/api/v1/factory-files/schemas', { preHandler: app.authenticate }, async () => ({
      versions: [{ version: 'v1alpha1', documents: definitionDocuments }],
    }));

    app.get<{ Params: { version: string } }>(
      '/api/v1/factory-files/schemas/:version',
      { preHandler: app.authenticate },
      async (request) => {
        if (request.params.version !== 'v1alpha1') {
          throw new AppError('resource_not_found', 'Unknown schema version', 404);
        }
        return { version: 'v1alpha1', documents: definitionDocuments };
      },
    );

    app.get<{ Params: { version: string; document: string } }>(
      '/api/v1/factory-files/schemas/:version/:document',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { version, document } = request.params;
        if (version !== 'v1alpha1' || !definitionDocuments.includes(document as never)) {
          throw new AppError('resource_not_found', 'Unknown schema document', 404);
        }
        reply.header('content-type', 'application/json; charset=utf-8');
        return schemaDocumentJson(document as never);
      },
    );

    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/definition',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const files = exportDefinition(deps.db, factory.id);
        const check = deps.db
          .select()
          .from(configChecks)
          .where(eq(configChecks.factoryId, factory.id))
          .orderBy(desc(configChecks.createdAt))
          .get();
        return {
          files,
          check: check ? { ...check, errors: JSON.parse(check.errors) } : null,
        };
      },
    );

    app.post<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/definition/validate',
      { preHandler: app.authenticate },
      async (request) => {
        await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        const body = FileBody.parse(request.body);
        assertLimits(body.files);
        const result = parseDefinitionTree(body.files);
        return result.ok
          ? {
              valid: true,
              issues: [],
              resources: {
                agents: result.definition.agents.length,
                repositories: result.definition.repositories.length,
                routers: result.definition.routers.length,
                runners: result.definition.runners.length,
                skills: result.definition.skills.length,
                preserved: result.definition.preserved.length,
              },
            }
          : { valid: false, issues: result.issues, resources: null };
      },
    );

    app.put<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/definition',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { factory, role } = await app.authorizeFactory(
          request,
          request.params.uid,
          'EDITOR',
        );
        const body = FileBody.parse(request.body);
        assertLimits(body.files);
        const result = applyDefinition(deps.db, {
          factoryId: factory.id,
          files: body.files,
          actorUserId: request.auth?.id ?? null,
          actorRole: role,
          definitionsDir: deps.definitionsDir ?? `${deps.config.dataDir}/definitions`,
        });
        if (!result.applied) {
          reply.status(422);
          return {
            error: {
              code: 'invalid_request',
              message: 'The definition tree is invalid',
              details: { issues: result.issues, checkId: result.checkId },
            },
          };
        }
        const check = deps.db.select().from(configChecks).where(eq(configChecks.id, result.checkId)).get();
        return {
          applied: true,
          issues: [],
          mirror: result.mirror,
          check: check ? { ...check, errors: [] } : null,
          files: exportDefinition(deps.db, factory.id),
        };
      },
    );

    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid/definition/export',
      { preHandler: app.authenticate },
      async (request, reply) => {
        const { factory } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        reply.header('content-disposition', `attachment; filename="${factory.uid}-factory-files.json"`);
        return { files: exportDefinition(deps.db, factory.id) };
      },
    );
  };
}
