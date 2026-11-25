import { and, eq } from 'drizzle-orm';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from '../db/client';
import { createSeededBranch } from './git';
import { materializeRepo } from './repo-materialize';
import {
  agentMcpServers,
  agents,
  conversations,
  environments,
  factories,
  factoryFiles,
  factoryMembers,
  integrations,
  mcpServers,
  pullRequests,
  repositories,
  secrets,
  teamMemberships,
  teams,
  users,
  webhookDeliveries,
  webhookEndpoints,
  workItems,
} from '../db/schema';
import type { ConversationRole, Role } from '../shared/types';
import { writeAudit } from './audit';
import { hashUserPassword } from './auth';
import { encryptSecret } from './crypto';
import {
  applyDefinitionTx,
  parseDefinitionTree,
  readDefinitionDir,
  writeDefinitionMirror,
} from './definitions';
import { newId, uuid } from './ids';
import { seedRuns } from './seed-runs';

export const demoTeamId = 'team_demo';
export const demoFactoryIds = {
  payments: 'fac_demo_payments',
  docs: 'fac_demo_docs',
  web: 'fac_demo_web',
} as const;

/** The transaction handle Drizzle hands to a `db.transaction` callback. */
type SeedTx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface SeedOptions {
  secretKey: Buffer;
  dataDir: string;
  now?: Date;
}

const fixturesDir = fileURLToPath(new URL('../../fixtures/definitions/', import.meta.url));
const repoFixturesDir = fileURLToPath(new URL('../../fixtures/repos/', import.meta.url));

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

const demoUsers: Array<{
  id: string;
  name: string;
  email: string;
  role: Role;
  color: string;
}> = [
  { id: 'usr_ada', name: 'Ada Lovelace', email: 'ada@acme.dev', role: 'ADMIN', color: '#5B4BF5' },
  { id: 'usr_lin', name: 'Lin Chen', email: 'lin@acme.dev', role: 'EDITOR', color: '#2563EB' },
  { id: 'usr_sam', name: 'Sam Rivera', email: 'sam@acme.dev', role: 'FACTORY_USER', color: '#DB2777' },
  { id: 'usr_vic', name: 'Vic Owen', email: 'vic@acme.dev', role: 'VIEWER', color: '#059669' },
];

const demoFactories = [
  {
    id: demoFactoryIds.payments,
    uid: 'demo-payments',
    name: 'Payments',
    alias: 'payments',
    description: 'Ship payments changes with reviewed pull requests.',
  },
  {
    id: demoFactoryIds.docs,
    uid: 'demo-docs',
    name: 'Docs',
    alias: 'docs',
    description: 'Review-only documentation changes.',
  },
  {
    id: demoFactoryIds.web,
    uid: 'demo-web',
    name: 'Web',
    alias: 'web',
    description: 'Product changes with local UI verification.',
  },
] as const;

type FactoryKey = keyof typeof demoFactoryIds;

const demoSecrets: Array<{ factory: FactoryKey; name: string; value: string; description: string }> = [
  {
    factory: 'payments',
    name: 'GITHUB_TOKEN',
    value: 'ghp_demo_payments_local_only',
    description: 'Demo GitHub token for the Payments implementer and reviewer.',
  },
  {
    factory: 'payments',
    name: 'SLACK_BOT_TOKEN',
    value: 'xoxb_demo_payments_local_only',
    description: 'Demo Slack token for the Payments foreman.',
  },
  {
    factory: 'payments',
    name: 'LINEAR_API_KEY',
    value: 'lin_api_demo_payments_local_only',
    description: 'Demo Linear key for the Payments foreman.',
  },
  {
    factory: 'docs',
    name: 'DOCS_DEPLOY_TOKEN',
    value: 'docs_demo_deploy_local_only',
    description: 'Demo deploy token for the Docs reviewer.',
  },
];

