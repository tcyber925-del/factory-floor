import fastifyApiReference from '@scalar/fastify-api-reference';
import type { FastifyInstance } from 'fastify';
import { definitionDocuments } from '../core/definitions/schema';
import { ERROR_CODES } from '../shared/errors';
import {
  ATTENTION_KINDS,
  ATTENTION_STATUSES,
  CHECKPOINTS,
  PRIORITIES,
  PULL_REQUEST_STATUSES,
  RUN_SOURCES,
  RUN_STAGES,
  RUN_STATUSES,
  WORK_ITEM_STAGES,
  WORK_ITEM_STATUSES,
} from '../shared/types';

type JsonSchema = Record<string, unknown>;

const schemaRef = (name: string): JsonSchema => ({ $ref: `#/components/schemas/${name}` });
const parameterRef = (name: string): JsonSchema => ({ $ref: `#/components/parameters/${name}` });

function jsonResponse(schema: JsonSchema, description: string) {
  return { description, content: { 'application/json': { schema } } };
}

const errorResponse = (description: string) => jsonResponse(schemaRef('Error'), description);

/** The envelope every v1 collection uses: `{ data, next_cursor }`. */
const listResponse = (item: JsonSchema, description: string) =>
  jsonResponse(
    {
      type: 'object',
      required: ['data', 'next_cursor'],
      properties: {
        data: { type: 'array', items: item },
        next_cursor: {
          type: ['string', 'null'],
          description:
            'Opaque cursor for the next page; pass it back as `?cursor=`. `null` on the last page.',
        },
      },
    },
    description,
  );

const UNAUTHORIZED = errorResponse(
  'No credential, or an invalid one. Send `Authorization: Bearer wf_...` or a valid `wf_session` cookie. Code `authentication_required`.',
);
const INVALID_INPUT = errorResponse(
  'A body, query or path value failed validation. Code `invalid_request`.',
);
const INVALID_CURSOR = errorResponse(
  '`cursor` was malformed, empty, or repeated (`?cursor=a&cursor=b`); a bad cursor is rejected rather than ignored. Code `invalid_request`.',
);
const FACTORY_NOT_VISIBLE = errorResponse(
  'The factory does not exist, or the caller cannot see it. An invisible factory is reported as missing, never as forbidden. Code `resource_not_found`.',
);
const ROLE_TOO_LOW = errorResponse(
  'The caller can see the factory but its role is below the minimum this route needs. Code `not_authorized`.',
);

/**
 * The v1 developer surface as the routes actually behave. It is written by hand
 * rather than generated from Fastify route schemas: the routes validate with
 * zod, and declaring JSON-schema responses would also change how Fastify
 * serializes every response. `tests/api/openapi.test.ts` fails when a registered
 * `/api/v1/*` route is missing here, so the document cannot silently drift.
 */
