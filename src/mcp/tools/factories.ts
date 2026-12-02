import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { listFactoryAccess } from '../../core/access';
import { writeAudit } from '../../core/audit';
import { createDefaultAgents, DEFAULT_AGENT_TYPES } from '../../core/defaults';
import {
  definitionDocuments,
  definitionLimitIssues,
  MAX_DEFINITION_CONTENT_LENGTH,
  MAX_DEFINITION_PATH_LENGTH,
  parseDefinitionTree,
  schemaDocumentJson,
  syncFactoryFiles,
} from '../../core/definitions';
import type { SchemaDocument } from '../../core/definitions/schema';
import { newId, uuid } from '../../core/ids';
import { atLeast, parseRole } from '../../core/rbac';
import {
  factories,
  factoryMembers,
  integrations,
  repositories,
  teamMemberships,
} from '../../db/schema';
import { AppError } from '../../shared/errors';
import { AGENT_TYPES, PROVIDERS } from '../../shared/types';
import { toFactoryDetail, toFactorySummary } from '../../server/plugins/auth';
import { runTool, uiLink, type ToolDeps } from './shared';

const FileSchema = z.object({
  path: z.string().min(1).max(MAX_DEFINITION_PATH_LENGTH),
  content: z.string().max(MAX_DEFINITION_CONTENT_LENGTH),
});

const RepositorySchema = z.object({
  owner: z.string().min(1).max(100),
  name: z.string().min(1).max(100),
  code_forge: z.enum(PROVIDERS).default('GITHUB'),
  default_branch: z.string().min(1).max(100).default('main'),
  local_path: z.string().max(1024).optional(),
  clone_url: z.string().url().optional(),
  is_primary: z.boolean().optional(),
});

const CreateFactorySchema = {
  name: z.string().min(1).max(80),
  alias: z.string().min(1).max(60).optional(),
  description: z.string().max(500).optional(),
  team_id: z.string().min(1).optional(),
  repositories: z.array(RepositorySchema).max(20).default([]),
  agents: z.array(z.enum(AGENT_TYPES)).default([...DEFAULT_AGENT_TYPES]),
  integrations: z.array(z.enum(PROVIDERS)).default([]),
};

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