const demoMcpServers: Array<{
  factory: FactoryKey;
  name: string;
  transport: 'STDIO' | 'WARP';
  warpId?: string;
  command?: string;
  args?: string[];
  agents: string[];
}> = [
  {
    factory: 'payments',
    name: 'repo-tools',
    transport: 'STDIO',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', 'data/repos'],
    agents: ['implementer', 'reviewer'],
  },
  { factory: 'payments', name: 'linear', transport: 'WARP', warpId: 'linear', agents: ['foreman'] },
  {
    factory: 'web',
    name: 'repo-tools',
    transport: 'STDIO',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', 'data/repos'],
    agents: ['verifier'],
  },
];

const demoIntegrations: Array<{ factory: FactoryKey; provider: string }> = [
  { factory: 'payments', provider: 'GITHUB' },
  { factory: 'payments', provider: 'SLACK' },
  { factory: 'payments', provider: 'LINEAR' },
  { factory: 'docs', provider: 'GITHUB' },
  { factory: 'web', provider: 'GITHUB' },
  { factory: 'web', provider: 'SLACK' },
];

interface DemoMessage {
  role: ConversationRole;
  content: string;
  agent: string | null;
  metadata?: Record<string, unknown>;
}

interface DemoWorkItem {
  id: string;
  uid: string;
  factory: FactoryKey;
  title: string;
  prompt: string;
  stage: string;
  status: string;
  checkpoint: string;
  priority: string;
  requester: string | null;
  labels: string[];
  sourceType?: 'SCHEDULE';
  sourceRef?: Record<string, unknown>;
  complete?: boolean;
  messages: DemoMessage[];
}

