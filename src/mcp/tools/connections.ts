import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { syncFactoryFiles } from '../../core/definitions';
import type { FactoryAccess } from '../../core/access';
import { newId } from '../../core/ids';
import { parseJson } from '../../core/json';
import { writeAudit } from '../../core/audit';
import type { Db } from '../../db/client';
import { integrations, repositories } from '../../db/schema';
import { PROVIDERS, type Provider } from '../../shared/types';
import { AppError } from '../../shared/errors';
import { toIntegrationDto, toRepositoryDto } from '../../server/projections';
import { authorizeFactory, authorizedFactories, runTool, uiLink, type ToolDeps } from './shared';

const TRACKER_PROVIDERS: Provider[] = ['LINEAR', 'JIRA'];

/** The same refusal `/api/app/factories/:uid/integrations` gives outside demo mode. */
const LIVE_OAUTH_UNAVAILABLE = 'Live OAuth is not available in this build';

function connectedProviders(db: Db, factoryId: string): Set<string> {
  return new Set(
    db
      .select()
      .from(integrations)
      .where(eq(integrations.factoryId, factoryId))
      .all()
      .filter((row) => row.status !== 'NOT_CONNECTED')
      .map((row) => row.provider),
  );
}

function demoScopes(factory: FactoryAccess['factory'], provider: Provider) {
  const key = factory.name.slice(0, 3).toUpperCase();
  return provider === 'LINEAR'
    ? { id: `${factory.uid}:linear`, kind: 'team', name: `${factory.name} Engineering`, key }
    : { id: `${factory.uid}:jira`, kind: 'project', name: `${factory.name} Delivery`, key };
}