const paths = {
  '/api/v1/factory': {
    get: {
      tags: ['Factories'],
      summary: 'List the factories the caller can see',
      operationId: 'listFactories',
      parameters: [parameterRef('Limit'), parameterRef('Cursor')],
      responses: {
        200: listResponse(
          schemaRef('Factory'),
          'One page of factories, each carrying the role of the caller.',
        ),
        400: INVALID_CURSOR,
        401: UNAUTHORIZED,
      },
    },
  },
  '/api/v1/factory/{uid}': {
    get: {
      tags: ['Factories'],
      summary: 'Read one factory',
      operationId: 'getFactory',
      parameters: [parameterRef('FactoryUid')],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['factory'],
            properties: { factory: schemaRef('Factory') },
          },
          'The factory summary plus the role of the caller.',
        ),
        401: UNAUTHORIZED,
        404: FACTORY_NOT_VISIBLE,
      },
    },
  },
  '/api/v1/factory/{uid}/pull-requests': {
    get: {
      tags: ['Factories'],
      summary: 'List the pull requests of a factory',
      operationId: 'listFactoryPullRequests',
      parameters: [parameterRef('FactoryUid'), parameterRef('Limit'), parameterRef('Cursor')],
      responses: {
        200: listResponse(
          schemaRef('PullRequest'),
          'Pull request summaries, newest first. The list omits `diff`, `body` and `checks`.',
        ),
        400: INVALID_CURSOR,
        401: UNAUTHORIZED,
        404: FACTORY_NOT_VISIBLE,
      },
    },
  },
  '/api/v1/factory/{uid}/runs': {
    post: {
      tags: ['Factories', 'Runs'],
      summary: 'Create a work item and start its triage run',
      operationId: 'createFactoryRun',
      description:
        'Creates a work item from `prompt` and immediately dispatches its TRIAGE run through the same dispatcher the worker uses, so the spec-approval gate and the one-active-run rule apply. The work item is committed before the dispatch is attempted. When the dispatcher refuses (no eligible agent, or the spec-approval gate), the route answers 409 `feature_not_available` with `details.work_item_uid` instead of a run.',
      parameters: [parameterRef('FactoryUid')],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: schemaRef('CreateRunBody') } },
      },
      responses: {
        201: jsonResponse(
          {
            type: 'object',
            required: ['run', 'work_item_uid'],
            properties: { run: schemaRef('Run'), work_item_uid: { type: 'string' } },
          },
          'The TRIAGE run that was started, and the work item it belongs to.',
        ),
        400: INVALID_INPUT,
        401: UNAUTHORIZED,
        403: ROLE_TOO_LOW,
        404: FACTORY_NOT_VISIBLE,
        409: errorResponse(
          'No run could be started for the work item. Code `feature_not_available`; `details.work_item_uid` names the work item that was still created.',
        ),
      },
    },
  },
  '/api/v1/factory/{uid}/tasks': {
    get: {
      tags: ['Tasks'],
      summary: 'List the tasks of a factory',
      operationId: 'listTasks',
      description:
        'Work items ordered by `createdAt` descending, then `id` descending. The cursor names a position in that order, so a deep page costs the same as the first one.',
      parameters: [parameterRef('FactoryUid'), parameterRef('Limit'), parameterRef('Cursor')],
      responses: {
        200: listResponse(schemaRef('Task'), 'One page of tasks, each with its stage and status.'),
        400: INVALID_CURSOR,
        401: UNAUTHORIZED,
        404: FACTORY_NOT_VISIBLE,
      },
    },
    post: {
      tags: ['Tasks'],
      summary: 'Create a task',
      operationId: 'createTask',
      description:
        'Creates a TRIAGE work item and immediately dispatches its triage run. The task is committed before the dispatch is attempted, so a refused dispatch is still 201 with `run: null`; `POST /tasks/{taskUid}/dispatch` retries it later.',
      parameters: [parameterRef('FactoryUid')],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: schemaRef('CreateTaskBody') } },
      },
      responses: {
        201: jsonResponse(
          {
            type: 'object',
            required: ['task', 'run'],
            properties: {
              task: schemaRef('Task'),
              run: {
                oneOf: [schemaRef('Run'), { type: 'null' }],
                description: 'The triage run, or `null` when the dispatcher refused to start one.',
              },
            },
          },
          'The new task and the run that was started for it.',
        ),
        400: INVALID_INPUT,
        401: UNAUTHORIZED,
        403: ROLE_TOO_LOW,
        404: FACTORY_NOT_VISIBLE,
      },
    },
  },
  '/api/v1/factory/{uid}/tasks/{taskUid}': {
    get: {
      tags: ['Tasks'],
      summary: 'Read one task with its runs',
      operationId: 'getTask',
      parameters: [parameterRef('FactoryUid'), parameterRef('TaskUid')],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['task', 'runs'],
            properties: {
              task: schemaRef('Task'),
              runs: { type: 'array', items: schemaRef('Run') },
            },
          },
          'The task and every run recorded for it.',
        ),
        401: UNAUTHORIZED,
        404: errorResponse(
          'The task does not exist, lives in another factory, or the caller cannot see the factory. A task in another factory is reported as missing, never as forbidden. Code `resource_not_found`.',
        ),
      },
    },
    patch: {
      tags: ['Tasks'],
      summary: 'Update a task title, priority or labels',
      operationId: 'updateTask',
      description:
        'Only non-stage fields are writable: `title`, `priority` and `labels`. Stage and status changes go through the cancel route or the run lifecycle. At least one field is required.',
      parameters: [parameterRef('FactoryUid'), parameterRef('TaskUid')],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: schemaRef('PatchTaskBody') } },
      },
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['task'],
            properties: { task: schemaRef('Task') },
          },
          'The updated task.',
        ),
        400: INVALID_INPUT,
        401: UNAUTHORIZED,
        403: ROLE_TOO_LOW,
        404: errorResponse('The task does not exist or is not visible. Code `resource_not_found`.'),
      },
    },
    delete: {
      tags: ['Tasks'],
      summary: 'Delete a task (terminal tasks only; this does not cancel)',
      operationId: 'deleteTask',
      description:
        'There is no hard delete and this route does not cancel. A task in a terminal stage (COMPLETE or CANCELLED) is returned unchanged with 200: the call is an idempotent no-op. A task that is still active is refused with 409 `conflict`, because an unfinished task must be cancelled explicitly so its runs are flagged too. To cancel an active task, use `POST /api/v1/factory/{uid}/tasks/{taskUid}/cancel`.',
      parameters: [parameterRef('FactoryUid'), parameterRef('TaskUid')],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['task'],
            properties: { task: schemaRef('Task') },
          },
          'The task, unchanged. Only a terminal task reaches this response.',
        ),
        401: UNAUTHORIZED,
        403: ROLE_TOO_LOW,
        404: errorResponse('The task does not exist or is not visible. Code `resource_not_found`.'),
        409: errorResponse(
          'The task is not terminal, so it cannot be deleted. Code `conflict`. Cancel it with `POST /api/v1/factory/{uid}/tasks/{taskUid}/cancel`.',
        ),
      },
    },
  },
  '/api/v1/factory/{uid}/tasks/{taskUid}/cancel': {
    post: {
      tags: ['Tasks'],
      summary: 'Cancel a task and its active runs',
      operationId: 'cancelTask',
      description:
        'Moves the work item to CANCELLED through the same transition the app uses, then cancels every active run: a queued run is finished CANCELLED, a running one is aborted now rather than at its next poll. Cancelling is a human decision, so an agent API key is refused with 403 `not_authorized` even when the role would allow it.',
      parameters: [parameterRef('FactoryUid'), parameterRef('TaskUid')],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['task'],
            properties: { task: schemaRef('Task') },
          },
          'The cancelled task.',
        ),
        401: UNAUTHORIZED,
        403: errorResponse(
          'The caller is an agent actor, or its role is below FACTORY_USER. Code `not_authorized`.',
        ),
        404: errorResponse('The task does not exist or is not visible. Code `resource_not_found`.'),
        409: errorResponse('The task is already finished. Code `conflict`.'),
      },
    },
  },
  '/api/v1/factory/{uid}/tasks/{taskUid}/dispatch': {
    post: {
      tags: ['Tasks'],
      summary: 'Start the next run for an existing task',
      operationId: 'dispatchTask',
      description:
        'The retry path for a task whose create returned `run: null`. It uses the same dispatcher as create, so the one-active-run rule and the spec-approval gate still apply.',
      parameters: [parameterRef('FactoryUid'), parameterRef('TaskUid')],
      responses: {
        201: jsonResponse(
          {
            type: 'object',
            required: ['task', 'run'],
            properties: { task: schemaRef('Task'), run: schemaRef('Run') },
          },
          'The run that was started.',
        ),
        401: UNAUTHORIZED,
        403: ROLE_TOO_LOW,
        404: errorResponse('The task does not exist or is not visible. Code `resource_not_found`.'),
        409: errorResponse(
          'The task is already finished, or no run could be started. Codes `conflict` and `feature_not_available`; the latter carries `details.task_uid`.',
        ),
      },
    },
  },
  '/api/v1/factory/{uid}/task-by-run': {
    get: {
      tags: ['Tasks'],
      summary: 'Find the task a run belongs to',
      operationId: 'getTaskByRun',
      parameters: [
        parameterRef('FactoryUid'),
        {
          name: 'runId',
          in: 'query',
          required: true,
          description: 'A run uid (UUID v4) or the internal run id; both resolve.',
          schema: { type: 'string', minLength: 1 },
        },
      ],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['task'],
            properties: { task: schemaRef('Task') },
          },
          'The task the run belongs to.',
        ),
        400: INVALID_INPUT,
        401: UNAUTHORIZED,
        404: errorResponse(
          'The run does not exist, or its task is in another factory. Code `resource_not_found`.',
        ),
      },
    },
  },
  '/api/v1/factory/{uid}/task-by-conversation': {
    get: {
      tags: ['Tasks'],
      summary: 'Find the task a conversation belongs to',
      operationId: 'getTaskByConversation',
      parameters: [
        parameterRef('FactoryUid'),
        {
          name: 'conversationId',
          in: 'query',
          required: true,
          description: 'The internal conversation id.',
          schema: { type: 'string', minLength: 1 },
        },
      ],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['task'],
            properties: { task: schemaRef('Task') },
          },
          'The task the conversation belongs to.',
        ),
        400: INVALID_INPUT,
        401: UNAUTHORIZED,
        404: errorResponse(
          'The conversation does not exist, or its task is in another factory. Code `resource_not_found`.',
        ),
      },
    },
  },
  '/api/v1/agent/runs': {
    get: {
      tags: ['Runs'],
      summary: 'List runs across the factories the caller can see',
      operationId: 'listRuns',
      description:
        'Each item is a run summary, not a full run: it carries the ids, title, stage, status, source, harness, token counts, cost and timestamps of the run plus `workItemUid` and `workItemTitle`, and it omits `prompt`. Fetch `GET /api/v1/agent/runs/{runId}` for the run detail, which includes `prompt`. Ordered by `createdAt` descending, then `id` descending.',
      parameters: [
        {
          name: 'state',
          in: 'query',
          description: 'Only runs in this status. An unknown value is a 400, not an empty list.',
          schema: { type: 'string', enum: [...RUN_STATUSES] },
        },
        {
          name: 'source',
          in: 'query',
          description: 'Only runs with this source. An unknown value is a 400.',
          schema: { type: 'string', enum: [...RUN_SOURCES] },
        },
        {
          name: 'harness',
          in: 'query',
          description:
            'Only runs recorded with this harness. Internal harnesses are `demo`, `openai`, `anthropic`, `openhands`, `claude-code` and `codex`; official definition names (`claude`, `gemini`, `oz`, `pi`) are accepted and matched through their aliases. An unknown value is a 400.',
          schema: { type: 'string' },
        },
        {
          name: 'from',
          in: 'query',
          description: 'Lower bound on `createdAt`, as an ISO timestamp.',
          schema: { type: 'string' },
        },
        {
          name: 'to',
          in: 'query',
          description:
            'Upper bound on `createdAt`, inclusive. A bare `YYYY-MM-DD` covers that whole UTC day.',
          schema: { type: 'string' },
        },
        parameterRef('Limit'),
        parameterRef('Cursor'),
      ],
      responses: {
        200: listResponse(schemaRef('RunSummary'), 'One page of run summaries.'),
        400: errorResponse(
          'An unknown filter value, an unparsable `from`/`to`, `from` after `to`, or a bad cursor. Code `invalid_request`.',
        ),
        401: UNAUTHORIZED,
      },
    },
    post: {
      tags: ['Runs'],
      summary: 'Create a work item and start its triage run',
      operationId: 'createRun',
      description:
        'The same operation as `POST /api/v1/factory/{uid}/runs`, addressed by `factory_uid` in the body. `agent_uid` is accepted for compatibility but ignored: a brand-new work item has no approved spec, so the run must start at TRIAGE with the dispatcher choosing the agent.',
      requestBody: {
        required: true,
        content: { 'application/json': { schema: schemaRef('CreateAgentRunBody') } },
      },
      responses: {
        201: jsonResponse(
          {
            type: 'object',
            required: ['run', 'work_item_uid'],
            properties: { run: schemaRef('Run'), work_item_uid: { type: 'string' } },
          },
          'The TRIAGE run that was started, and the work item it belongs to.',
        ),
        400: INVALID_INPUT,
        401: UNAUTHORIZED,
        403: ROLE_TOO_LOW,
        404: FACTORY_NOT_VISIBLE,
        409: errorResponse(
          'No run could be started for the work item. Code `feature_not_available`; `details.work_item_uid` names the work item that was still created.',
        ),
      },
    },
  },
  '/api/v1/agent/runs/{runId}': {
    get: {
      tags: ['Runs'],
      summary: 'Read one run',
      operationId: 'getRun',
      description:
        'The full run, including `prompt`. A run in a factory the caller cannot see is reported as missing.',
      parameters: [parameterRef('RunId')],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['run', 'work_item_uid'],
            properties: {
              run: schemaRef('Run'),
              work_item_uid: {
                type: ['string', 'null'],
                description: 'The work item uid, or `null` when the row is gone.',
              },
            },
          },
          'The run detail.',
        ),
        401: UNAUTHORIZED,
        404: errorResponse('The run does not exist or is not visible. Code `resource_not_found`.'),
      },
    },
  },
  '/api/v1/agent/runs/{runId}/timeline': {
    get: {
      tags: ['Runs'],
      summary: 'Read the event timeline of a run',
      operationId: 'getRunTimeline',
      description:
        'Returns the `{ data, next_cursor }` envelope like every other v1 list, newest first, paged with the shared `(createdAt, id)` cursor. The events of one run are the only content: the run id is a path parameter, not a filter.',
      parameters: [parameterRef('RunId'), parameterRef('Limit'), parameterRef('Cursor')],
      responses: {
        200: listResponse(schemaRef('RunEvent'), 'One page of run events, newest first.'),
        400: INVALID_CURSOR,
        401: UNAUTHORIZED,
        404: errorResponse('The run does not exist or is not visible. Code `resource_not_found`.'),
      },
    },
  },
  '/api/v1/agent/runs/{runId}/followups': {
    post: {
      tags: ['Runs'],
      summary: 'Queue a follow-up run on a finished run',
      operationId: 'createRunFollowup',
      description:
        'A follow-up continues a finished run in the same stage. It is refused while the run is still live (the concurrency guard), when the work item has moved on, when the work item is COMPLETE or CANCELLED, and for benchmark trial runs.',
      parameters: [parameterRef('RunId')],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['prompt'],
              properties: { prompt: { type: 'string', minLength: 1, maxLength: 20000 } },
            },
          },
        },
      },
      responses: {
        201: jsonResponse(
          {
            type: 'object',
            required: ['run'],
            properties: { run: schemaRef('Run') },
          },
          'The queued follow-up run.',
        ),
        400: INVALID_INPUT,
        401: UNAUTHORIZED,
        403: ROLE_TOO_LOW,
        404: errorResponse(
          'The run or its work item does not exist or is not visible. Code `resource_not_found`.',
        ),
        409: errorResponse(
          'The run is still QUEUED or INPROGRESS, the work item is finished, the work item has moved to another stage, or the run is a benchmark trial. Code `conflict`.',
        ),
      },
    },
  },
  '/api/v1/agent/runs/{runId}/retry': {
    post: {
      tags: ['Runs'],
      summary: 'Retry a failed run',
      operationId: 'retryRun',
      description:
        'Re-dispatches a failed run as a `RETRY` child of that run, copying its title, prompt, agent, harness and branch unchanged. A retry never renames the work item and never adds a `Follow-up on …` title. Only a `FAILED` run whose work item is still in the same stage can be retried; a seeded demo run, a run in any other state, a VERIFY sub-run, a run whose agent is missing or disabled, a finished work item, a work item that has moved on, a work item waiting on a human checkpoint, an IMPLEMENT work item without an approved spec, and a benchmark trial run are refused. The retry relationship is recorded on the new run (`parent_run_id` and `metadata.retryOf`) and in the event log of both runs.',
      parameters: [parameterRef('RunId')],
      responses: {
        201: jsonResponse(
          {
            type: 'object',
            required: ['run'],
            properties: { run: schemaRef('Run') },
          },
          'The queued retry run.',
        ),
        401: UNAUTHORIZED,
        403: ROLE_TOO_LOW,
        404: errorResponse(
          'The run or its work item does not exist or is not visible. Code `resource_not_found`.',
        ),
        409: errorResponse(
          'The run is seeded, not FAILED, or is a VERIFY sub-run; its agent is missing or disabled; the work item is finished, has moved to another stage, is waiting on a human checkpoint, or has no approved spec for IMPLEMENT; or the run is a benchmark trial. Code `conflict`.',
        ),
      },
    },
  },
  '/api/v1/agent/runs/{runId}/cancel': {
    post: {
      tags: ['Runs'],
      summary: 'Cancel a run',
      operationId: 'cancelRun',
      description:
        'Flags the run for cancellation and stops it: a QUEUED run finishes CANCELLED immediately, an INPROGRESS run is aborted now so it cannot sit unfinished if the harness stops polling. This is an operational stop, so an agent key may use it; only cancelling a work item is a human-only decision.',
      parameters: [parameterRef('RunId')],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['run'],
            properties: { run: schemaRef('Run') },
          },
          'The run after the cancel.',
        ),
        401: UNAUTHORIZED,
        403: ROLE_TOO_LOW,
        404: errorResponse('The run does not exist or is not visible. Code `resource_not_found`.'),
        409: errorResponse('The run is already in a terminal status. Code `conflict`.'),
      },
    },
  },
  '/api/v1/agent/runs/{runId}/interrupt': {
    post: {
      tags: ['Runs'],
      summary: 'Interrupt a run',
      operationId: 'interruptRun',
      description:
        'Aborts the run and finishes it INTERRUPTED. The reason is load-bearing: any other reason would finish it CANCELLED and make an interrupt look like a cancel.',
      parameters: [parameterRef('RunId')],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['run'],
            properties: { run: schemaRef('Run') },
          },
          'The interrupted run.',
        ),
        401: UNAUTHORIZED,
        403: ROLE_TOO_LOW,
        404: errorResponse('The run does not exist or is not visible. Code `resource_not_found`.'),
        409: errorResponse('The run is already in a terminal status. Code `conflict`.'),
      },
    },
  },
  '/api/v1/agent/models': {
    get: {
      tags: ['Runs'],
      summary: 'List the model names the runtime accepts',
      operationId: 'listModels',
      parameters: [],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['data'],
            properties: {
              data: {
                type: 'array',
                items: { type: 'string' },
                description: 'Built-in model names, for example `auto`, `gpt-5` or `demo`.',
              },
            },
          },
          'The built-in model names.',
        ),
        401: UNAUTHORIZED,
      },
    },
  },
  '/api/v1/agent/environments': {
    get: {
      tags: ['Runs'],
      summary: 'List the environments of the visible factories',
      operationId: 'listEnvironments',
      description:
        'Returns the `{ data, next_cursor }` envelope. The environments table has no `created_at` column, so the cursor carries a fixed timestamp (`1970-01-01T00:00:00.000Z`) and the page is ordered by `id` only; do not read it as a creation-time order. The cross-factory list omits `envVars`, which can hold credentials; the single-factory config routes expose it.',
      parameters: [parameterRef('Limit'), parameterRef('Cursor')],
      responses: {
        200: listResponse(
          schemaRef('Environment'),
          'One page of environment summaries, ordered by id.',
        ),
        400: INVALID_CURSOR,
        401: UNAUTHORIZED,
      },
    },
  },
  '/api/v1/agent/schedules': {
    get: {
      tags: ['Schedules'],
      summary: 'List the schedules of the visible factories',
      operationId: 'listSchedules',
      parameters: [parameterRef('Limit'), parameterRef('Cursor')],
      responses: {
        200: listResponse(schemaRef('Schedule'), 'One page of schedules.'),
        400: INVALID_CURSOR,
        401: UNAUTHORIZED,
      },
    },
    post: {
      tags: ['Schedules'],
      summary: 'Create a schedule for an automation',
      operationId: 'createSchedule',
      description:
        'A create body must carry `automation_uid`; `cron` is a standard five-field expression. The schedule id is the `automation_schedules.id`, and an automation has at most one schedule. A job whose `source` is DEFINITION is read-only through the API.',
      requestBody: {
        required: true,
        content: { 'application/json': { schema: schemaRef('CreateScheduleBody') } },
      },
      responses: {
        201: jsonResponse(
          {
            type: 'object',
            required: ['schedule'],
            properties: { schedule: schemaRef('Schedule') },
          },
          'The new schedule.',
        ),
        400: errorResponse('The body is invalid, or `cron` is not a cron expression. Code `invalid_request`.'),
        401: UNAUTHORIZED,
        403: ROLE_TOO_LOW,
        404: errorResponse(
          'The automation does not exist or is not visible. Code `resource_not_found`.',
        ),
        409: errorResponse(
          'The automation already has a schedule, or it is declared in the definition tree and its schedule can only change there. Code `conflict`.',
        ),
      },
    },
  },
  '/api/v1/agent/schedules/{scheduleId}': {
    get: {
      tags: ['Schedules'],
      summary: 'Read one schedule',
      operationId: 'getSchedule',
      parameters: [parameterRef('ScheduleId')],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['schedule'],
            properties: { schedule: schemaRef('Schedule') },
          },
          'The schedule.',
        ),
        401: UNAUTHORIZED,
        404: errorResponse('The schedule does not exist or is not visible. Code `resource_not_found`.'),
      },
    },
    put: {
      tags: ['Schedules'],
      summary: 'Replace the cron expression of a schedule',
      operationId: 'updateSchedule',
      description:
        '`next_run_at` is recomputed from the new expression, so a paused schedule does not keep a stale due time and fire immediately on resume.',
      parameters: [parameterRef('ScheduleId')],
      requestBody: {
        required: true,
        content: { 'application/json': { schema: schemaRef('UpdateScheduleBody') } },
      },
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['schedule'],
            properties: { schedule: schemaRef('Schedule') },
          },
          'The updated schedule.',
        ),
        400: errorResponse('The body is invalid, or `cron` is not a cron expression. Code `invalid_request`.'),
        401: UNAUTHORIZED,
        403: ROLE_TOO_LOW,
        404: errorResponse('The schedule does not exist or is not visible. Code `resource_not_found`.'),
        409: errorResponse(
          'The automation is declared in the definition tree, so its schedule is read-only through the API. Code `conflict`.',
        ),
      },
    },
    delete: {
      tags: ['Schedules'],
      summary: 'Delete a schedule',
      operationId: 'deleteSchedule',
      parameters: [parameterRef('ScheduleId')],
      responses: {
        204: { description: 'The schedule was deleted. No body.' },
        401: UNAUTHORIZED,
        403: ROLE_TOO_LOW,
        404: errorResponse('The schedule does not exist or is not visible. Code `resource_not_found`.'),
        409: errorResponse(
          'The automation is declared in the definition tree, so its schedule is read-only through the API. Code `conflict`.',
        ),
      },
    },
  },
  '/api/v1/agent/schedules/{scheduleId}/pause': {
    post: {
      tags: ['Schedules'],
      summary: 'Pause a schedule',
      operationId: 'pauseSchedule',
      parameters: [parameterRef('ScheduleId')],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['schedule'],
            properties: { schedule: schemaRef('Schedule') },
          },
          'The paused schedule, with `enabled: false`.',
        ),
        401: UNAUTHORIZED,
        403: ROLE_TOO_LOW,
        404: errorResponse('The schedule does not exist or is not visible. Code `resource_not_found`.'),
        409: errorResponse(
          'The automation is declared in the definition tree, so its schedule is read-only through the API. Code `conflict`.',
        ),
      },
    },
  },
  '/api/v1/agent/schedules/{scheduleId}/resume': {
    post: {
      tags: ['Schedules'],
      summary: 'Resume a schedule',
      operationId: 'resumeSchedule',
      description:
        'Resuming re-anchors `next_run_at` to now, so a schedule paused for a long time does not fire once for the whole gap.',
      parameters: [parameterRef('ScheduleId')],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['schedule'],
            properties: { schedule: schemaRef('Schedule') },
          },
          'The resumed schedule, with `enabled: true`.',
        ),
        401: UNAUTHORIZED,
        403: ROLE_TOO_LOW,
        404: errorResponse('The schedule does not exist or is not visible. Code `resource_not_found`.'),
        409: errorResponse(
          'The automation is declared in the definition tree, so its schedule is read-only through the API. Code `conflict`.',
        ),
      },
    },
  },
  '/api/v1/factory-inbox': {
    get: {
      tags: ['Inbox'],
      summary: 'List the attention items of the caller',
      operationId: 'listInbox',
      description:
        'Attention items are addressed to one user, so the scope is always the caller; another user never appears here. Ordered by `createdAt` descending, then `id` descending.',
      parameters: [
        {
          name: 'status',
          in: 'query',
          description: 'Only items in this status. An unknown value is a 400.',
          schema: { type: 'string', enum: [...ATTENTION_STATUSES] },
        },
        parameterRef('Limit'),
        parameterRef('Cursor'),
      ],
      responses: {
        200: listResponse(schemaRef('AttentionItem'), 'One page of attention items.'),
        400: errorResponse('An unknown `status`, or a bad cursor. Code `invalid_request`.'),
        401: UNAUTHORIZED,
      },
    },
  },
  '/api/v1/factory-inbox/notifications/read': {
    post: {
      tags: ['Inbox'],
      summary: 'Mark notifications as read',
      operationId: 'markNotificationsRead',
      description:
        'Every id is checked before anything changes, so a batch that names another user item answers 404 and leaves the caller own items untouched. The writes are not one transaction: a storage error partway through the loop can leave earlier items marked. `ids` is the documented field; `notification_ids` is accepted as an alias.',
      requestBody: {
        required: true,
        content: { 'application/json': { schema: schemaRef('NotificationIdsBody') } },
      },
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['data'],
            properties: { data: { type: 'array', items: schemaRef('AttentionItem') } },
          },
          'The items that were marked read.',
        ),
        400: errorResponse('Neither `ids` nor `notification_ids` carried an id. Code `invalid_request`.'),
        401: UNAUTHORIZED,
        404: errorResponse(
          'An id does not exist or belongs to another user. Nothing is changed. Code `resource_not_found`.',
        ),
      },
    },
  },
  '/api/v1/factory-inbox/notifications/unread': {
    post: {
      tags: ['Inbox'],
      summary: 'Mark notifications as unread',
      operationId: 'markNotificationsUnread',
      description: 'The inverse of the read route, with the same all-or-nothing id check.',
      requestBody: {
        required: true,
        content: { 'application/json': { schema: schemaRef('NotificationIdsBody') } },
      },
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['data'],
            properties: { data: { type: 'array', items: schemaRef('AttentionItem') } },
          },
          'The items that were marked unread.',
        ),
        400: errorResponse('Neither `ids` nor `notification_ids` carried an id. Code `invalid_request`.'),
        401: UNAUTHORIZED,
        404: errorResponse(
          'An id does not exist or belongs to another user. Nothing is changed. Code `resource_not_found`.',
        ),
      },
    },
  },
  '/api/v1/factory/{uid}/metrics': {
    get: {
      tags: ['Measurement'],
      summary: 'Read the headline metrics of a factory',
      operationId: 'getFactoryMetrics',
      description:
        'The same computed payload `/api/app` renders: runs, PRs, autonomy, cycle time, cost per PR and scorer cards, all recomputed from source rows. The default range is the 30 days ending today. Benchmark trials and the PRs their runs opened are excluded from every figure.',
      parameters: [
        parameterRef('FactoryUid'),
        parameterRef('RangeFrom'),
        parameterRef('RangeTo'),
      ],
      responses: {
        200: jsonResponse(schemaRef('FactoryMetrics'), 'The metrics for the requested range.'),
        400: errorResponse(
          'A date that is not `YYYY-MM-DD`, `from` after `to`, or a range longer than 3660 days. Code `invalid_request`.',
        ),
        401: UNAUTHORIZED,
        404: FACTORY_NOT_VISIBLE,
      },
    },
  },
  '/api/v1/factory/{uid}/costs/per-pr': {
    get: {
      tags: ['Measurement'],
      summary: 'Read the average cost per opened pull request',
      operationId: 'getCostPerPr',
      parameters: [
        parameterRef('FactoryUid'),
        parameterRef('RangeFrom'),
        parameterRef('RangeTo'),
      ],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['factory_uid', 'range', 'cost_per_pr_cents', 'prs_opened'],
            properties: {
              factory_uid: { type: 'string' },
              range: schemaRef('Range'),
              cost_per_pr_cents: {
                type: ['integer', 'null'],
                description: 'Integer cents; `null` when no PR opened in the range.',
              },
              prs_opened: { type: 'integer' },
            },
          },
          'Cost per PR for the range, in integer cents.',
        ),
        400: errorResponse('An invalid date range. Code `invalid_request`.'),
        401: UNAUTHORIZED,
        404: FACTORY_NOT_VISIBLE,
      },
    },
  },
  '/api/v1/factory/{uid}/costs/per-pr/top': {
    get: {
      tags: ['Measurement'],
      summary: 'Read the most expensive pull requests in the range',
      operationId: 'getTopCostPrs',
      parameters: [
        parameterRef('FactoryUid'),
        parameterRef('RangeFrom'),
        parameterRef('RangeTo'),
      ],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['factory_uid', 'range', 'data'],
            properties: {
              factory_uid: { type: 'string' },
              range: schemaRef('Range'),
              data: { type: 'array', items: schemaRef('PrCost') },
            },
          },
          'The most expensive PRs of the range, highest cost first.',
        ),
        400: errorResponse('An invalid date range. Code `invalid_request`.'),
        401: UNAUTHORIZED,
        404: FACTORY_NOT_VISIBLE,
      },
    },
  },
  '/api/v1/factory/{uid}/costs/per-pr/by-size': {
    get: {
      tags: ['Measurement'],
      summary: 'Read cost per PR grouped by change size',
      operationId: 'getCostPerPrBySize',
      description:
        'Bands are fixed: small is under 50 changed lines, medium 50 to 249, large 250 to 999, xlarge 1000 or more. `cost_per_pr_cents` is the median of the band, or `null` when the band is empty.',
      parameters: [
        parameterRef('FactoryUid'),
        parameterRef('RangeFrom'),
        parameterRef('RangeTo'),
      ],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['factory_uid', 'range', 'data'],
            properties: {
              factory_uid: { type: 'string' },
              range: schemaRef('Range'),
              data: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['size', 'prs', 'cost_per_pr_cents'],
                  properties: {
                    size: { type: 'string', enum: ['small', 'medium', 'large', 'xlarge'] },
                    prs: { type: 'integer' },
                    cost_per_pr_cents: { type: ['integer', 'null'] },
                  },
                },
              },
            },
          },
          'One row per size band, in band order.',
        ),
        400: errorResponse('An invalid date range. Code `invalid_request`.'),
        401: UNAUTHORIZED,
        404: FACTORY_NOT_VISIBLE,
      },
    },
  },
  '/api/v1/factory/{uid}/costs/breakdown': {
    get: {
      tags: ['Measurement'],
      summary: 'Read the cost of every opened pull request in the range',
      operationId: 'getCostBreakdown',
      parameters: [
        parameterRef('FactoryUid'),
        parameterRef('RangeFrom'),
        parameterRef('RangeTo'),
      ],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['factory_uid', 'range', 'total_cost_cents', 'data'],
            properties: {
              factory_uid: { type: 'string' },
              range: schemaRef('Range'),
              total_cost_cents: { type: 'integer' },
              data: { type: 'array', items: schemaRef('PrCost') },
            },
          },
          'Per-PR costs, highest first, with the total for the range.',
        ),
        400: errorResponse('An invalid date range. Code `invalid_request`.'),
        401: UNAUTHORIZED,
        404: FACTORY_NOT_VISIBLE,
      },
    },
  },
  '/api/v1/factory/{uid}/scorers': {
    get: {
      tags: ['Measurement'],
      summary: 'List the scorers of a factory',
      operationId: 'listScorers',
      description:
        'Scorers have no `created_at` column, so the cursor carries a fixed timestamp (`1970-01-01T00:00:00.000Z`) and the page is ordered by `id` only.',
      parameters: [parameterRef('FactoryUid'), parameterRef('Limit'), parameterRef('Cursor')],
      responses: {
        200: listResponse(schemaRef('Scorer'), 'One page of scorers, ordered by id.'),
        400: INVALID_CURSOR,
        401: UNAUTHORIZED,
        404: FACTORY_NOT_VISIBLE,
      },
    },
  },
  '/api/v1/factory/{factoryUid}/scorers/{scorerUid}/dispatch': {
    post: {
      tags: ['Measurement'],
      summary: 'Score a terminal run with a scorer',
      operationId: 'dispatchScorer',
      description:
        'Runs the scorer against a finished run and records the result. The write is audited. The role is FACTORY_USER because `/api/app` guards the same operation that way.',
      parameters: [parameterRef('FactoryUidAlt'), parameterRef('ScorerUid')],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['run_uid'],
              properties: { run_uid: { type: 'string', minLength: 1 } },
            },
          },
        },
      },
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['result'],
            properties: { result: schemaRef('ScorerResult') },
          },
          'The recorded scorer result.',
        ),
        400: INVALID_INPUT,
        401: UNAUTHORIZED,
        403: ROLE_TOO_LOW,
        404: errorResponse(
          'The scorer or the run does not exist in this factory. Code `resource_not_found`.',
        ),
        409: errorResponse('The run is not terminal, so it cannot be scored. Code `conflict`.'),
      },
    },
  },
  '/api/v1/factory/runs/{runId}/scores': {
    get: {
      tags: ['Measurement'],
      summary: 'List every scorer result for a run',
      operationId: 'listRunScores',
      parameters: [parameterRef('RunId')],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['data'],
            properties: { data: { type: 'array', items: schemaRef('ScorerResult') } },
          },
          'Every scorer result recorded for the run.',
        ),
        401: UNAUTHORIZED,
        404: errorResponse('The run does not exist or is not visible. Code `resource_not_found`.'),
      },
    },
  },
  '/api/v1/factory-files/schemas': {
    get: {
      tags: ['Factory files'],
      summary: 'List the definition schema versions',
      operationId: 'listSchemaVersions',
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['versions'],
            properties: {
              versions: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['version', 'documents'],
                  properties: {
                    version: { type: 'string', example: 'v1alpha1' },
                    documents: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            },
          },
          'The schema versions and the documents each one carries.',
        ),
        401: UNAUTHORIZED,
      },
    },
  },
  '/api/v1/factory-files/schemas/{version}': {
    get: {
      tags: ['Factory files'],
      summary: 'List the schema documents of one version',
      operationId: 'listSchemaDocuments',
      parameters: [parameterRef('Version')],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            required: ['version', 'documents'],
            properties: {
              version: { type: 'string' },
              documents: { type: 'array', items: { type: 'string' } },
            },
          },
          'The documents of the version.',
        ),
        401: UNAUTHORIZED,
        404: errorResponse('Unknown schema version. Code `resource_not_found`.'),
      },
    },
  },
  '/api/v1/factory-files/schemas/{version}/{document}': {
    get: {
      tags: ['Factory files'],
      summary: 'Read one schema document',
      operationId: 'getSchemaDocument',
      description:
        'Returns the vendored JSON Schema document itself, not an envelope. `v1alpha1` is the only version.',
      parameters: [parameterRef('Version'), parameterRef('Document')],
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            additionalProperties: true,
            description: 'The JSON Schema document, served as `application/json`.',
          },
          'The schema document.',
        ),
        401: UNAUTHORIZED,
        404: errorResponse('Unknown schema version or document. Code `resource_not_found`.'),
      },
    },
  },
  '/api/v1/mcp/factory': {
    post: {
      tags: ['MCP'],
      summary: 'Model Context Protocol endpoint (Streamable HTTP, stateless)',
      operationId: 'mcpFactory',
      description:
        'A JSON-RPC 2.0 endpoint for MCP clients. One server and transport are built per request, so a shared session never leaks one caller identity into another. The transport needs `application/json` and `text/event-stream` in `Accept`; the route fills them in when a simple client omits them. Responses are JSON-RPC objects, not the `{ error: { code, message } }` envelope; a transport failure answers 500 with a JSON-RPC error object.',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['jsonrpc', 'method'],
              properties: {
                jsonrpc: { type: 'string', enum: ['2.0'] },
                id: { type: ['string', 'integer', 'null'] },
                method: { type: 'string', description: 'For example `tools/list` or `tools/call`.' },
                params: { type: 'object', additionalProperties: true },
              },
            },
          },
        },
      },
      responses: {
        200: jsonResponse(
          {
            type: 'object',
            additionalProperties: true,
            description: 'A JSON-RPC 2.0 result object.',
          },
          'The JSON-RPC response.',
        ),
        400: errorResponse(
          'The body was not valid JSON; Fastify rejects it before the transport runs. Code `invalid_request`.',
        ),
        401: UNAUTHORIZED,
        500: jsonResponse(
          {
            type: 'object',
            additionalProperties: true,
            description: 'A JSON-RPC 2.0 error object written by the transport.',
          },
          'The transport failed before a tool could answer.',
        ),
      },
    },
  },
};