const demoWorkItems: DemoWorkItem[] = [
  {
    id: 'wi_demo_1',
    uid: 'a1b2c3d4-0001-4000-8000-000000000001',
    factory: 'payments',
    title: 'Add idempotency keys to refunds',
    prompt: 'Make a retried refund request safe to replay.',
    stage: 'REVIEW',
    status: 'WAITING_ON_HUMAN',
    checkpoint: 'PR_REVIEW',
    priority: 'HIGH',
    requester: 'usr_sam',
    labels: ['backend', 'payments'],
    messages: [
      {
        role: 'USER',
        agent: null,
        content:
          'Add an idempotency key to the refund endpoint so a retried request cannot refund twice.',
      },
      {
        role: 'FOREMAN',
        agent: 'foreman',
        content: 'Triage is done and the implementation is ready for review. The pull request is open.',
      },
      {
        role: 'AGENT',
        agent: 'reviewer',
        content:
          'The key is stored and checked before the refund runs. One advisory finding: the replay window is not documented.',
        metadata: {
          findings: [{ severity: 'advisory', message: 'Document the idempotency replay window.' }],
        },
      },
    ],
  },
  {
    id: 'wi_demo_2',
    uid: 'a1b2c3d4-0002-4000-8000-000000000002',
    factory: 'payments',
    title: 'Fix timezone bug in invoice PDF',
    prompt: 'Invoices show the wrong date for tenants east of UTC.',
    stage: 'SPEC',
    status: 'WAITING_ON_HUMAN',
    checkpoint: 'SPEC_APPROVAL',
    priority: 'HIGH',
    requester: 'usr_ada',
    labels: ['bug', 'pdf'],
    messages: [
      {
        role: 'USER',
        agent: null,
        content: 'Invoice PDFs show the wrong date for tenants in UTC+13.',
      },
      {
        role: 'FOREMAN',
        agent: 'foreman',
        content: 'This spans two date-formatting paths, so a spec is required.',
      },
      {
        role: 'AGENT',
        agent: 'spec',
        content:
          '## Spec\n\n- Render invoice dates from the tenant timezone, not the server clock.\n- Add a test for a UTC+13 tenant crossing midnight.',
        metadata: { kind: 'spec' },
      },
    ],
  },
  {
    id: 'wi_demo_3',
    uid: 'a1b2c3d4-0003-4000-8000-000000000003',
    factory: 'payments',
    title: 'Add a Local development section to README',
    prompt: 'Document how to run the API and web app locally.',
    stage: 'COMPLETE',
    status: 'COMPLETE',
    checkpoint: 'NONE',
    priority: 'LOW',
    requester: 'usr_lin',
    labels: ['docs'],
    complete: true,
    messages: [
      {
        role: 'USER',
        agent: null,
        content: 'Add a Local development section to the README.',
      },
      { role: 'FOREMAN', agent: 'foreman', content: 'Docs-only change; review is complete.' },
      { role: 'SYSTEM', agent: null, content: 'Merged as PR #138.' },
    ],
  },
  {
    id: 'wi_demo_4',
    uid: 'a1b2c3d4-0004-4000-8000-000000000004',
    factory: 'payments',
    title: 'Investigate 500s on checkout',
    prompt: 'Checkout returns 500s for a few tenants since this morning.',
    stage: 'TRIAGE',
    status: 'BLOCKED',
    checkpoint: 'QUESTION',
    priority: 'URGENT',
    requester: 'usr_ada',
    labels: ['incident'],
    messages: [
      {
        role: 'USER',
        agent: null,
        content: 'Checkout returns 500s for a few tenants since this morning.',
      },
      {
        role: 'AGENT',
        agent: 'triage',
        content: 'The failing requests share a tenant id I cannot map from the logs alone.',
        metadata: {
          kind: 'question',
          question: 'Please share a failing request ID so I can identify the tenant.',
        },
      },
      { role: 'SYSTEM', agent: null, content: 'Waiting on a human answer.' },
    ],
  },
  {
    id: 'wi_demo_5',
    uid: 'a1b2c3d4-0005-4000-8000-000000000005',
    factory: 'payments',
    title: 'Rate-limit the public API',
    prompt: 'Protect the public API from bursts with a token bucket.',
    stage: 'IMPLEMENT',
    status: 'FAILED',
    checkpoint: 'NONE',
    priority: 'MEDIUM',
    requester: 'usr_sam',
    labels: ['api', 'reliability'],
    messages: [
      { role: 'USER', agent: null, content: 'Add rate limiting to the public API.' },
      { role: 'FOREMAN', agent: 'foreman', content: 'Implementation started.' },
      {
        role: 'SYSTEM',
        agent: null,
        content: 'Setup failed: npm ci exited with code 1. The work item is blocked.',
      },
    ],
  },
  {
    id: 'wi_demo_6',
    uid: 'a1b2c3d4-0006-4000-8000-000000000006',
    factory: 'web',
    title: 'Add dark mode to the web app',
    prompt: 'Let people switch the web app between light and dark themes.',
    stage: 'IMPLEMENT',
    status: 'ACTIVE',
    checkpoint: 'NONE',
    priority: 'MEDIUM',
    requester: 'usr_sam',
    labels: ['frontend'],
    messages: [
      { role: 'USER', agent: null, content: 'Add dark mode to the web app.' },
      {
        role: 'FOREMAN',
        agent: 'foreman',
        content: 'The spec was approved. Implementation is in progress.',
      },
      {
        role: 'AGENT',
        agent: 'implementer',
        content:
          'The theme provider and toggle are in place; the remaining work is the settings persistence test.',
      },
    ],
  },
  {
    id: 'wi_demo_7',
    uid: 'a1b2c3d4-0007-4000-8000-000000000007',
    factory: 'docs',
    title: 'Broken link in getting-started docs',
    prompt: 'The getting-started guide links to a page that no longer exists.',
    stage: 'COMPLETE',
    status: 'COMPLETE',
    checkpoint: 'NONE',
    priority: 'LOW',
    requester: 'usr_lin',
    labels: ['docs'],
    complete: true,
    messages: [
      {
        role: 'USER',
        agent: null,
        content: 'The getting-started guide has a broken link to the auth page.',
      },
      {
        role: 'AGENT',
        agent: 'reviewer',
        content: 'The link now points at the current guide. No code changes were needed.',
      },
      { role: 'SYSTEM', agent: null, content: 'Complete.' },
    ],
  },
  {
    id: 'wi_demo_8',
    uid: 'a1b2c3d4-0008-4000-8000-000000000008',
    factory: 'payments',
    title: 'Nightly dependency audit',
    prompt: 'Audit dependencies for advisories every night.',
    stage: 'COMPLETE',
    status: 'COMPLETE',
    checkpoint: 'NONE',
    priority: 'LOW',
    requester: null,
    labels: ['automation'],
    sourceType: 'SCHEDULE',
    sourceRef: { schedule: 'nightly' },
    complete: true,
    messages: [
      { role: 'SYSTEM', agent: null, content: 'Nightly dependency audit started.' },
      {
        role: 'AGENT',
        agent: 'triage',
        content: 'Two low-severity advisories and one patch update were found.',
      },
      { role: 'SYSTEM', agent: null, content: 'The report is attached to the run.' },
    ],
  },
];

