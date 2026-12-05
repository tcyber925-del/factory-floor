import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { createMessage, listMessages } from '../../core/conversations';
import { integrations } from '../../db/schema';
import { PROVIDERS, type Provider } from '../../shared/types';
import { auditMcpTool, authorizedFactories, runTool, uiLink, type ToolDeps } from './shared';
import { loadTask } from './tasks';

/** Providers that can receive an outbound notification in this build. */
const NOTIFICATION_PROVIDERS: Provider[] = [
  'SLACK',
  'TEAMS',
  'JIRA',
  'LINEAR',
  'GITHUB',
  'GITLAB',
  'AZURE_DEVOPS',
  'CUSTOM',
];

/** Demo destinations; a live build would resolve the real channel from the integration. */
const DEMO_TARGETS: Record<string, string> = {
  SLACK: '#factory-updates',
  TEAMS: 'Factory Floor / General',
  JIRA: 'ENG board',
  LINEAR: 'ENG team',
  GITHUB: 'Pull request comments',
  GITLAB: 'Merge request notes',
  AZURE_DEVOPS: 'Pull request threads',
  CUSTOM: 'Webhook endpoint',
};

export function registerForemanTools(server: McpServer, deps: ToolDeps): void {
  const { db, auth } = deps;

  server.registerTool(
    'message_foreman',
    {
      title: 'Message the foreman',
      description: 'Append a message to a task’s foreman conversation.',
      inputSchema: {
        task_uid: z.string().min(1),
        factory_uid: z.string().min(1).optional(),
        message: z.string().trim().min(1).max(20_000),
      },
    },
    ({ task_uid, factory_uid, message }) =>
      runTool(() => {
        const { workItem, factory } = loadTask(deps, task_uid, factory_uid, 'FACTORY_USER');
        // Not echoed to the external provider; see the note in `tasks.ts`.
        const created = db.transaction((tx) => {
          const createdMessage = createMessage(db, {
            workItemId: workItem.id,
            content: message,
            role: 'USER',
            agentId: null,
            actorUserId: auth.id,
          });
          auditMcpTool(tx, auth, {
            tool: 'message_foreman',
            subjectType: 'work_item',
            subjectId: workItem.id,
            detail: { action: 'message_created', messageId: createdMessage.id },
          });
          return createdMessage;
        });
        deps.workerDeps.events.publish({
          type: 'conversation.message',
          factoryId: factory.id,
          factoryUid: factory.uid,
          workItemUid: workItem.uid,
          data: { messageId: created.id, role: created.role },
        });
        return {
          message: created,
          links: { ui: uiLink(deps.baseUrl, `/work-items/${workItem.uid}`) },
        };
      }),
  );

  server.registerTool(
    'get_conversation',
    {
      title: 'Get conversation',
      description: 'Read the foreman conversation for a task, oldest message first.',
      inputSchema: {
        task_uid: z.string().min(1),
        factory_uid: z.string().min(1).optional(),
        after: z.string().min(1).optional(),
      },
    },
    ({ task_uid, factory_uid, after }) =>
      runTool(() => {
        const { workItem } = loadTask(deps, task_uid, factory_uid, 'VIEWER');
        return {
          messages: listMessages(db, workItem.id, after),
          links: { ui: uiLink(deps.baseUrl, `/work-items/${workItem.uid}`) },
        };
      }),
  );

  server.registerTool(
    'list_notification_routes',
    {
      title: 'List notification routes',
      description: 'Demo notification destinations for the connected providers.',
      inputSchema: {
        factory_uid: z.string().min(1).optional(),
        provider: z.enum(PROVIDERS).optional(),
      },
    },
    ({ factory_uid, provider }) =>
      runTool(() => {
        const access = authorizedFactories(deps, factory_uid, 'VIEWER');
        const routes = access.flatMap((entry) =>
          db
            .select()
            .from(integrations)
            .where(eq(integrations.factoryId, entry.factory.id))
            .all()
            .filter((row) => NOTIFICATION_PROVIDERS.includes(row.provider as Provider))
            .filter((row) => !provider || row.provider === provider)
            .filter((row) => row.status !== 'NOT_CONNECTED')
            .map((row) => ({
              id: row.id,
              provider: row.provider,
              label: `${entry.factory.name} · ${row.provider}`,
              target: DEMO_TARGETS[row.provider] ?? 'Demo destination',
              factory_uid: entry.factory.uid,
              factory_name: entry.factory.name,
              mode: 'demo',
              simulated: row.status === 'SIMULATED',
            })),
        );
        return {
          routes,
          count: routes.length,
          links: {
            ui: uiLink(
              deps.baseUrl,
              factory_uid ? `/factories/${factory_uid}/integrations` : '/settings',
            ),
          },
        };
      }),
  );
}