export function registerConnectionTools(server: McpServer, deps: ToolDeps): void {
  const { db, auth } = deps;

  server.registerTool(
    'list_forge_repositories',
    {
      title: 'List forge repositories',
      description:
        'Repositories visible through a connected code forge, optionally for one factory or one forge.',
      inputSchema: {
        factory_uid: z.string().min(1).optional(),
        code_forge: z.enum(PROVIDERS).optional(),
      },
    },
    ({ factory_uid, code_forge }) =>
      runTool(() => {
        const access = authorizedFactories(deps, factory_uid, 'VIEWER');
        const rows = access.flatMap((entry) => {
          const connected = connectedProviders(db, entry.factory.id);
          return db
            .select()
            .from(repositories)
            .where(eq(repositories.factoryId, entry.factory.id))
            .all()
            // A repository is only reachable through a forge this factory has
            // actually connected; listing it otherwise would imply a link that
            // does not exist.
            .filter((row) => connected.has(row.codeForge))
            .filter((row) => !code_forge || row.codeForge === code_forge)
            .map((row) => ({
              ...toRepositoryDto(row),
              factory_uid: entry.factory.uid,
              factory_name: entry.factory.name,
            }));
        });
        return {
          repositories: rows,
          count: rows.length,
          links: {
            ui: uiLink(deps.baseUrl, factory_uid ? `/factories/${factory_uid}/integrations` : '/settings'),
          },
        };
      }),
  );

  server.registerTool(
    'list_tracker_scopes',
    {
      title: 'List tracker scopes',
      description: 'Linear teams and Jira projects reachable through connected tracker integrations.',
      inputSchema: {
        factory_uid: z.string().min(1).optional(),
        provider: z.enum(['LINEAR', 'JIRA']).optional(),
      },
    },
    ({ factory_uid, provider }) =>
      runTool(() => {
        const access = authorizedFactories(deps, factory_uid, 'VIEWER');
        const scopes = access.flatMap((entry) =>
          db
            .select()
            .from(integrations)
            .where(eq(integrations.factoryId, entry.factory.id))
            .all()
            .filter((row) => TRACKER_PROVIDERS.includes(row.provider as Provider))
            .filter((row) => !provider || row.provider === provider)
            .filter((row) => row.status !== 'NOT_CONNECTED')
            // Demo connections carry no scope payload, so a stable demo scope is
            // reported instead of inventing an empty list.
            .map((row) => {
              const configured = parseJson<Record<string, unknown>>(row.config, {});
              const fromConfig = Array.isArray(configured.scopes) ? configured.scopes : [];
              const demo = demoScopes(entry.factory, row.provider as Provider);
              return {
                provider: row.provider,
                factory_uid: entry.factory.uid,
                factory_name: entry.factory.name,
                simulated: row.status === 'SIMULATED',
                scopes: fromConfig.length ? fromConfig : [demo],
              };
            }),
        );
        return {
          scopes: scopes.flatMap((entry) =>
            entry.scopes.map((scope) => ({
              ...(typeof scope === 'object' && scope !== null ? scope : { name: scope }),
              provider: entry.provider,
              factory_uid: entry.factory_uid,
              factory_name: entry.factory_name,
              simulated: entry.simulated,
            })),
          ),
          links: { ui: uiLink(deps.baseUrl, '/settings') },
        };
      }),
  );

  server.registerTool(
    'start_connection',
    {
      title: 'Start connection',
      description:
        'Begin an integration connection. Demo mode simulates it and returns no OAuth URL; live mode is not available in this build.',
      inputSchema: {
        factory_uid: z.string().min(1),
        provider: z.enum(PROVIDERS),
        account: z.string().min(1).max(120).optional(),
      },
    },
    ({ factory_uid, provider, account }) =>
      runTool(() => {
        // Authorization comes first, as it does in every route: a caller
        // without EDITOR access must see 403 in either mode, not the 501 that
        // describes a missing feature.
        const { factory } = authorizeFactory(deps, factory_uid, 'EDITOR');
        const mode = deps.demoMode ? 'demo' : 'live';
        // There is no live OAuth, so a live-mode call must fail exactly as the
        // HTTP route does instead of writing a simulated connection.
        if (mode === 'live') {
          throw new AppError('feature_not_available', LIVE_OAUTH_UNAVAILABLE, 501);
        }
        const now = new Date().toISOString();
        const row = db.transaction((tx) => {
          const existing = tx
            .select()
            .from(integrations)
            .where(and(eq(integrations.factoryId, factory.id), eq(integrations.provider, provider)))
            .get();
          const integrationId = existing?.id ?? newId.integration();
          if (existing) {
            tx.update(integrations)
              .set({ account: account ?? existing.account, status: 'SIMULATED', connectedAt: now })
              .where(eq(integrations.id, existing.id))
              .run();
          } else {
            tx.insert(integrations)
              .values({
                id: integrationId,
                factoryId: factory.id,
                provider,
                status: 'SIMULATED',
                account: account ?? null,
                config: JSON.stringify({ simulated: true }),
                permissions: JSON.stringify({ scopes: [] }),
                connectedAt: now,
              })
              .run();
          }
          syncFactoryFiles(tx, factory.id);
          writeAudit(tx, {
            actorUserId: auth.id,
            action: 'integration.connected',
            subjectType: 'integration',
            subjectId: integrationId,
            detail: { provider, source: 'mcp' },
          });
          return tx.select().from(integrations).where(eq(integrations.id, integrationId)).get()!;
        });
        return {
          integration: toIntegrationDto(row),
          connection: {
            mode,
            status: 'SIMULATED',
            authorization_url: null,
          },
          links: { ui: uiLink(deps.baseUrl, `/factories/${factory.uid}/integrations`) },
        };
      }),
  );

  server.registerTool(
    'get_connection_status',
    {
      title: 'Get connection status',
      description: 'Connection state for every provider on a factory, or for one provider.',
      inputSchema: {
        factory_uid: z.string().min(1),
        provider: z.enum(PROVIDERS).optional(),
      },
    },
    ({ factory_uid, provider }) =>
      runTool(() => {
        const { factory } = authorizeFactory(deps, factory_uid, 'VIEWER');
        const rows = db
          .select()
          .from(integrations)
          .where(eq(integrations.factoryId, factory.id))
          .all();
        const byProvider = new Map(rows.map((row) => [row.provider, row]));
        const providers = provider ? [provider] : [...PROVIDERS];
        const connections = providers.map((entry) => {
          const row = byProvider.get(entry);
          return {
            provider: entry,
            status: row?.status ?? 'NOT_CONNECTED',
            connected: Boolean(row && row.status !== 'NOT_CONNECTED'),
            account: row?.account ?? null,
            connectedAt: row?.connectedAt ?? null,
            demo: row?.status === 'SIMULATED',
          };
        });
        return {
          factory: { uid: factory.uid, name: factory.name },
          connections,
          links: { ui: uiLink(deps.baseUrl, `/factories/${factory.uid}/integrations`) },
        };
      }),
  );
}