/**
 * Inserts the demo team, returns its id.
 *
 * The insert is conflict-tolerant so the seed can run against a database that
 * already holds a team with the demo slug. When the row already exists the
 * stored id is reused so memberships keep pointing at a real team.
 */
function ensureTeam(tx: SeedTx, timestamp: string): string {
  const inserted = tx
    .insert(teams)
    .values({ id: demoTeamId, name: 'Acme', slug: 'acme', createdAt: timestamp })
    .onConflictDoNothing()
    .run();

  const row =
    tx.select().from(teams).where(eq(teams.id, demoTeamId)).get() ??
    tx.select().from(teams).where(eq(teams.slug, 'acme')).get();
  if (!row) throw new Error('unable to seed the demo team');

  if (inserted.changes > 0) {
    writeAudit(tx, {
      actorUserId: null,
      action: 'seed.team.created',
      subjectType: 'team',
      subjectId: row.id,
      detail: { name: row.name, slug: row.slug },
    });
  }
  return row.id;
}

/**
 * Inserts a demo user if the email is not taken yet, returns the user's id.
 *
 * The password hash is only computed when the row is actually created: hashing
 * is deliberately slow, and a repeated seed must not pay for it.
 */
function ensureUser(tx: SeedTx, user: (typeof demoUsers)[number], timestamp: string): string {
  const byEmail = tx.select().from(users).where(eq(users.email, user.email)).get();
  if (byEmail) return byEmail.id;

  const byId = tx.select().from(users).where(eq(users.id, user.id)).get();
  if (byId) {
    throw new Error(
      `the demo user id ${user.id} is already taken by ${byId.email} and cannot be seeded`,
    );
  }

  const inserted = tx
    .insert(users)
    .values({
      id: user.id,
      name: user.name,
      email: user.email,
      passwordHash: hashUserPassword('factory'),
      avatarColor: user.color,
      isAgent: false,
      createdAt: timestamp,
    })
    .run();

  const row = tx.select().from(users).where(eq(users.email, user.email)).get();
  if (!row) throw new Error(`unable to seed the demo user ${user.email}`);

  if (inserted.changes > 0) {
    writeAudit(tx, {
      actorUserId: null,
      action: 'seed.user.created',
      subjectType: 'user',
      subjectId: row.id,
      detail: { name: row.name, email: row.email },
    });
  }
  return row.id;
}

/**
 * Inserts a demo factory if it is not present yet, returns the factory id.
 *
 * The demo factory is identified by its fixed id *and* its uid, so the row is
 * looked up by either. A row that already holds one of those identifiers but
 * disagrees on the other (or belongs to another team) is a conflict and is
 * reported rather than silently reused: adopting it would either point the
 * memberships at the wrong factory or move a factory between teams.
 */