const components = {
  securitySchemes: {
    bearerAuth: {
      type: 'http',
      scheme: 'bearer',
      description:
        'API key created with `POST /api/app/api-keys` (session-authenticated). Every key starts with `wf_` and is returned once, at creation. Send it as `Authorization: Bearer wf_...`.',
    },
    sessionCookie: {
      type: 'apiKey',
      in: 'cookie',
      name: 'wf_session',
      description: 'Browser session cookie set by `POST /api/app/login`.',
    },
  },
  parameters: {
    Limit: {
      name: 'limit',
      in: 'query',
      required: false,
      description:
        'Page size, 1 to 100. Values outside the range are clamped and a non-numeric value falls back to the default, so an odd `limit` is not an error. Default 50.',
      schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
    },
    Cursor: {
      name: 'cursor',
      in: 'query',
      required: false,
      description:
        'Opaque `next_cursor` from the previous page (base64url of `{ "createdAt", "id" }`). A malformed, empty or repeated cursor is rejected with 400 `invalid_request` rather than ignored, because an ignored cursor silently returns page 1 forever.',
      schema: { type: 'string' },
    },
    FactoryUid: {
      name: 'uid',
      in: 'path',
      required: true,
      description: 'Factory uid, for example `demo-payments`.',
      schema: { type: 'string' },
    },
    FactoryUidAlt: {
      name: 'factoryUid',
      in: 'path',
      required: true,
      description: 'Factory uid, for example `demo-payments`.',
      schema: { type: 'string' },
    },
    TaskUid: {
      name: 'taskUid',
      in: 'path',
      required: true,
      description: 'Work item uid (UUID v4).',
      schema: { type: 'string' },
    },
    RunId: {
      name: 'runId',
      in: 'path',
      required: true,
      description: 'Run uid (UUID v4) or the internal run id; both resolve.',
      schema: { type: 'string' },
    },
    ScheduleId: {
      name: 'scheduleId',
      in: 'path',
      required: true,
      description: 'The `automation_schedules.id` of the schedule.',
      schema: { type: 'string' },
    },
    ScorerUid: {
      name: 'scorerUid',
      in: 'path',
      required: true,
      description: 'Scorer uid (UUID v4).',
      schema: { type: 'string' },
    },
    Version: {
      name: 'version',
      in: 'path',
      required: true,
      description: 'The schema version. `v1alpha1` is the only one.',
      schema: { type: 'string', enum: ['v1alpha1'] },
    },
    Document: {
      name: 'document',
      in: 'path',
      required: true,
      description: 'One of the schema documents of the version.',
      schema: { type: 'string', enum: [...definitionDocuments] },
    },
    RangeFrom: {
      name: 'from',
      in: 'query',
      required: false,
      description:
        'First UTC day of the range as `YYYY-MM-DD`. Defaults to 29 days before `to`, giving a 30-day window.',
      schema: { type: 'string' },
    },
    RangeTo: {
      name: 'to',
      in: 'query',
      required: false,
      description: 'Last UTC day of the range as `YYYY-MM-DD`. Defaults to today.',
      schema: { type: 'string' },
    },
  },
  schemas: {
    Error: {
      type: 'object',
      required: ['error'],
      description: 'The one error envelope: `{ "error": { "code", "message", "details" } }`.',
      properties: {
        error: {
          type: 'object',
          required: ['code', 'message', 'details'],
          properties: {
            code: { type: 'string', enum: [...ERROR_CODES] },
            message: { type: 'string' },
            details: {
              description: 'Structured detail; the shape depends on the code, often `{}`.',
            },
          },
        },
      },
    },
    Factory: {
      type: 'object',
      required: ['id', 'uid', 'name', 'role'],
      properties: {
        id: { type: 'string' },
        uid: { type: 'string' },
        teamId: { type: 'string' },
        name: { type: 'string' },
        alias: { type: 'string' },
        description: { type: 'string' },
        avatar: { type: 'string' },
        definitionMode: {
          type: 'string',
          description: '`WARP` when the definition tree is authoritative.',
        },
        role: {
          type: 'string',
          enum: ['ADMIN', 'EDITOR', 'FACTORY_USER', 'VIEWER'],
          description: 'The effective role of the caller on this factory.',
        },
      },
    },
    Task: {
      type: 'object',
      required: ['id', 'uid', 'title', 'stage', 'status'],
      description:
        'A work item. Stage and status only change through the run lifecycle or the cancel route.',
      properties: {
        id: { type: 'string' },
        uid: { type: 'string' },
        factoryId: { type: 'string' },
        factoryUid: { type: 'string' },
        factoryName: { type: 'string' },
        title: { type: 'string' },
        prompt: { type: 'string' },
        stage: { type: 'string', enum: [...WORK_ITEM_STAGES] },
        status: { type: 'string', enum: [...WORK_ITEM_STATUSES] },
        checkpoint: { type: 'string', enum: [...CHECKPOINTS] },
        priority: { type: 'string', enum: [...PRIORITIES] },
        requesterUserId: { type: ['string', 'null'] },
        labels: { type: 'array', items: { type: 'string' } },
        revisionCount: { type: 'integer' },
        createdAt: { type: 'string' },
        updatedAt: { type: 'string' },
        completedAt: { type: ['string', 'null'] },
      },
    },
    Run: {
      type: 'object',
      required: ['id', 'uid', 'stage', 'status'],
      properties: {
        id: { type: 'string' },
        uid: { type: 'string' },
        factoryId: { type: 'string' },
        workItemId: { type: 'string' },
        parentRunId: { type: ['string', 'null'] },
        agentId: { type: 'string' },
        title: { type: 'string' },
        prompt: { type: 'string' },
        stage: { type: 'string', enum: [...RUN_STAGES] },
        status: { type: 'string', enum: [...RUN_STATUSES] },
        source: { type: 'string', enum: [...RUN_SOURCES] },
        createdByUserId: { type: ['string', 'null'] },
        harness: { type: 'string' },
        model: { type: ['string', 'null'] },
        workerHost: { type: ['string', 'null'] },
        branch: { type: ['string', 'null'] },
        baseBranch: { type: ['string', 'null'] },
        commitSha: { type: ['string', 'null'] },
        pullRequestId: { type: ['string', 'null'] },
        inputTokens: { type: ['integer', 'null'] },
        outputTokens: { type: ['integer', 'null'] },
        costCents: { type: ['integer', 'null'], description: 'Integer cents.' },
        error: { type: ['string', 'null'] },
        queuedAt: { type: 'string' },
        cancelRequested: { type: 'boolean' },
        timeoutAt: { type: ['string', 'null'] },
        startedAt: { type: ['string', 'null'] },
        finishedAt: { type: ['string', 'null'] },
        metadata: { type: 'object', additionalProperties: true },
        createdAt: { type: 'string' },
        updatedAt: { type: 'string' },
      },
    },
    RunSummary: {
      type: 'object',
      required: ['id', 'uid', 'status'],
      description:
        'A run without its `prompt`: this is what the run list returns. Read `GET /api/v1/agent/runs/{runId}` for the prompt.',
      properties: {
        id: { type: 'string' },
        uid: { type: 'string' },
        factoryId: { type: 'string' },
        workItemId: { type: 'string' },
        workItemUid: { type: 'string' },
        workItemTitle: { type: 'string' },
        title: { type: 'string' },
        stage: { type: 'string', enum: [...RUN_STAGES] },
        status: { type: 'string', enum: [...RUN_STATUSES] },
        source: { type: 'string', enum: [...RUN_SOURCES] },
        harness: { type: 'string' },
        inputTokens: { type: ['integer', 'null'] },
        outputTokens: { type: ['integer', 'null'] },
        costCents: { type: ['integer', 'null'], description: 'Integer cents.' },
        createdAt: { type: 'string' },
        updatedAt: { type: 'string' },
        queuedAt: { type: 'string' },
        startedAt: { type: ['string', 'null'] },
        finishedAt: { type: ['string', 'null'] },
      },
    },
    RunEvent: {
      type: 'object',
      required: ['id', 'runId', 'seq', 'type'],
      properties: {
        id: { type: 'string' },
        runId: { type: 'string' },
        seq: { type: 'integer' },
        type: { type: 'string' },
        title: { type: 'string' },
        detail: { type: 'string' },
        payload: { type: 'object', additionalProperties: true },
        createdAt: { type: 'string' },
      },
    },
    PullRequest: {
      type: 'object',
      required: ['id', 'uid', 'number', 'status'],
      description: 'A pull request summary. The list omits `diff`, `body` and `checks`.',
      properties: {
        id: { type: 'string' },
        uid: { type: 'string' },
        workItemId: { type: 'string' },
        repositoryId: { type: 'string' },
        number: { type: 'integer' },
        title: { type: 'string' },
        branch: { type: 'string' },
        baseBranch: { type: 'string' },
        status: { type: 'string', enum: [...PULL_REQUEST_STATUSES] },
        authorType: { type: 'string', enum: ['AGENT', 'HUMAN'] },
        url: { type: ['string', 'null'] },
        additions: { type: 'integer' },
        deletions: { type: 'integer' },
        filesChanged: { type: 'integer' },
        createdAt: { type: 'string' },
      },
    },
    Schedule: {
      type: 'object',
      required: ['id', 'uid', 'automation_uid', 'cron', 'enabled'],
      description: '`enabled` is the inverse of the stored `paused` flag.',
      properties: {
        id: { type: 'string' },
        uid: { type: 'string' },
        automation_uid: { type: 'string' },
        factory_uid: { type: 'string' },
        cron: { type: 'string', description: 'A five-field cron expression.' },
        next_run_at: { type: 'string' },
        last_run_at: { type: ['string', 'null'] },
        enabled: { type: 'boolean' },
        created_at: { type: 'string' },
        updated_at: { type: 'string' },
      },
    },
    AttentionItem: {
      type: 'object',
      required: ['id', 'userId', 'kind', 'status'],
      properties: {
        id: { type: 'string' },
        userId: { type: 'string' },
        workItemId: { type: 'string' },
        runId: { type: ['string', 'null'] },
        kind: { type: 'string', enum: [...ATTENTION_KINDS] },
        status: { type: 'string', enum: [...ATTENTION_STATUSES] },
        metadata: { type: 'object', additionalProperties: true },
        createdAt: { type: 'string' },
        resolvedAt: { type: ['string', 'null'] },
      },
    },
    Scorer: {
      type: 'object',
      required: ['id', 'uid', 'name'],
      properties: {
        id: { type: 'string' },
        uid: { type: 'string' },
        factoryId: { type: 'string' },
        name: { type: 'string' },
        description: { type: 'string' },
        agentNames: { type: 'array', items: { type: 'string' } },
        labels: {
          type: 'array',
          items: {
            type: 'object',
            required: ['value', 'score'],
            properties: {
              value: { type: 'string' },
              description: { type: 'string' },
              score: { type: 'number' },
            },
          },
        },
        passingScore: { type: 'number' },
        samplingRate: { type: 'number' },
        model: { type: ['string', 'null'] },
        selfImprovement: { type: 'boolean' },
        instructions: { type: 'string' },
        enabled: { type: 'boolean' },
        sourcePath: { type: ['string', 'null'] },
      },
    },
    ScorerResult: {
      type: 'object',
      required: ['id', 'scorerId', 'runId', 'classification', 'passing'],
      properties: {
        id: { type: 'string' },
        scorerId: { type: 'string' },
        runId: { type: 'string' },
        classification: { type: 'string' },
        score: { type: 'number' },
        passing: { type: 'boolean' },
        reasoning: { type: 'string' },
        createdAt: { type: 'string' },
      },
    },
    Environment: {
      type: 'object',
      required: ['id', 'factoryId', 'name'],
      description: 'An environment summary. The cross-factory list omits `envVars`.',
      properties: {
        id: { type: 'string' },
        factoryId: { type: 'string' },
        name: { type: 'string' },
        description: { type: 'string' },
        image: { type: ['string', 'null'] },
        repositories: { type: 'array', items: { type: 'string' } },
        setupCommands: { type: 'array', items: { type: 'string' } },
      },
    },
    Range: {
      type: 'object',
      required: ['from', 'to'],
      properties: {
        from: { type: 'string', description: 'First UTC day, `YYYY-MM-DD`.' },
        to: { type: 'string', description: 'Last UTC day, `YYYY-MM-DD`.' },
      },
    },
    PrCost: {
      type: 'object',
      required: ['pr_uid', 'number', 'title', 'cost_cents'],
      properties: {
        pr_uid: { type: 'string' },
        number: { type: 'integer' },
        title: { type: 'string' },
        cost_cents: { type: 'integer', description: 'Integer cents.' },
      },
    },
    FactoryMetrics: {
      type: 'object',
      required: ['factoryId', 'from', 'to', 'totalRuns', 'prsOpened', 'prsMerged'],
      description:
        'The dashboard payload. Every value is recomputed from source rows on each request.',
      properties: {
        factoryId: { type: 'string' },
        from: { type: 'string' },
        to: { type: 'string' },
        totalRuns: { type: 'integer' },
        runBreakdown: {
          type: 'object',
          properties: {
            byAgentType: { type: 'object', additionalProperties: { type: 'integer' } },
            byStatus: { type: 'object', additionalProperties: { type: 'integer' } },
            bySource: { type: 'object', additionalProperties: { type: 'integer' } },
            byModel: { type: 'object', additionalProperties: { type: 'integer' } },
            byHarness: { type: 'object', additionalProperties: { type: 'integer' } },
          },
        },
        prsOpened: { type: 'integer' },
        prsMerged: { type: 'integer' },
        autonomy: {
          type: 'object',
          required: ['merged', 'autonomous', 'ratio'],
          properties: {
            merged: { type: 'integer' },
            autonomous: { type: 'integer' },
            ratio: {
              type: ['number', 'null'],
              description:
                'autonomous over merged, or `null` (never 0) when nothing merged in range.',
            },
          },
        },
        cycleTime: {
          type: 'object',
          description: 'Medians in minutes; `null` when no merged PR contributes to the stage.',
          properties: {
            kickoffToPr: { type: ['number', 'null'] },
            prToFirstReview: { type: ['number', 'null'] },
            firstReviewToMerge: { type: ['number', 'null'] },
            kickoffToMerge: { type: ['number', 'null'] },
          },
        },
        costPerPr: { type: ['integer', 'null'], description: 'Integer cents.' },
        mostExpensivePrs: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              uid: { type: 'string' },
              number: { type: 'integer' },
              title: { type: 'string' },
              costCents: { type: 'integer' },
            },
          },
        },
        scorerCards: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              scorerUid: { type: 'string' },
              name: { type: 'string' },
              classifications: { type: 'object', additionalProperties: { type: 'integer' } },
              total: { type: 'integer' },
              passing: { type: 'integer' },
              medianScore: { type: ['number', 'null'] },
              latestAt: { type: ['string', 'null'] },
            },
          },
        },
        selfImprovementPrs: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              uid: { type: 'string' },
              status: { type: 'string', enum: ['OPEN', 'MERGED', 'CLOSED'] },
              summary: { type: 'string' },
              createdAt: { type: 'string' },
              pullRequest: {
                type: ['object', 'null'],
                properties: {
                  uid: { type: 'string' },
                  number: { type: 'integer' },
                  url: { type: ['string', 'null'] },
                  status: { type: 'string', enum: [...PULL_REQUEST_STATUSES] },
                },
              },
            },
          },
        },
      },
    },
    CreateRunBody: {
      type: 'object',
      required: ['prompt'],
      properties: {
        prompt: { type: 'string', minLength: 1, maxLength: 20000 },
        title: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Defaults to the first line of `prompt`, capped at 200 characters.',
        },
      },
    },
    CreateAgentRunBody: {
      type: 'object',
      required: ['factory_uid', 'prompt'],
      properties: {
        factory_uid: { type: 'string', minLength: 1 },
        prompt: { type: 'string', minLength: 1, maxLength: 20000 },
        title: { type: 'string', minLength: 1, maxLength: 200 },
        agent_uid: {
          type: 'string',
          description: 'Accepted and ignored: a new work item always starts at TRIAGE.',
        },
      },
    },
    CreateTaskBody: {
      type: 'object',
      required: ['title', 'prompt'],
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 200 },
        prompt: { type: 'string', minLength: 1, maxLength: 20000 },
        priority: { type: 'string', enum: [...PRIORITIES] },
        labels: {
          type: 'array',
          maxItems: 20,
          items: { type: 'string', minLength: 1, maxLength: 50 },
        },
      },
    },
    PatchTaskBody: {
      type: 'object',
      description: 'At least one field is required.',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 200 },
        priority: { type: 'string', enum: [...PRIORITIES] },
        labels: {
          type: 'array',
          maxItems: 20,
          items: { type: 'string', minLength: 1, maxLength: 50 },
        },
      },
    },
    CreateScheduleBody: {
      type: 'object',
      required: ['automation_uid', 'cron'],
      properties: {
        automation_uid: { type: 'string', minLength: 1 },
        cron: { type: 'string', minLength: 1, maxLength: 160 },
      },
    },
    UpdateScheduleBody: {
      type: 'object',
      required: ['cron'],
      properties: { cron: { type: 'string', minLength: 1, maxLength: 160 } },
    },
    NotificationIdsBody: {
      type: 'object',
      description:
        '`ids` is the documented field; `notification_ids` is an alias. At least one id across both fields is required.',
      properties: {
        ids: { type: 'array', maxItems: 100, items: { type: 'string', minLength: 1 } },
        notification_ids: { type: 'array', maxItems: 100, items: { type: 'string', minLength: 1 } },
      },
    },
  },
};

