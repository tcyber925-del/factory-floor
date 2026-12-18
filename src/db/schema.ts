import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const teams = sqliteTable(
  'teams',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('teams_slug_idx').on(table.slug)],
);

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    avatarColor: text('avatar_color').notNull(),
    isAgent: integer('is_agent', { mode: 'boolean' }).notNull().default(false),
    // Seeded, demo, and test identities hold roles but are not real people.
    isSynthetic: integer('is_synthetic', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('users_email_idx').on(table.email)],
);

export const teamMemberships = sqliteTable(
  'team_memberships',
  {
    teamId: text('team_id').notNull().references(() => teams.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
  },
  (table) => [primaryKey({ columns: [table.teamId, table.userId] })],
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    tokenHash: text('token_hash').notNull(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('sessions_token_idx').on(table.tokenHash)],
);

export const apiKeys = sqliteTable(
  'api_keys',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(),
    keyHash: text('key_hash').notNull(),
    scopes: text('scopes').notNull().default('[]'),
    actorType: text('actor_type').notNull().default('USER'),
    lastUsedAt: text('last_used_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('api_keys_hash_idx').on(table.keyHash)],
);

export const factories = sqliteTable(
  'factories',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    teamId: text('team_id').notNull().references(() => teams.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    alias: text('alias').notNull(),
    description: text('description').notNull().default(''),
    avatar: text('avatar').notNull().default('factory'),
    definitionMode: text('definition_mode').notNull().default('WARP'),
    definitionRepo: text('definition_repo'),
    definitionBranch: text('definition_branch'),
    definitionPath: text('definition_path'),
    credentialStrategy: text('credential_strategy').notNull().default('EXECUTOR'),
    analysisModel: text('analysis_model'),
    settings: text('settings').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('factories_uid_idx').on(table.uid),
    uniqueIndex('factories_team_alias_idx').on(table.teamId, table.alias),
  ],
);

export const factoryMembers = sqliteTable(
  'factory_members',
  {
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
  },
  (table) => [primaryKey({ columns: [table.factoryId, table.userId] })],
);

export const auditLog = sqliteTable('audit_log', {
  id: text('id').primaryKey(),
  actorUserId: text('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
  action: text('action').notNull(),
  subjectType: text('subject_type').notNull(),
  subjectId: text('subject_id').notNull(),
  detail: text('detail').notNull().default('{}'),
  createdAt: text('created_at').notNull(),
});

export const repositories = sqliteTable(
  'repositories',
  {
    id: text('id').primaryKey(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    owner: text('owner').notNull(),
    name: text('name').notNull(),
    codeForge: text('code_forge').notNull().default('GITHUB'),
    defaultBranch: text('default_branch').notNull().default('main'),
    localPath: text('local_path'),
    cloneUrl: text('clone_url'),
    isPrimary: integer('is_primary', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('repositories_factory_owner_name_forge_idx').on(
      table.factoryId,
      table.owner,
      table.name,
      table.codeForge,
    ),
    uniqueIndex('repositories_one_primary_idx').on(table.factoryId).where(sql`is_primary = 1`),
  ],
);

export const runners = sqliteTable(
  'runners',
  {
    id: text('id').primaryKey(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    os: text('os').notNull().default('linux'),
    arch: text('arch').notNull().default('x86_64'),
    vcpus: integer('vcpus').notNull().default(4),
    memoryGb: integer('memory_gb').notNull().default(8),
    dockerImage: text('docker_image'),
    macosVersion: text('macos_version'),
    setupCommands: text('setup_commands').notNull().default('[]'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  },
  (table) => [uniqueIndex('runners_factory_name_idx').on(table.factoryId, table.name)],
);

export const environments = sqliteTable(
  'environments',
  {
    id: text('id').primaryKey(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    image: text('image'),
    repositories: text('repositories').notNull().default('[]'),
    setupCommands: text('setup_commands').notNull().default('[]'),
    envVars: text('env_vars').notNull().default('{}'),
  },
  (table) => [uniqueIndex('environments_factory_name_idx').on(table.factoryId, table.name)],
);

export const secrets = sqliteTable('secrets', {
  id: text('id').primaryKey(),
  teamId: text('team_id').notNull().references(() => teams.id, { onDelete: 'cascade' }),
  factoryId: text('factory_id').references(() => factories.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  ciphertext: text('ciphertext').notNull(),
  iv: text('iv').notNull(),
  tag: text('tag').notNull(),
  description: text('description').notNull().default(''),
  createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull(),
  rotatedAt: text('rotated_at'),
});

export const agents = sqliteTable(
  'agents',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    displayName: text('display_name').notNull(),
    agentType: text('agent_type').notNull().default('CUSTOM'),
    description: text('description').notNull().default(''),
    instructions: text('instructions').notNull().default(''),
    model: text('model'),
    harness: text('harness'),
    authSecretId: text('auth_secret_id').references(() => secrets.id, { onDelete: 'set null' }),
    runnerId: text('runner_id').references(() => runners.id, { onDelete: 'set null' }),
    environmentId: text('environment_id').references(() => environments.id, { onDelete: 'set null' }),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    settings: text('settings').notNull().default('{}'),
    metadata: text('metadata').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('agents_factory_name_idx').on(table.factoryId, table.name),
    uniqueIndex('agents_uid_idx').on(table.uid),
    uniqueIndex('agents_one_foreman_idx').on(table.factoryId).where(sql`agent_type = 'FOREMAN'`),
  ],
);

export const agentSecrets = sqliteTable(
  'agent_secrets',
  {
    agentId: text('agent_id').notNull().references(() => agents.id, { onDelete: 'cascade' }),
    secretId: text('secret_id').notNull().references(() => secrets.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.agentId, table.secretId] })],
);

export const mcpServers = sqliteTable(
  'mcp_servers',
  {
    id: text('id').primaryKey(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    transport: text('transport').notNull(),
    warpId: text('warp_id'),
    command: text('command'),
    args: text('args').notNull().default('[]'),
    env: text('env').notNull().default('{}'),
    url: text('url'),
    headers: text('headers').notNull().default('{}'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  },
  (table) => [uniqueIndex('mcp_servers_factory_name_idx').on(table.factoryId, table.name)],
);

export const agentMcpServers = sqliteTable(
  'agent_mcp_servers',
  {
    agentId: text('agent_id').notNull().references(() => agents.id, { onDelete: 'cascade' }),
    mcpServerId: text('mcp_server_id').notNull().references(() => mcpServers.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.agentId, table.mcpServerId] })],
);

export const routers = sqliteTable(
  'routers',
  {
    id: text('id').primaryKey(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    type: text('type').notNull(),
    defaultModel: text('default_model').notNull(),
    routing: text('routing').notNull().default('null'),
    sourcePath: text('source_path'),
  },
  (table) => [uniqueIndex('routers_factory_name_idx').on(table.factoryId, table.name)],
);

export const skills = sqliteTable(
  'skills',
  {
    id: text('id').primaryKey(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    agentId: text('agent_id').references(() => agents.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    content: text('content').notNull(),
    sourcePath: text('source_path'),
  },
  (table) => [
    uniqueIndex('skills_factory_scope_idx').on(table.factoryId, table.name).where(sql`agent_id is null`),
    uniqueIndex('skills_agent_scope_idx').on(table.agentId, table.name).where(sql`agent_id is not null`),
  ],
);

export const integrations = sqliteTable(
  'integrations',
  {
    id: text('id').primaryKey(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    status: text('status').notNull().default('NOT_CONNECTED'),
    account: text('account'),
    config: text('config').notNull().default('{}'),
    permissions: text('permissions').notNull().default('{}'),
    connectedAt: text('connected_at'),
  },
  (table) => [uniqueIndex('integrations_factory_provider_idx').on(table.factoryId, table.provider)],
);

export const workItems = sqliteTable(
  'work_items',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    prompt: text('prompt').notNull(),
    sourceType: text('source_type').notNull().default('MANUAL'),
    sourceRef: text('source_ref').notNull().default('{}'),
    stage: text('stage').notNull().default('TRIAGE'),
    status: text('status').notNull().default('ACTIVE'),
    checkpoint: text('checkpoint').notNull().default('NONE'),
    priority: text('priority').notNull().default('MEDIUM'),
    requesterUserId: text('requester_user_id').references(() => users.id, { onDelete: 'set null' }),
    parentWorkItemId: text('parent_work_item_id'),
    labels: text('labels').notNull().default('[]'),
    revisionCount: integer('revision_count').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    completedAt: text('completed_at'),
    cancelledAt: text('cancelled_at'),
  },
  (table) => [
    uniqueIndex('work_items_uid_idx').on(table.uid),
    index('work_items_factory_created_idx').on(table.factoryId, table.createdAt, table.id),
  ],
);

export const conversations = sqliteTable('conversations', {
  id: text('id').primaryKey(),
  workItemId: text('work_item_id').notNull().references(() => workItems.id, { onDelete: 'cascade' }),
  runId: text('run_id').references(() => runs.id, { onDelete: 'set null' }),
  agentId: text('agent_id').references(() => agents.id, { onDelete: 'set null' }),
  role: text('role').notNull(),
  content: text('content').notNull(),
  metadata: text('metadata').notNull().default('{}'),
  createdAt: text('created_at').notNull(),
});

export const factoryFiles = sqliteTable(
  'factory_files',
  {
    id: text('id').primaryKey(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    path: text('path').notNull(),
    content: text('content').notNull(),
    sha256: text('sha256').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [uniqueIndex('factory_files_factory_path_idx').on(table.factoryId, table.path)],
);

export const configChecks = sqliteTable('config_checks', {
  id: text('id').primaryKey(),
  factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
  commitSha: text('commit_sha'),
  status: text('status').notNull(),
  errors: text('errors').notNull().default('[]'),
  createdAt: text('created_at').notNull(),
});

export const runs = sqliteTable(
  'runs',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    workItemId: text('work_item_id')
      .notNull()
      .references(() => workItems.id, { onDelete: 'cascade' }),
    parentRunId: text('parent_run_id'),
    agentId: text('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'restrict' }),
    title: text('title').notNull(),
    prompt: text('prompt').notNull(),
    stage: text('stage').notNull(),
    status: text('status').notNull().default('QUEUED'),
    source: text('source').notNull().default('MANUAL'),
    createdByUserId: text('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    harness: text('harness').notNull(),
    model: text('model'),
    workerHost: text('worker_host'),
    branch: text('branch'),
    baseBranch: text('base_branch'),
    commitSha: text('commit_sha'),
    pullRequestId: text('pull_request_id'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    costCents: integer('cost_cents'),
    error: text('error'),
    queuedAt: text('queued_at').notNull(),
    cancelRequested: integer('cancel_requested', { mode: 'boolean' }).notNull().default(false),
    timeoutAt: text('timeout_at'),
    startedAt: text('started_at'),
    finishedAt: text('finished_at'),
    metadata: text('metadata').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('runs_uid_idx').on(table.uid),
    index('runs_work_item_idx').on(table.workItemId, table.createdAt),
    index('runs_queue_idx').on(table.status, table.queuedAt),
    index('runs_factory_active_idx').on(table.factoryId, table.status),
    index('runs_factory_created_idx').on(table.factoryId, table.createdAt, table.id),
  ],
);

export const runEvents = sqliteTable(
  'run_events',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    type: text('type').notNull(),
    title: text('title').notNull(),
    detail: text('detail').notNull().default(''),
    payload: text('payload').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('run_events_run_seq_idx').on(table.runId, table.seq)],
);

export const artifacts = sqliteTable(
  'artifacts',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    runId: text('run_id').references(() => runs.id, { onDelete: 'cascade' }),
    workItemId: text('work_item_id').references(() => workItems.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    path: text('path'),
    content: text('content'),
    mime: text('mime').notNull().default('text/plain'),
    sha256: text('sha256').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('artifacts_uid_idx').on(table.uid),
    index('artifacts_run_idx').on(table.runId),
    index('artifacts_work_item_idx').on(table.workItemId),
  ],
);

export const pullRequests = sqliteTable(
  'pull_requests',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    workItemId: text('work_item_id')
      .notNull()
      .references(() => workItems.id, { onDelete: 'cascade' }),
    runId: text('run_id').references(() => runs.id, { onDelete: 'set null' }),
    repositoryId: text('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    branch: text('branch').notNull(),
    baseBranch: text('base_branch').notNull(),
    status: text('status').notNull().default('DRAFT'),
    authorType: text('author_type').notNull().default('AGENT'),
    url: text('url'),
    diff: text('diff').notNull().default(''),
    additions: integer('additions').notNull().default(0),
    deletions: integer('deletions').notNull().default(0),
    filesChanged: integer('files_changed').notNull().default(0),
    checks: text('checks').notNull().default('[]'),
    forgeDraftIntent: integer('forge_draft_intent', { mode: 'boolean' })
      .notNull()
      .default(false),
    humanPushCount: integer('human_push_count').notNull().default(0),
    createdAt: text('created_at').notNull(),
    firstReviewAt: text('first_review_at'),
    firstReviewProvisional: integer('first_review_provisional', { mode: 'boolean' })
      .notNull()
      .default(false),
    mergedAt: text('merged_at'),
    closedAt: text('closed_at'),
  },
  (table) => [
    uniqueIndex('pull_requests_uid_idx').on(table.uid),
    uniqueIndex('pull_requests_repo_number_idx').on(table.repositoryId, table.number),
    index('pull_requests_factory_created_idx').on(table.factoryId, table.createdAt),
  ],
);

export const specReviews = sqliteTable('spec_reviews', {
  id: text('id').primaryKey(),
  workItemId: text('work_item_id')
    .notNull()
    .references(() => workItems.id, { onDelete: 'cascade' }),
  runId: text('run_id').references(() => runs.id, { onDelete: 'set null' }),
  artifactId: text('artifact_id').references(() => artifacts.id, { onDelete: 'set null' }),
  status: text('status').notNull().default('PENDING'),
  requestedBy: text('requested_by').references(() => users.id, { onDelete: 'set null' }),
  resolvedBy: text('resolved_by').references(() => users.id, { onDelete: 'set null' }),
  comment: text('comment'),
  createdAt: text('created_at').notNull(),
  resolvedAt: text('resolved_at'),
});

export const questions = sqliteTable('questions', {
  id: text('id').primaryKey(),
  workItemId: text('work_item_id')
    .notNull()
    .references(() => workItems.id, { onDelete: 'cascade' }),
  runId: text('run_id').references(() => runs.id, { onDelete: 'set null' }),
  agentId: text('agent_id').references(() => agents.id, { onDelete: 'set null' }),
  question: text('question').notNull(),
  status: text('status').notNull().default('PENDING'),
  answer: text('answer'),
  answeredBy: text('answered_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull(),
  answeredAt: text('answered_at'),
});

export const attentionItems = sqliteTable(
  'attention_items',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workItemId: text('work_item_id')
      .notNull()
      .references(() => workItems.id, { onDelete: 'cascade' }),
    runId: text('run_id').references(() => runs.id, { onDelete: 'set null' }),
    kind: text('kind').notNull(),
    status: text('status').notNull().default('OPEN'),
    metadata: text('metadata').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
    resolvedAt: text('resolved_at'),
  },
  (table) => [
    index('attention_user_status_idx').on(table.userId, table.status),
    index('attention_user_created_idx').on(table.userId, table.createdAt, table.id),
  ],
);

export const automations = sqliteTable(
  'automations',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    provider: text('provider').notNull(),
    event: text('event').notNull(),
    filters: text('filters').notNull().default('{}'),
    prompt: text('prompt').notNull(),
    agentId: text('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    source: text('source').notNull().default('UI'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('automations_uid_idx').on(table.uid),
    uniqueIndex('automations_factory_name_idx').on(table.factoryId, table.name),
  ],
);

export const automationSchedules = sqliteTable(
  'automation_schedules',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    automationId: text('automation_id')
      .notNull()
      .references(() => automations.id, { onDelete: 'cascade' }),
    cron: text('cron').notNull(),
    nextRunAt: text('next_run_at').notNull(),
    lastRunAt: text('last_run_at'),
    paused: integer('paused', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('automation_schedules_automation_idx').on(table.automationId),
    index('automation_schedules_due_idx').on(table.nextRunAt),
  ],
);

export const webhookEndpoints = sqliteTable(
  'webhook_endpoints',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull(),
    authMode: text('auth_mode').notNull(),
    signatureScheme: text('signature_scheme'),
    secretName: text('secret_name'),
    deliveryIdHeader: text('delivery_id_header'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    source: text('source').notNull().default('UI'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('webhook_endpoints_uid_idx').on(table.uid),
    uniqueIndex('webhook_endpoints_factory_name_idx').on(table.factoryId, table.name),
    uniqueIndex('webhook_endpoints_provider_idx')
      .on(table.name)
      .where(
        sql`name in ('github','slack','linear','jira','gitlab','azure_devops','teams')`,
      ),
  ],
);

export const webhookDeliveries = sqliteTable(
  'webhook_deliveries',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    endpointId: text('endpoint_id')
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: 'cascade' }),
    deliveryId: text('delivery_id').notNull(),
    outcome: text('outcome').notNull(),
    payload: text('payload'),
    receivedAt: text('received_at').notNull(),
  },
  (table) => [
    uniqueIndex('webhook_deliveries_uid_idx').on(table.uid),
    // Only an accepted delivery claims its id; a rejected one must stay retryable.
    uniqueIndex('webhook_deliveries_accepted_idx')
      .on(table.endpointId, table.deliveryId)
      .where(sql`outcome = 'ACCEPTED'`),
    index('webhook_deliveries_recent_idx').on(table.endpointId, sql`received_at desc`),
  ],
);

export const outboxMessages = sqliteTable(
  'outbox_messages',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    workItemId: text('work_item_id')
      .notNull()
      .references(() => workItems.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    provider: text('provider').notNull(),
    body: text('body').notNull(),
    status: text('status').notNull(),
    error: text('error'),
    attemptedAt: text('attempted_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('outbox_messages_work_item_idx').on(table.workItemId, table.createdAt),
  ],
);

export const scorers = sqliteTable(
  'scorers',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    agentNames: text('agent_names').notNull().default('[]'),
    labels: text('labels').notNull().default('[]'),
    passingScore: real('passing_score').notNull(),
    samplingRate: integer('sampling_rate').notNull().default(10),
    model: text('model'),
    selfImprovement: integer('self_improvement', { mode: 'boolean' }).notNull().default(false),
    instructions: text('instructions').notNull().default(''),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    sourcePath: text('source_path'),
  },
  (table) => [
    uniqueIndex('scorers_uid_idx').on(table.uid),
    uniqueIndex('scorers_factory_name_idx').on(table.factoryId, table.name),
  ],
);

export const scorerResults = sqliteTable(
  'scorer_results',
  {
    id: text('id').primaryKey(),
    scorerId: text('scorer_id')
      .notNull()
      .references(() => scorers.id, { onDelete: 'cascade' }),
    runId: text('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    // No database enum: the valid values are the owning scorer's labels.
    classification: text('classification').notNull(),
    score: real('score').notNull(),
    passing: integer('passing', { mode: 'boolean' }).notNull(),
    reasoning: text('reasoning').notNull().default(''),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('scorer_results_scorer_run_idx').on(table.scorerId, table.runId),
    index('scorer_results_run_idx').on(table.runId),
  ],
);

export const benchmarks = sqliteTable(
  'benchmarks',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    agentId: text('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    sourcePath: text('source_path'),
  },
  (table) => [
    uniqueIndex('benchmarks_uid_idx').on(table.uid),
    uniqueIndex('benchmarks_factory_name_idx').on(table.factoryId, table.name),
  ],
);

export const benchmarkTasks = sqliteTable(
  'benchmark_tasks',
  {
    id: text('id').primaryKey(),
    benchmarkId: text('benchmark_id')
      .notNull()
      .references(() => benchmarks.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    prompt: text('prompt').notNull(),
    correctnessCriteria: text('correctness_criteria').notNull().default(''),
    sourceRunId: text('source_run_id').references(() => runs.id, { onDelete: 'set null' }),
  },
);

export const benchmarkRuns = sqliteTable(
  'benchmark_runs',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    benchmarkId: text('benchmark_id')
      .notNull()
      .references(() => benchmarks.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('QUEUED'),
    configurations: text('configurations').notNull().default('[]'),
    scorerIds: text('scorer_ids').notNull().default('[]'),
    repetitions: integer('repetitions').notNull().default(1),
    totalCostCents: integer('total_cost_cents').notNull().default(0),
    startedAt: text('started_at'),
    finishedAt: text('finished_at'),
    concurrency: integer('concurrency').notNull().default(1),
  },
  (table) => [
    uniqueIndex('benchmark_runs_uid_idx').on(table.uid),
    index('benchmark_runs_benchmark_idx').on(table.benchmarkId, table.startedAt),
  ],
);

export const benchmarkTrials = sqliteTable(
  'benchmark_trials',
  {
    id: text('id').primaryKey(),
    benchmarkRunId: text('benchmark_run_id')
      .notNull()
      .references(() => benchmarkRuns.id, { onDelete: 'cascade' }),
    taskId: text('task_id')
      .notNull()
      .references(() => benchmarkTasks.id, { onDelete: 'cascade' }),
    configuration: text('configuration').notNull().default('{}'),
    runId: text('run_id').references(() => runs.id, { onDelete: 'set null' }),
    status: text('status').notNull().default('PENDING'),
    score: real('score'),
    costCents: integer('cost_cents').notNull().default(0),
    // A live harness that is unavailable fails before any run row exists.
    error: text('error'),
  },
  (table) => [index('benchmark_trials_run_idx').on(table.benchmarkRunId, table.status)],
);

export const selfImprovementProposals = sqliteTable(
  'self_improvement_proposals',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('OPEN'),
    summary: text('summary').notNull(),
    analysisModel: text('analysis_model'),
    runId: text('run_id').references(() => runs.id, { onDelete: 'set null' }),
    pullRequestId: text('pull_request_id').references(() => pullRequests.id, {
      onDelete: 'set null',
    }),
    createdAt: text('created_at').notNull(),
    groupKey: text('group_key').notNull(),
  },
  (table) => [
    uniqueIndex('self_improvement_proposals_uid_idx').on(table.uid),
    uniqueIndex('self_improvement_proposals_group_idx')
      .on(table.factoryId, table.groupKey)
      .where(sql`status = 'OPEN'`),
  ],
);

export const metricsDaily = sqliteTable(
  'metrics_daily',
  {
    id: text('id').primaryKey(),
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    runs: integer('runs').notNull().default(0),
    runBreakdown: text('run_breakdown').notNull().default('{}'),
    prsOpened: integer('prs_opened').notNull().default(0),
    prsMerged: integer('prs_merged').notNull().default(0),
    autonomyMerged: integer('autonomy_merged').notNull().default(0),
    autonomyTotal: integer('autonomy_total').notNull().default(0),
    medianCycleMinutes: integer('median_cycle_minutes'),
    medianCostCents: integer('median_cost_cents'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [uniqueIndex('metrics_daily_factory_date_idx').on(table.factoryId, table.date)],
);