function ensureFactory(
  tx: SeedTx,
  factory: (typeof demoFactories)[number],
  teamId: string,
  timestamp: string,
): string {
  const inserted = tx
    .insert(factories)
    .values({
      id: factory.id,
      uid: factory.uid,
      teamId,
      name: factory.name,
      alias: factory.alias,
      description: factory.description,
      avatar: factory.alias,
      definitionMode: 'WARP',
      credentialStrategy: 'EXECUTOR',
      settings: JSON.stringify({ specApproval: 'required' }),
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    .onConflictDoNothing()
    .run();

  const byId = tx.select().from(factories).where(eq(factories.id, factory.id)).get();
  const byUid = tx.select().from(factories).where(eq(factories.uid, factory.uid)).get();
  if (byId && byId.uid !== factory.uid) {
    throw new Error(
      `the demo factory id ${factory.id} is already used by ${byId.uid} and cannot be seeded`,
    );
  }
  if (byUid && byUid.teamId !== teamId) {
    throw new Error(
      `the demo factory ${factory.uid} already belongs to another team and cannot be seeded`,
    );
  }

  const row = byId ?? byUid;
  if (!row) {
    const byAlias = tx
      .select()
      .from(factories)
      .where(and(eq(factories.teamId, teamId), eq(factories.alias, factory.alias)))
      .get();
    throw new Error(
      byAlias
        ? `the demo team already has a factory named ${byAlias.uid} with the alias ${factory.alias}`
        : `unable to seed the demo factory ${factory.uid}`,
    );
  }

  if (inserted.changes > 0) {
    writeAudit(tx, {
      actorUserId: null,
      action: 'seed.factory.created',
      subjectType: 'factory',
      subjectId: row.id,
      detail: { name: row.name, uid: row.uid },
    });
  }
  return row.id;
}

/**
 * Inserts a demo secret if the factory does not already hold a secret by that
 * name. The plaintext is encrypted before it touches the database and is never
 * written to an audit row.
 */
function ensureSecret(
  tx: SeedTx,
  teamId: string,
  factoryId: string,
  entry: (typeof demoSecrets)[number],
  key: Buffer,
  timestamp: string,
): void {
  const existing = tx
    .select()
    .from(secrets)
    .where(and(eq(secrets.factoryId, factoryId), eq(secrets.name, entry.name)))
    .get();
  if (existing) return;

  const encrypted = encryptSecret(entry.value, key);
  const id = newId.secret();
  tx.insert(secrets)
    .values({
      id,
      teamId,
      factoryId,
      name: entry.name,
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      tag: encrypted.tag,
      description: entry.description,
      createdBy: null,
      createdAt: timestamp,
    })
    .run();
  writeAudit(tx, {
    actorUserId: null,
    action: 'secret.created',
    subjectType: 'secret',
    subjectId: id,
    detail: { name: entry.name, scope: 'factory' },
  });
}

/** Applies a factory's definition tree when it has no agents yet. */
function applyFactoryDefinition(tx: SeedTx, factoryId: string, alias: string): void {
  const existing = tx.select().from(agents).where(eq(agents.factoryId, factoryId)).all();
  if (existing.length > 0) return;

  const files = readDefinitionDir(join(fixturesDir, alias));
  const parsed = parseDefinitionTree(files);
  if (!parsed.ok) {
    const summary = parsed.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ');
    throw new Error(`the ${alias} definition fixture is invalid: ${summary}`);
  }
  applyDefinitionTx(tx, factoryId, parsed.definition, null);
}

/**
 * A small delivery history so the endpoint page is not empty on a fresh demo.
 * The mix matters: a rejected delivery proves the log records failures too,
 * and only an accepted one may keep its payload.
 */
function seedWebhookDeliveries(tx: SeedTx, factoryId: string, now: Date): void {
  const endpoints = tx
    .select()
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.factoryId, factoryId))
    .all();
  if (endpoints.length === 0) return;

  const history: { outcome: 'ACCEPTED' | 'UNAUTHORIZED' | 'INVALID_JSON'; payload: string | null }[] =
    [
      { outcome: 'ACCEPTED', payload: JSON.stringify({ event: 'seeded.accepted', level: 'fatal' }) },
      { outcome: 'UNAUTHORIZED', payload: null },
      { outcome: 'INVALID_JSON', payload: null },
    ];

  for (const endpoint of endpoints) {
    const existing = tx
      .select({ id: webhookDeliveries.id })
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.endpointId, endpoint.id))
      .all();
    if (existing.length > 0) continue;

    history.forEach((entry, index) => {
      tx.insert(webhookDeliveries)
        .values({
          id: newId.webhookDelivery(),
          uid: uuid(),
          endpointId: endpoint.id,
          deliveryId: `${endpoint.uid}-seed-${index + 1}`,
          outcome: entry.outcome,
          payload: entry.payload,
          receivedAt: new Date(now.getTime() - (history.length - index) * 60_000).toISOString(),
        })
        .run();
    });
  }
}