const INFO_DESCRIPTION = [
  'JSON over HTTP for the v1 developer surface of Factory Floor.',
  'Authenticate with an API key (`Authorization: Bearer wf_...`, created with `POST /api/app/api-keys`) or a browser session cookie (`wf_session`). Without either, a route answers 401 `authentication_required`.',
  'Errors use one envelope: `{ "error": { "code", "message", "details" } }`.',
  'List routes return `{ "data": [...], "next_cursor": "..." | null }`. Pass `next_cursor` back as `?cursor=` together with `?limit=` (1 to 100, default 50). A malformed, empty or repeated cursor is a 400 `invalid_request`, never silently ignored.',
  'This document describes the routes as they behave today. Three places where the earlier design text was wrong: `DELETE` on a task is an idempotent no-op for a terminal task and a 409 for an active one (cancelling is `POST .../tasks/{taskUid}/cancel`); the run list omits `prompt` and the prompt lives on the run detail route; and the run timeline and the environment list both page with the `{ data, next_cursor }` envelope, with environments ordered by id only.',
].join('\n\n');

export const openApiDocument = {
  openapi: '3.1.0',
  info: {
    title: 'Factory Floor API',
    version: '1.0.0',
    description: INFO_DESCRIPTION,
  },
  servers: [{ url: '/', description: 'The origin this document was served from.' }],
  tags: [
    { name: 'Factories', description: 'Factories the caller can see, and their pull requests.' },
    { name: 'Tasks', description: 'Work items: create, read, update, cancel and dispatch.' },
    { name: 'Runs', description: 'Agent runs, their timeline, follow-ups, retries, cancels and interrupts.' },
    { name: 'Schedules', description: 'Cron schedules over automations.' },
    { name: 'Measurement', description: 'Metrics, per-PR cost and scorers.' },
    { name: 'Inbox', description: 'Attention items addressed to the caller.' },
    { name: 'Factory files', description: 'The vendored definition JSON Schemas.' },
    { name: 'MCP', description: 'The Model Context Protocol endpoint.' },
  ],
  security: [{ bearerAuth: [] }, { sessionCookie: [] }],
  paths,
  components,
};