export function registerFactoryTools(server: McpServer, deps: ToolDeps): void {
  const { db, auth } = deps;

  server.registerTool(
    'list_factories',
    {
      title: 'List factories',
      description: 'Factories visible to the caller, with the caller’s role on each.',
    },
    () =>
      runTool(() => {
        const visible = listFactoryAccess(db, auth.id).map((access) => ({
          ...toFactorySummary(access.factory),
          role: access.role,
        }));
        return {
          factories: visible,
          links: { ui: uiLink(deps.baseUrl, '/factories') },
        };
      }),
  );

  server.registerTool(
    'get_factory_file_schema',
    {
      title: 'Get factory file schema',
      description:
        'Return the v1alpha1 schema catalog, or one schema document when `document` is given.',
      inputSchema: {
        document: z.string().min(1).optional(),
      },
    },
    ({ document }) =>
      runTool(() => {
        if (!document) {
          return {
            version: 'v1alpha1',
            documents: [...definitionDocuments],
            links: { ui: uiLink(deps.baseUrl, '/settings/factory-files') },
          };
        }
        if (!definitionDocuments.includes(document as SchemaDocument)) {
          throw new AppError('resource_not_found', `Unknown schema document: ${document}`, 404);
        }
        return {
          version: 'v1alpha1',
          document,
          schema: schemaDocumentJson(document as SchemaDocument),
          links: { ui: uiLink(deps.baseUrl, '/settings/factory-files') },
        };
      }),
  );

  server.registerTool(
    'validate_factory_files',
    {
      title: 'Validate factory files',
      description: 'Validate a definition tree without applying it.',
      inputSchema: {
        files: z.array(FileSchema).min(1).max(500),
      },
    },
    ({ files }) =>
      runTool(() => {
        const [issue] = definitionLimitIssues(files);
        if (issue) throw new AppError('invalid_request', issue.message, issue.status);
        const result = parseDefinitionTree(files);
        if (!result.ok) {
          return {
            valid: false,
            issues: result.issues,
            resources: null,
            links: { ui: uiLink(deps.baseUrl, '/settings/factory-files') },
          };
        }
        return {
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
          links: { ui: uiLink(deps.baseUrl, '/settings/factory-files') },
        };
      }),
  );

  server.registerTool(
    'create_factory',
    {
      title: 'Create factory',
      description: 'Create a factory from the caller’s selections in a team they can edit.',
      inputSchema: CreateFactorySchema,
    },
    (input) =>
      runTool(() => {
        const memberships = db
          .select()
          .from(teamMemberships)
          .where(eq(teamMemberships.userId, auth.id))
          .all();

        let teamId = input.team_id;
        if (teamId) {
          const membership = memberships.find((row) => row.teamId === teamId);
          if (!membership || !atLeast(parseRole(membership.role), 'EDITOR')) {
            throw new AppError(
              'not_authorized',
              'You cannot create a factory in that team',
              403,
            );
          }
        } else {
          const candidate = memberships.find((row) => atLeast(parseRole(row.role), 'EDITOR'));
          if (!candidate) {
            throw new AppError(
              'not_authorized',
              'You need editor access to create a factory',
              403,
            );
          }
          teamId = candidate.teamId;
        }

        const alias = (input.alias ?? slugify(input.name)) || slugify(input.name);
        const siblings = db.select().from(factories).where(eq(factories.teamId, teamId)).all();
        if (siblings.some((row) => row.alias.toLowerCase() === alias.toLowerCase())) {
          throw new AppError('conflict', 'A factory with this alias already exists', 409);
        }

        const repoKeys = input.repositories.map(
          (repo) => `${repo.owner}/${repo.name}/${repo.code_forge}`,
        );
        if (new Set(repoKeys).size !== repoKeys.length) {
          throw new AppError('invalid_request', 'The payload has duplicate repositories', 400);
        }

        const id = newId.factory();
        const uid = uuid();
        const now = new Date().toISOString();
        const row = db.transaction((tx) => {
          tx.insert(factories)
            .values({
              id,
              uid,
              teamId,
              name: input.name,
              alias,
              description: input.description ?? '',
              avatar: alias,
              definitionMode: 'WARP',
              credentialStrategy: 'EXECUTOR',
              settings: JSON.stringify({ agentDefaults: { model: 'auto' } }),
              createdAt: now,
              updatedAt: now,
            })
            .run();
          tx.insert(factoryMembers)
            .values({ factoryId: id, userId: auth.id, role: 'ADMIN' })
            .run();

          const primaryIndex = input.repositories.findIndex((repo) => repo.is_primary === true);
          input.repositories.forEach((repo, index) => {
            tx.insert(repositories)
              .values({
                id: newId.repository(),
                factoryId: id,
                owner: repo.owner,
                name: repo.name,
                codeForge: repo.code_forge,
                defaultBranch: repo.default_branch,
                localPath: repo.local_path ?? null,
                cloneUrl: repo.clone_url ?? null,
                isPrimary: index === (primaryIndex === -1 ? 0 : primaryIndex),
                createdAt: now,
              })
              .run();
          });

          createDefaultAgents(tx, id, input.agents, now);

          for (const provider of input.integrations) {
            tx.insert(integrations)
              .values({
                id: newId.integration(),
                factoryId: id,
                provider,
                status: 'SIMULATED',
                account: null,
                config: JSON.stringify({ simulated: true }),
                permissions: JSON.stringify({ scopes: [] }),
                connectedAt: now,
              })
              .run();
          }

          syncFactoryFiles(tx, id);
          writeAudit(tx, {
            actorUserId: auth.id,
            action: 'factory.created',
            subjectType: 'factory',
            subjectId: id,
            detail: { name: input.name, uid, source: 'mcp' },
          });
          return tx.select().from(factories).where(eq(factories.id, id)).get()!;
        });

        return {
          factory: toFactoryDetail(row),
          role: 'ADMIN',
          links: { ui: uiLink(deps.baseUrl, `/factories/${uid}`) },
        };
      }),
  );
}