function agentIdByName(tx: SeedTx, factoryId: string, name: string): string | null {
  return (
    tx
      .select()
      .from(agents)
      .where(and(eq(agents.factoryId, factoryId), eq(agents.name, name)))
      .get()?.id ?? null
  );
}

function ensureEnvironment(
  tx: SeedTx,
  factoryId: string,
  repositoryIds: string[],
): void {
  tx.insert(environments)
    .values({
      id: newId.environment(),
      factoryId,
      name: 'default',
      description: 'Default sandbox for this factory.',
      image: 'node:24-bookworm',
      repositories: JSON.stringify(repositoryIds),
      setupCommands: JSON.stringify(['npm ci']),
      envVars: JSON.stringify({ NODE_ENV: 'test' }),
    })
    .onConflictDoNothing()
    .run();
}

function ensureMcpServer(tx: SeedTx, factoryId: string, entry: (typeof demoMcpServers)[number]): void {
  tx.insert(mcpServers)
    .values({
      id: newId.mcpServer(),
      factoryId,
      name: entry.name,
      transport: entry.transport,
      warpId: entry.warpId ?? null,
      command: entry.command ?? null,
      args: JSON.stringify(entry.args ?? []),
      env: '{}',
      url: null,
      headers: '{}',
      enabled: true,
    })
    .onConflictDoNothing()
    .run();

  const server = tx
    .select()
    .from(mcpServers)
    .where(and(eq(mcpServers.factoryId, factoryId), eq(mcpServers.name, entry.name)))
    .get();
  if (!server) return;
  for (const agentName of entry.agents) {
    const agentId = agentIdByName(tx, factoryId, agentName);
    if (!agentId) continue;
    tx.insert(agentMcpServers)
      .values({ agentId, mcpServerId: server.id })
      .onConflictDoNothing()
      .run();
  }
}

function ensureIntegration(
  tx: SeedTx,
  factoryId: string,
  entry: (typeof demoIntegrations)[number],
  timestamp: string,
): void {
  tx.insert(integrations)
    .values({
      id: newId.integration(),
      factoryId,
      provider: entry.provider,
      status: 'SIMULATED',
      account: 'acme',
      config: JSON.stringify({ simulated: true }),
      permissions: JSON.stringify({ scopes: [] }),
      connectedAt: timestamp,
    })
    .onConflictDoNothing()
    .run();
}

/** Seeds the demo work items and returns each item's resolved requester id. */
function seedWorkItems(
  tx: SeedTx,
  now: Date,
  userIdByCanonical: Map<string, string>,
): Map<string, string | null> {
  const requesterByWorkItem = new Map<string, string | null>();
  demoWorkItems.forEach((item, index) => {
    if (tx.select().from(workItems).where(eq(workItems.uid, item.uid)).get()) return;

    const factoryId = demoFactoryIds[item.factory];
    // The requester is stored as the canonical demo id; a pre-existing user row
    // under a different id is reused, so resolve through the actual id map.
    const requesterUserId = item.requester ? userIdByCanonical.get(item.requester) ?? null : null;
    requesterByWorkItem.set(item.id, requesterUserId);
    const createdAt = new Date(now.getTime() - (20 - index) * DAY_MS).toISOString();
    const updatedAt = new Date(now.getTime() - index * HOUR_MS).toISOString();

    tx.insert(workItems)
      .values({
        id: item.id,
        uid: item.uid,
        factoryId,
        title: item.title,
        prompt: item.prompt,
        sourceType: item.sourceType ?? 'MANUAL',
        sourceRef: JSON.stringify(item.sourceRef ?? {}),
        stage: item.stage,
        status: item.status,
        checkpoint: item.checkpoint,
        priority: item.priority,
        requesterUserId,
        parentWorkItemId: null,
        labels: JSON.stringify(item.labels),
        revisionCount: 0,
        createdAt,
        updatedAt,
        completedAt: item.complete ? updatedAt : null,
        cancelledAt: null,
      })
      .run();

    writeAudit(tx, {
      actorUserId: requesterUserId,
      action: 'work_item.created',
      subjectType: 'work_item',
      subjectId: item.id,
      detail: { uid: item.uid, factoryId },
    });

    const count = item.messages.length;
    item.messages.forEach((message, position) => {
      const at = new Date(
        new Date(updatedAt).getTime() - (count - 1 - position) * 30 * MINUTE_MS,
      ).toISOString();
      tx.insert(conversations)
        .values({
          id: newId.conversation(),
          workItemId: item.id,
          runId: null,
          agentId: message.agent ? agentIdByName(tx, factoryId, message.agent) : null,
          role: message.role,
          content: message.content,
          metadata: JSON.stringify(message.metadata ?? {}),
          createdAt: at,
        })
        .run();
      writeAudit(tx, {
        actorUserId: message.role === 'USER' ? requesterUserId : null,
        action: 'work_item.message.created',
        subjectType: 'work_item',
        subjectId: item.id,
        detail: { role: message.role },
      });
    });
  });
  return requesterByWorkItem;
}