/**
 * The docs page is served here rather than by the Scalar plugin page route:
 * `@scalar/fastify-api-reference` answers its bare route prefix with a 301 to
 * the trailing-slash URL, and `/api/docs` has to answer 200 directly. The
 * plugin still serves its bundled Scalar script, so the reference works with no
 * network access.
 */
export const openApiDocsHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Factory Floor API reference</title>
  </head>
  <body>
    <script id="api-reference" data-url="/api/openapi.json"></script>
    <script src="/api/docs-assets/js/scalar.js"></script>
  </body>
</html>
`;

/**
 * Serves the OpenAPI document, the Scalar reference page and the bundled Scalar
 * script. Both routes are public: the document describes the API but carries no
 * credential, and every documented route still authenticates on its own.
 */
export async function registerOpenApi(app: FastifyInstance): Promise<void> {
  app.get('/api/openapi.json', async (_request, reply) => {
    reply.header('cache-control', 'no-cache');
    return openApiDocument;
  });

  app.get('/api/docs', async (_request, reply) => {
    reply.header('content-type', 'text/html; charset=utf-8');
    return openApiDocsHtml;
  });

  await app.register(fastifyApiReference, {
    routePrefix: '/api/docs-assets',
    configuration: {
      url: '/api/openapi.json',
      pageTitle: 'Factory Floor API',
      // Local-first: the reference must not call out to Scalar's telemetry.
      telemetry: false,
    },
    logLevel: 'silent',
  });
}
