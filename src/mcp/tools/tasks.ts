import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { listArtifactsForWorkItem } from '../../core/artifacts';
import { createMessage } from '../../core/conversations';
import { parseJson } from '../../core/json';
import { dispatchNextRun } from '../../core/orchestrator/worker';
import { allowsSyntheticActors, assertHumanActor } from '../../core/rbac';
import { listPrsForWorkItem } from '../../core/pull-requests';
import { hasActiveStageAdvancingRun, listRunsForWorkItem } from '../../core/runs';
import { searchFactoryData } from '../../core/search';
import {
  createWorkItem,
  getWorkItem,
  isTerminalStage,
  listWorkItems,
  transitionWorkItem,
  type WorkItemSummary,
} from '../../core/work-items';
import {
  branchNameFor,
  primaryRepository,
  repoPathFor,
  workspacePathFor,
} from '../../core/workspaces';
import type { Db } from '../../db/client';
import { environments, factories, repositories } from '../../db/schema';
import { AppError } from '../../shared/errors';
import { PRIORITIES, WORK_ITEM_STAGES, WORK_ITEM_STATUSES } from '../../shared/types';
import { toFactorySummary } from '../../server/plugins/auth';
import {
  auditMcpTool,
  authorizeFactory,
  authorizedFactories,
  runTool,
  uiLink,
  type ToolDeps,
} from './shared';

type FactoryRow = typeof factories.$inferSelect;

/**
 * Resolves a task the caller may see.
 *
 * `factoryUid` scopes the lookup to that factory, mirroring the v1 route. Without
 * it the task's own factory is matched against the caller's authorized factories,
 * so a task in another tenant reports the same 404 as a missing one.
 */
export function loadTask(
  deps: ToolDeps,
  taskUid: string,
  factoryUid: string | undefined,
  minimum: 'VIEWER' | 'FACTORY_USER' | 'EDITOR',
): { workItem: WorkItemSummary; factory: FactoryRow; role: string } {
  const authorized = authorizedFactories(deps, factoryUid, minimum);
  if (!authorized.length) throw notFound();

  const found = getWorkItem(deps.db, taskUid);
  if (!found) throw notFound();
  const match = authorized.find((entry) => entry.factory.id === found.workItem.factoryId);
  if (!match) throw notFound();
  return { workItem: found.workItem, factory: match.factory, role: match.role };
}

function notFound(): AppError {
  return new AppError('resource_not_found', 'Task not found', 404);
}

function setupCommandsFor(db: Db, factoryId: string): string[] {
  const rows = db.select().from(environments).where(eq(environments.factoryId, factoryId)).all();
  const environment = rows.find((row) => row.name === 'default') ?? rows[0];
  return environment ? parseJson<string[]>(environment.setupCommands, []) : [];
}

/** Local setup instructions that are returned, never executed. */
function workspacePlan(deps: ToolDeps, factory: FactoryRow, workItem: WorkItemSummary) {
  const repos = deps.db.select().from(repositories).where(eq(repositories.factoryId, factory.id)).all();
  const primary = primaryRepository(repos);
  if (!primary) {
    throw new AppError('conflict', 'This factory has no repository to check out', 409);
  }
  const repoDir = repoPathFor(primary, deps.workerDeps.dataDir);
  const path = workspacePathFor(deps.workerDeps.dataDir, workItem.id);
  const branch = branchNameFor(workItem.uid, workItem.title);
  return {
    repository: {
      owner: primary.owner,
      name: primary.name,
      code_forge: primary.codeForge,
      default_branch: primary.defaultBranch,
      path: repoDir,
    },
    worktree_path: path,
    branch,
    base_branch: primary.defaultBranch,
    setupCommands: setupCommandsFor(deps.db, factory.id),
    suggestedCommands: [
      `git -C ${repoDir} worktree add ${path} ${primary.defaultBranch}`,
      `git -C ${path} checkout -b ${branch}`,
    ],
    runs_nothing: true,
  };
}