/**
 * Turns every seeded `repositories` row into a real Git repo under
 * `data/repos/<name>` (spec §10.4). Runs create a worktree from these, so a row
 * without a repo behind it fails every SPEC/IMPLEMENT/REVIEW run at workspace
 * setup. Best-effort like the definition mirror: a read-only data dir must not
 * fail an already-committed seed.
 */
function materializeSeededRepos(db: Db, dataDir: string): void {
  // One unusable repository must not stop the others from being materialised.
  for (const repo of db.select().from(repositories).all()) {
    const repoPath = repo.localPath ?? join(dataDir, 'repos', repo.name);
    try {
      materializeRepo({
        templateDir: join(repoFixturesDir, repo.name),
        repoPath,
        defaultBranch: repo.defaultBranch || 'main',
      });
      materializeSeededPrBranches(db, repo.id, repoPath, repo.defaultBranch || 'main');
    } catch (error) {
      console.warn(`seed: could not materialise repository ${repo.name}: ${(error as Error).message}`);
    }
  }
}

/**
 * Gives every still-open seeded PR a real branch, because the merge route runs
 * `git merge` against it. A seeded PR with no branch behind it is offered in
 * the UI but fails with a 500 the moment a human clicks merge.
 */
function materializeSeededPrBranches(
  db: Db,
  repositoryId: string,
  repoPath: string,
  defaultBranch: string,
): void {
  const open = db
    .select()
    .from(pullRequests)
    .where(and(eq(pullRequests.repositoryId, repositoryId), eq(pullRequests.status, 'OPEN')))
    .all();
  for (const pr of open) {
    createSeededBranch(repoPath, pr.branch, pr.baseBranch || defaultBranch, `feat: ${pr.title}`);
  }
}

/**
 * Seeds the demo team, users, factories, memberships, definition trees, and the
 * demo work-item history.
 *
 * The seed is idempotent for the rows it creates: a second run adds nothing and
 * re-audits nothing. The one exception is a demo run that is still in flight —
 * its timestamps are re-anchored to the new seed time so startup recovery never
 * fails it, and its run events are rebuilt, which is a mutation rather than a
 * create and therefore writes no audit row. Every row it *creates* is audited,
 * and the audit rows are written inside the same transaction as the rows they
 * describe. The definition mirror and the demo repositories on disk are written
 * after the transaction commits so a read-only filesystem can never roll back a
 * committed seed.
 */
export function seed(db: Db, options: SeedOptions): void {
  const now = options.now ?? new Date();
  const timestamp = now.toISOString();

  db.transaction((tx) => {
    const teamId = ensureTeam(tx, timestamp);

    const userIds = new Map<string, string>();
    // Canonical demo id (usr_ada) -> the id the row actually has, which may be a
    // pre-existing row reused by email. Work-item requesters reference the
    // canonical id and must be resolved through this map.
    const canonicalUserIds = new Map<string, string>();
    for (const user of demoUsers) {
      const userId = ensureUser(tx, user, timestamp);
      userIds.set(user.email, userId);
      canonicalUserIds.set(user.id, userId);

      const membership = tx
        .insert(teamMemberships)
        .values({ teamId, userId, role: user.role })
        .onConflictDoNothing()
        .run();
      if (membership.changes > 0) {
        writeAudit(tx, {
          actorUserId: null,
          action: 'seed.team_membership.created',
          subjectType: 'team_membership',
          subjectId: `${teamId}:${userId}`,
          detail: { teamId, userId, role: user.role },
        });
      }
    }

    const factoryIds = new Map<string, string>();
    for (const factory of demoFactories) {
      const factoryId = ensureFactory(tx, factory, teamId, timestamp);
      factoryIds.set(factory.alias, factoryId);

      for (const user of demoUsers) {
        const userId = userIds.get(user.email);
        if (!userId) throw new Error(`missing seeded user ${user.email}`);
        const member = tx
          .insert(factoryMembers)
          .values({ factoryId, userId, role: user.role })
          .onConflictDoNothing()
          .run();
        if (member.changes > 0) {
          writeAudit(tx, {
            actorUserId: null,
            action: 'seed.factory_member.created',
            subjectType: 'factory_member',
            subjectId: `${factoryId}:${userId}`,
            detail: { factoryId, userId, role: user.role },
          });
        }
      }
    }

    // The secrets exist before the definition trees are applied so the
    // `agent_secrets` attachments come from the tree in the same transaction.
    for (const entry of demoSecrets) {
      const factoryId = factoryIds.get(entry.factory);
      if (!factoryId) throw new Error(`missing seeded factory ${entry.factory}`);
      ensureSecret(tx, teamId, factoryId, entry, options.secretKey, timestamp);
    }

    for (const factory of demoFactories) {
      const factoryId = factoryIds.get(factory.alias);
      if (!factoryId) throw new Error(`missing seeded factory ${factory.alias}`);
      applyFactoryDefinition(tx, factoryId, factory.alias);
      seedWebhookDeliveries(tx, factoryId, now);
    }

    for (const repo of tx.select().from(repositories).all()) {
      const localPath = join(options.dataDir, 'repos', repo.name);
      const cloneUrl = `https://github.com/${repo.owner}/${repo.name}.git`;
      if (repo.localPath === localPath && repo.cloneUrl === cloneUrl) continue;
      tx.update(repositories)
        .set({ localPath, cloneUrl })
        .where(eq(repositories.id, repo.id))
        .run();
      writeAudit(tx, {
        actorUserId: null,
        action: 'repository.paths_set',
        subjectType: 'repository',
        subjectId: repo.id,
        detail: { name: repo.name, localPath, cloneUrl },
      });
    }

    for (const factory of demoFactories) {
      const factoryId = factoryIds.get(factory.alias);
      if (!factoryId) throw new Error(`missing seeded factory ${factory.alias}`);
      const repoIds = tx
        .select()
        .from(repositories)
        .where(eq(repositories.factoryId, factoryId))
        .all()
        .map((repo) => repo.id);
      ensureEnvironment(tx, factoryId, repoIds);
    }

    for (const entry of demoMcpServers) {
      const factoryId = factoryIds.get(entry.factory);
      if (!factoryId) throw new Error(`missing seeded factory ${entry.factory}`);
      ensureMcpServer(tx, factoryId, entry);
    }

    for (const entry of demoIntegrations) {
      const factoryId = factoryIds.get(entry.factory);
      if (!factoryId) throw new Error(`missing seeded factory ${entry.factory}`);
      ensureIntegration(tx, factoryId, entry, timestamp);
    }

    const requesterByWorkItem = seedWorkItems(tx, now, canonicalUserIds);
    seedRuns(tx, now, requesterByWorkItem);
  });

  materializeSeededRepos(db, options.dataDir);

  // The database is authoritative. A read-only or full disk must not turn a
  // committed seed into an error, so the mirror only warns on failure.
  try {
    for (const factory of demoFactories) {
      const files = db
        .select()
        .from(factoryFiles)
        .where(eq(factoryFiles.factoryId, factory.id))
        .all()
        .map((row) => ({ path: row.path, content: row.content }));
      if (!files.length) continue;
      writeDefinitionMirror(join(options.dataDir, 'definitions'), factory.uid, files);
    }
  } catch (error) {
    console.warn(`seed: could not write the definition mirror: ${(error as Error).message}`);
  }
}