export function registerTaskTools(server: McpServer, deps: ToolDeps): void {
  const { db, auth } = deps;

  server.registerTool(
    'list_tasks',
    {
      title: 'List tasks',
      description: 'Tasks the caller can see, optionally narrowed to one factory, stage, status, or title text.',
      inputSchema: {
        factory_uid: z.string().min(1).optional(),
        stage: z.enum(WORK_ITEM_STAGES).optional(),
        status: z.enum(WORK_ITEM_STATUSES).optional(),
        search: z.string().trim().min(1).max(200).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
    ({ factory_uid, stage, status, search, limit }) =>
      runTool(() => {
        const access = authorizedFactories(deps, factory_uid, 'VIEWER');
        const factoryIds = access.map((entry) => entry.factory.id);
        const tasks = listWorkItems(db, {
          factoryIds,
          factoryId: factory_uid ? access[0]?.factory.id : undefined,
          stage,
          status,
          search,
          limit: limit ?? 50,
        });
        return {
          tasks,
          count: tasks.length,
          links: {
            ui: uiLink(deps.baseUrl, factory_uid ? `/factories/${factory_uid}` : '/work-items'),
          },
        };
      }),
  );

  server.registerTool(
    'search_task',
    {
      title: 'Search tasks',
      description: 'Search task titles and prompts across every factory the caller can see.',
      inputSchema: {
        query: z.string().trim().min(1).max(200),
        limit: z.number().int().min(1).max(50).optional(),
      },
    },
    ({ query, limit }) =>
      runTool(() => {
        const results = searchFactoryData(db, auth.id, query, limit ?? 10).filter(
          (result) => result.type === 'work_item',
        );
        return {
          results,
          count: results.length,
          links: { ui: uiLink(deps.baseUrl, `/search?q=${encodeURIComponent(query)}`) },
        };
      }),
  );

  server.registerTool(
    'get_task',
    {
      title: 'Get task',
      description:
        'Details, runs, artifacts, and pull requests for a task. Set start_working for local worktree commands; nothing is executed.',
      inputSchema: {
        task_uid: z.string().min(1),
        factory_uid: z.string().min(1).optional(),
        start_working: z.boolean().optional(),
      },
    },
    ({ task_uid, factory_uid, start_working }) =>
      runTool(() => {
        const { workItem, factory, role } = loadTask(deps, task_uid, factory_uid, 'VIEWER');
        return {
          task: workItem,
          factory: toFactorySummary(factory),
          role,
          runs: listRunsForWorkItem(db, workItem.id),
          artifacts: listArtifactsForWorkItem(db, workItem.id),
          pull_requests: listPrsForWorkItem(db, workItem.id),
          ...(start_working ? { start_working: workspacePlan(deps, factory, workItem) } : {}),
          links: { ui: uiLink(deps.baseUrl, `/work-items/${workItem.uid}`) },
        };
      }),
  );

  server.registerTool(
    'send_task',
    {
      title: 'Send task',
      description:
        'Create a task in a factory, or hand new work back to an existing task. Starts the next run through the dispatcher.',
      inputSchema: {
        factory_uid: z.string().min(1).optional(),
        task_uid: z.string().min(1).optional(),
        title: z.string().trim().min(1).max(200).optional(),
        prompt: z.string().trim().min(1).max(20_000).optional(),
        message: z.string().trim().min(1).max(20_000).optional(),
        priority: z.enum(PRIORITIES).optional(),
        labels: z.array(z.string().min(1).max(50)).max(20).optional(),
      },
    },
    (input) =>
      runTool(() => {
        if (input.task_uid) {
          if (input.title || input.prompt) {
            throw new AppError(
              'invalid_request',
              'task_uid cannot be combined with title or prompt',
              400,
            );
          }
          if (!input.message) {
            throw new AppError('invalid_request', 'message is required for an existing task', 400);
          }
          const { workItem, factory } = loadTask(
            deps,
            input.task_uid,
            input.factory_uid,
            'FACTORY_USER',
          );
          if (isTerminalStage(workItem.stage)) {
            throw new AppError('conflict', 'The task is already finished', 409);
          }
          // MCP replies stay inside the factory: they are not echoed to the
          // provider that opened the work item, unlike a UI reply. Wiring them
          // through `recordOutbound` needs the live-mode config in `ToolDeps`.
          const message = db.transaction((tx) => {
            const created = createMessage(db, {
              workItemId: workItem.id,
              content: input.message!,
              role: 'USER',
              agentId: null,
              actorUserId: auth.id,
            });
            auditMcpTool(tx, auth, {
              tool: 'send_task',
              subjectType: 'work_item',
              subjectId: workItem.id,
              detail: { action: 'message_created' },
            });
            return created;
          });
          deps.workerDeps.events.publish({
            type: 'conversation.message',
            factoryId: factory.id,
            factoryUid: factory.uid,
            workItemUid: workItem.uid,
            data: { messageId: message.id, role: message.role },
          });
          const run = dispatchNextRun(deps.workerDeps, {
            factoryId: factory.id,
            workItemId: workItem.id,
            title: workItem.title,
            prompt: workItem.prompt,
            requesterUserId: auth.id,
          });
          return {
            task: getWorkItem(db, workItem.uid)?.workItem ?? workItem,
            run,
            message,
            links: { ui: uiLink(deps.baseUrl, `/work-items/${workItem.uid}`) },
          };
        }

        if (!input.factory_uid || !input.title || !input.prompt) {
          throw new AppError(
            'invalid_request',
            'Provide task_uid, or factory_uid with title and prompt',
            400,
          );
        }
        const { factory } = authorizeFactory(deps, input.factory_uid, 'FACTORY_USER');
        const task = db.transaction((tx) => {
          const created = createWorkItem(db, {
            factoryId: factory.id,
            requesterUserId: auth.id,
            title: input.title!,
            prompt: input.prompt!,
            priority: input.priority,
            labels: input.labels,
            sourceType: 'API',
          });
          auditMcpTool(tx, auth, {
            tool: 'send_task',
            subjectType: 'work_item',
            subjectId: created.id,
            detail: { action: 'created', factoryId: factory.id },
          });
          return created;
        });
        deps.workerDeps.events.publish({
          type: 'work_item.created',
          factoryId: factory.id,
          factoryUid: factory.uid,
          workItemUid: task.uid,
          data: { title: task.title, stage: task.stage, status: task.status },
        });
        // The same dispatcher the worker and the HTTP routes use: `enqueueRun`
        // directly would hand an MCP client the spec-approval bypass.
        const run = dispatchNextRun(deps.workerDeps, {
          factoryId: factory.id,
          workItemId: task.id,
          title: task.title,
          prompt: task.prompt,
          requesterUserId: auth.id,
        });
        return {
          task,
          run,
          links: { ui: uiLink(deps.baseUrl, `/work-items/${task.uid}`) },
        };
      }),
  );

  server.registerTool(
    'complete_task',
    {
      title: 'Complete task',
      description: 'Mark a task complete once its pull request has been merged.',
      inputSchema: {
        task_uid: z.string().min(1),
        factory_uid: z.string().min(1).optional(),
      },
    },
    ({ task_uid, factory_uid }) =>
      runTool(() => {
        const { workItem } = loadTask(deps, task_uid, factory_uid, 'FACTORY_USER');
        assertHumanActor(
          {
            isAgent: auth.isAgent,
            actorType: auth.actorType,
            isSynthetic: auth.isSynthetic,
            allowSynthetic: allowsSyntheticActors(deps),
            roles: auth.roles,
          },
          'complete a task',
        );
        if (isTerminalStage(workItem.stage)) {
          throw new AppError('conflict', 'The task is already finished', 409);
        }
        const pullRequests = listPrsForWorkItem(db, workItem.id);
        if (!pullRequests.some((pr) => pr.status === 'MERGED')) {
          throw new AppError(
            'conflict',
            'This work item has no merged pull request',
            409,
          );
        }
        const unmerged = pullRequests.filter(
          (pr) => pr.status !== 'MERGED' && pr.status !== 'CLOSED',
        );
        if (unmerged.length) {
          throw new AppError('conflict', 'The pull request is not merged', 409, {
            pull_request: unmerged[0]?.uid,
            status: unmerged[0]?.status,
          });
        }
        if (hasActiveStageAdvancingRun(db, workItem.id)) {
          throw new AppError('conflict', 'A run is still active for this task', 409);
        }
        const task = db.transaction((tx) => {
          const updated = transitionWorkItem(db, deps.workerDeps.events, {
            workItemId: workItem.id,
            actorUserId: auth.id,
            toStage: 'COMPLETE',
            toStatus: 'COMPLETE',
            toCheckpoint: 'NONE',
            reason: 'completed through MCP',
          });
          auditMcpTool(tx, auth, {
            tool: 'complete_task',
            subjectType: 'work_item',
            subjectId: workItem.id,
            detail: { action: 'completed' },
          });
          return updated;
        });
        return {
          task,
          links: { ui: uiLink(deps.baseUrl, `/work-items/${task.uid}`) },
        };
      }),
  );
}
