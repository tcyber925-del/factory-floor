import { and, eq, inArray } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from '../db/client';
import { createSeededBranch } from './git';
import { materializeRepo } from './repo-materialize';
import {
  agentMcpServers,
  agents,
  artifacts,
  auditLog,
  benchmarkRuns,
  benchmarkTasks,
  benchmarkTrials,
  benchmarks,
  conversations,
  environments,
  factories,
  factoryFiles,
  factoryMembers,
  integrations,
  mcpServers,
  pullRequests,
  repositories,
  runEvents,
  runs,
  scorerResults,
  scorers,
  secrets,
  selfImprovementProposals,
  teamMemberships,
  teams,
  users,
  webhookDeliveries,
  webhookEndpoints,
  workItems,
} from '../db/schema';
import type { ConversationRole, Role, RunStage } from '../shared/types';
import { writeAudit } from './audit';
import { hashUserPassword } from './auth';
import { encryptSecret } from './crypto';
import {
  applyDefinitionTx,
  parseDefinitionTree,
  readDefinitionDir,
  writeDefinitionMirror,
} from './definitions';
import { isPrefixedUlid, newId, uuid } from './ids';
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

/** Canonical demo identities; recovery must never promote these to real. */
const demoUserIds: readonly string[] = demoUsers.map((user) => user.id);

export function isDemoUserId(id: string): boolean {
  return demoUserIds.includes(id);
}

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
  if (byEmail) {
    // A row seeded before migration 0012 may still look real. Only mark a row
    // the seed can prove it owns: a canonical demo id, a `seed.user.created`
    // audit row, or a demo-email row whose id is a legacy non-ULID fixture.
    // A real operator may legitimately use a demo address; their 30-character
    // `usr_` ULID keeps the row real.
    const canonical = demoUsers.some((demo) => demo.id === byEmail.id);
    const audited = Boolean(
      tx
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.action, 'seed.user.created'),
            eq(auditLog.subjectType, 'user'),
            eq(auditLog.subjectId, byEmail.id),
          ),
        )
        .get(),
    );
    const legacyFixture = !isPrefixedUlid(byEmail.id, 'usr_');
    // `operator:mark-real` records a deliberate human recovery, and
    // `operator.user.protected_real` records that an already-real legacy row was
    // deliberately protected. Honour either marker for the legacy-id heuristic
    // so the next demo seed does not demote the row again; a canonical id or a
    // `seed.user.created` row is still a demo fixture.
    const markedReal = Boolean(
      tx
        .select()
        .from(auditLog)
        .where(
          and(
            inArray(auditLog.action, [
              'operator.user.marked_real',
              'operator.user.protected_real',
            ]),
            eq(auditLog.subjectType, 'user'),
            eq(auditLog.subjectId, byEmail.id),
          ),
        )
        .get(),
    );
    if (!byEmail.isSynthetic && (canonical || audited || (legacyFixture && !markedReal))) {
      tx.update(users).set({ isSynthetic: true }).where(eq(users.id, byEmail.id)).run();
      writeAudit(tx, {
        actorUserId: null,
        action: 'seed.user.marked_synthetic',
        subjectType: 'user',
        subjectId: byEmail.id,
        detail: { name: byEmail.name, email: byEmail.email },
      });
    }
    return byEmail.id;
  }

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
      isSynthetic: true,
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
 * The demo history attached to work items that have no Phase 2 PR of their own.
 * Each block covers fifteen consecutive days so the work item's earliest run
 * stays near its PRs and the dashboard's kickoff→merge cycle times are not
 * stretched across the whole ninety-day window. The blocks are staggered so
 * every demo factory has a full series inside the dashboard's default trailing
 * thirty days, while the earliest block still starts ninety days ago.
 */
interface HistoryBlock {
  workItemId: string;
  startDay: number;
  repository: string;
  stages: RunStage[];
  agents: string[];
}

const historyBlocks: HistoryBlock[] = [
  {
    workItemId: 'wi_demo_2',
    startDay: 90,
    repository: 'payments-api',
    stages: ['TRIAGE', 'SPEC', 'IMPLEMENT', 'REVIEW'],
    agents: ['triage', 'spec', 'implementer', 'reviewer'],
  },
  {
    workItemId: 'wi_demo_4',
    startDay: 75,
    repository: 'payments-api',
    stages: ['TRIAGE', 'IMPLEMENT', 'REVIEW'],
    agents: ['triage', 'implementer', 'reviewer'],
  },
  {
    workItemId: 'wi_demo_5',
    startDay: 60,
    repository: 'payments-api',
    stages: ['TRIAGE', 'IMPLEMENT', 'REVIEW'],
    agents: ['triage', 'implementer', 'reviewer'],
  },
  {
    workItemId: 'wi_demo_6',
    startDay: 25,
    repository: 'webapp',
    stages: ['IMPLEMENT', 'REVIEW', 'VERIFY'],
    agents: ['implementer', 'ux-reviewer', 'verifier'],
  },
  {
    workItemId: 'wi_demo_7',
    startDay: 30,
    repository: 'docs',
    stages: ['REVIEW'],
    agents: ['reviewer'],
  },
  {
    workItemId: 'wi_demo_8',
    startDay: 15,
    repository: 'payments-api',
    stages: ['TRIAGE', 'IMPLEMENT', 'REVIEW', 'VERIFY'],
    agents: ['triage', 'implementer', 'reviewer', 'verifier'],
  },
];

const historyDaySpan = 15;
const historyMarkerRunId = 'run_hist_2_090';
const historyModels = ['gpt-5', 'gpt-5-mini', 'claude-4.5-sonnet'] as const;

const historyPrTitles = [
  'Tighten refund replay window documentation',
  'Add tenant timezone fallback for invoice dates',
  'Cache repository lookups during intake',
  'Handle partial webhook payloads without a 500',
  'Reduce checkout bundle size',
  'Add a local development section to the README',
  'Guard against duplicate refund keys',
  'Correct invoice rounding for negative amounts',
  'Surface scheduler failures in diagnostics',
  'Add keyboard navigation to the settings panel',
  'Fix broken link in the getting-started guide',
  'Use the tenant timezone for report headers',
  'Retry transient provider timeouts',
  'Add dark-mode tokens to the checkout page',
  'Document the webhook retry policy',
  'Normalize currency codes before persisting',
  'Make the dependency audit report actionable',
  'Avoid layout shift on the mobile checkout form',
  'Cap concurrent workspace cleanups',
  'Show the current branch on the run page',
] as const;

const historyPrSizes = [
  { filesChanged: 1, additions: 16, deletions: 4 },
  { filesChanged: 8, additions: 110, deletions: 40 },
  { filesChanged: 18, additions: 400, deletions: 150 },
  { filesChanged: 40, additions: 1000, deletions: 200 },
] as const;

interface HistoryRun {
  id: string;
  workItemId: string;
  factoryId: string;
  stage: RunStage;
  status: 'SUCCEEDED' | 'FAILED';
  branch: string | null;
  queuedAt: string;
  finishedAt: string;
  costCents: number;
  error: string | null;
}

const qualityLabels = [
  { value: 'poor', description: 'Evidence is missing or failing.', score: 0 },
  { value: 'fair', description: 'Evidence is partial.', score: 0.4 },
  { value: 'good', description: 'Evidence is complete.', score: 0.7 },
  { value: 'excellent', description: 'Evidence is complete and clean.', score: 0.95 },
] as const;

const reviewLabels = [
  { value: 'weak', description: 'Review findings are not actionable.', score: 0 },
  { value: 'adequate', description: 'Review findings are partially actionable.', score: 0.5 },
  { value: 'strong', description: 'Review findings cite a file and line.', score: 0.8 },
  { value: 'exemplary', description: 'Review findings cite a file, line, and fix.', score: 1 },
] as const;

const benchmarkConfigurations = [
  { harness: 'demo', model: 'gpt-5', runner: 'linux-standard' },
  { harness: 'demo', model: 'gpt-5-mini', runner: 'linux-standard' },
  { harness: 'demo', model: 'claude-4.5-sonnet', runner: 'macos-arm' },
] as const;

const benchmarkTaskSpecs = [
  {
    id: 'bmt_seed_task_1',
    name: 'Refund replay safety',
    prompt: 'Add idempotency keys to the refund endpoint so a retried request cannot refund twice.',
    correctnessCriteria: 'A repeated refund request returns the original result and never creates a second refund.',
  },
  {
    id: 'bmt_seed_task_2',
    name: 'Invoice timezone',
    prompt: 'Render invoice dates from the tenant timezone rather than the server clock.',
    correctnessCriteria: 'A UTC+13 tenant sees the tenant-local date across midnight and a regression test covers it.',
  },
] as const;

function historyTimestamp(now: Date, daysAgo: number, hour: number): string {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysAgo, hour, 0, 0, 0),
  ).toISOString();
}

function addMinutes(value: string, minutes: number): string {
  return new Date(new Date(value).getTime() + minutes * MINUTE_MS).toISOString();
}

function addHours(value: string, hours: number): string {
  return new Date(new Date(value).getTime() + hours * HOUR_MS).toISOString();
}

function historyStageFor(block: HistoryBlock, day: number, offset: number): RunStage {
  if (block.workItemId === 'wi_demo_8' && day === 5) return 'VERIFY';
  if (block.workItemId === 'wi_demo_8' && day === 2) return 'REVIEW';
  return block.stages[offset % block.stages.length] ?? block.stages[0] ?? 'REVIEW';
}

function historyAgentFor(block: HistoryBlock, day: number, offset: number, stage: RunStage): string {
  if (block.workItemId === 'wi_demo_8' && day === 5) return 'verifier';
  if (block.workItemId === 'wi_demo_8' && day === 2) return 'reviewer';
  if (stage === 'VERIFY' && block.agents.includes('verifier')) return 'verifier';
  return block.agents[offset % block.agents.length] ?? block.agents[0] ?? 'reviewer';
}

function historyStatusFor(block: HistoryBlock, day: number, offset: number): 'SUCCEEDED' | 'FAILED' {
  if (block.workItemId === 'wi_demo_8' && day === 5) return 'SUCCEEDED';
  if (block.workItemId === 'wi_demo_8' && day === 2) return 'FAILED';
  return offset % 5 === 0 ? 'FAILED' : 'SUCCEEDED';
}

function historyBranchFor(workItemId: string, day: number, stage: RunStage): string | null {
  if (stage === 'TRIAGE' || stage === 'SPEC') return null;
  return `factory/history-${workItemId.replace('wi_demo_', 'wi')}-${day}`;
}

function insertHistoryRunEvents(
  tx: SeedTx,
  input: {
    runId: string;
    stage: RunStage;
    status: 'SUCCEEDED' | 'FAILED';
    queuedAt: string;
    startedAt: string;
    finishedAt: string;
    error: string | null;
  },
): void {
  const rows: { type: string; title: string; detail: string; at: string }[] = [
    {
      type: 'created',
      title: `Run queued for ${input.stage}`,
      detail: '',
      at: input.queuedAt,
    },
    {
      type: 'run.started',
      title: 'Agent picked up the run',
      detail: '',
      at: input.startedAt,
    },
  ];
  if (input.status === 'SUCCEEDED') {
    rows.push({
      type: 'run.finished',
      title: 'Run finished',
      detail: 'Status: SUCCEEDED',
      at: input.finishedAt,
    });
  } else {
    rows.push({
      type: 'error',
      title: 'Run failed',
      detail: input.error ?? 'The harness reported an error.',
      at: input.finishedAt,
    });
  }
  rows.forEach((row, index) => {
    tx.insert(runEvents)
      .values({
        id: newId.runEvent(),
        runId: input.runId,
        seq: index + 1,
        type: row.type,
        title: row.title,
        detail: row.detail,
        payload: '{}',
        createdAt: row.at,
      })
      .run();
  });
}

function insertHistoryRun(
  tx: SeedTx,
  input: {
    workItem: typeof workItems.$inferSelect;
    day: number;
    stage: RunStage;
    agentName: string;
    status: 'SUCCEEDED' | 'FAILED';
    offset: number;
    now: Date;
  },
): HistoryRun {
  const agentId = agentIdByName(tx, input.workItem.factoryId, input.agentName);
  if (!agentId) {
    throw new Error(
      `seed: no agent named ${input.agentName} in ${input.workItem.factoryId} for history`,
    );
  }
  const id = `run_hist_${input.workItem.id.replace('wi_demo_', '')}_${String(input.day).padStart(3, '0')}`;
  const branch = historyBranchFor(input.workItem.id, input.day, input.stage);
  // Day zero exists so the last thirty calendar days always include a seeded
  // run even when the seed runs before the demo's own timestamps roll over.
  const queuedAt = input.day === 0 ? input.now.toISOString() : historyTimestamp(input.now, input.day, 9);
  const startedAt = input.day === 0 ? queuedAt : addMinutes(queuedAt, 2);
  const finishedAt =
    input.day === 0 ? queuedAt : addMinutes(queuedAt, input.status === 'FAILED' ? 18 : 32);
  const model = historyModels[input.offset % historyModels.length] ?? 'gpt-5';
  const error =
    input.status === 'FAILED' ? 'tests failed: 2 assertions did not pass' : null;
  const inputTokens = 1800 + ((input.offset * 137) % 5000);
  const outputTokens = 450 + ((input.offset * 71) % 1800);
  const costCents = 2 + (input.offset % 18);

  tx.insert(runs)
    .values({
      id,
      uid: uuid(),
      factoryId: input.workItem.factoryId,
      workItemId: input.workItem.id,
      parentRunId: null,
      agentId,
      title: `${input.workItem.title} — ${input.stage.toLowerCase()}`,
      prompt: input.workItem.prompt,
      stage: input.stage,
      status: input.status,
      source: input.stage === 'VERIFY' ? 'VERIFY' : 'MANUAL',
      createdByUserId: input.workItem.requesterUserId,
      harness: 'demo',
      model,
      workerHost: null,
      branch,
      baseBranch: branch ? 'main' : null,
      commitSha: input.status === 'SUCCEEDED' && branch ? '0'.repeat(40) : null,
      pullRequestId: null,
      inputTokens,
      outputTokens,
      costCents,
      error,
      queuedAt,
      cancelRequested: false,
      timeoutAt: null,
      startedAt,
      finishedAt,
      metadata: JSON.stringify({ seeded: true, history: true }),
      createdAt: queuedAt,
      updatedAt: finishedAt,
    })
    .run();

  writeAudit(tx, {
    actorUserId: input.workItem.requesterUserId,
    action: 'run.created',
    subjectType: 'run',
    subjectId: id,
    detail: { seeded: true, history: true, stage: input.stage, status: input.status },
  });
  insertHistoryRunEvents(tx, {
    runId: id,
    stage: input.stage,
    status: input.status,
    queuedAt,
    startedAt,
    finishedAt,
    error,
  });

  return {
    id,
    workItemId: input.workItem.id,
    factoryId: input.workItem.factoryId,
    stage: input.stage,
    status: input.status,
    branch,
    queuedAt,
    finishedAt,
    costCents,
    error,
  };
}

function insertHistoryArtifact(
  tx: SeedTx,
  input: {
    runId: string;
    workItemId: string;
    kind: string;
    name: string;
    content: string;
    mime: string;
    createdAt: string;
  },
): void {
  const id = newId.artifact();
  tx.insert(artifacts)
    .values({
      id,
      uid: uuid(),
      runId: input.runId,
      workItemId: input.workItemId,
      kind: input.kind,
      name: input.name,
      path: null,
      content: input.content,
      mime: input.mime,
      sha256: createHash('sha256').update(input.content).digest('hex'),
      createdAt: input.createdAt,
    })
    .run();
  writeAudit(tx, {
    actorUserId: null,
    action: 'artifact.created',
    subjectType: 'artifact',
    subjectId: id,
    detail: { seeded: true, kind: input.kind, name: input.name, runId: input.runId },
  });
}

function insertHistoryPullRequest(
  tx: SeedTx,
  input: {
    id: string;
    factoryId: string;
    workItemId: string;
    runId: string;
    repositoryId: string;
    number: number;
    title: string;
    branch: string;
    status: 'OPEN' | 'MERGED' | 'CLOSED';
    authorType: 'AGENT' | 'HUMAN';
    humanPushCount: number;
    filesChanged: number;
    additions: number;
    deletions: number;
    createdAt: string;
    firstReviewAt: string | null;
    mergedAt: string | null;
    closedAt: string | null;
  },
): void {
  tx.insert(pullRequests)
    .values({
      id: input.id,
      uid: uuid(),
      factoryId: input.factoryId,
      workItemId: input.workItemId,
      runId: input.runId,
      repositoryId: input.repositoryId,
      number: input.number,
      title: input.title,
      body: '',
      branch: input.branch,
      baseBranch: 'main',
      status: input.status,
      authorType: input.authorType,
      url: null,
      diff: '',
      additions: input.additions,
      deletions: input.deletions,
      filesChanged: input.filesChanged,
      checks: '[]',
      humanPushCount: input.humanPushCount,
      createdAt: input.createdAt,
      firstReviewAt: input.firstReviewAt,
      mergedAt: input.mergedAt,
      closedAt: input.closedAt,
    })
    .run();

  writeAudit(tx, {
    actorUserId: null,
    action: 'pull_request.opened',
    subjectType: 'pull_request',
    subjectId: input.id,
    detail: { seeded: true, history: true, workItemId: input.workItemId },
  });
  if (input.status !== 'OPEN') {
    writeAudit(tx, {
      actorUserId: null,
      action: 'pull_request.status_changed',
      subjectType: 'pull_request',
      subjectId: input.id,
      detail: { from: 'OPEN', to: input.status, seeded: true, history: true },
    });
  }

  tx.update(runs).set({ pullRequestId: input.id }).where(eq(runs.id, input.runId)).run();
  writeAudit(tx, {
    actorUserId: null,
    action: 'run.pull_request_linked',
    subjectType: 'run',
    subjectId: input.runId,
    detail: { pullRequestId: input.id, seeded: true },
  });
}

function insertSeedScorerResult(
  tx: SeedTx,
  input: {
    scorerId: string;
    runId: string;
    classification: string;
    score: number;
    passing: boolean;
    reasoning: string;
    createdAt: string;
  },
): void {
  tx.insert(scorerResults)
    .values({
      id: newId.scorerResult(),
      scorerId: input.scorerId,
      runId: input.runId,
      classification: input.classification,
      score: input.score,
      passing: input.passing,
      reasoning: input.reasoning,
      createdAt: input.createdAt,
    })
    .onConflictDoNothing()
    .run();
}

/**
 * Seeds ninety days of measurement history: runs, PRs, scorer results, a
 * benchmark suite, and an open self-improvement proposal. Rows are written
 * directly rather than through the worker or `launchBenchmark`, so a fresh
 * install has charts to show without executing a single harness.
 */
function seedMeasurementHistory(tx: SeedTx, now: Date): void {
  const marker = tx.select({ id: runs.id }).from(runs).where(eq(runs.id, historyMarkerRunId)).get();
  if (marker) return;

  const workItemsById = new Map(
    tx.select().from(workItems).all().map((row) => [row.id, row] as const),
  );
  const repositoryByKey = new Map(
    tx
      .select()
      .from(repositories)
      .all()
      .map((row) => [`${row.factoryId}:${row.name}`, row] as const),
  );

  const historyRuns: HistoryRun[] = [];
  const runByWorkItemDay = new Map<string, HistoryRun>();

  for (const block of historyBlocks) {
    const workItem = workItemsById.get(block.workItemId);
    if (!workItem) continue;
    for (let offset = 0; offset < historyDaySpan; offset += 1) {
      const day = block.startDay - offset;
      const stage = historyStageFor(block, day, offset);
      const agentName = historyAgentFor(block, day, offset, stage);
      const status = historyStatusFor(block, day, offset);
      const run = insertHistoryRun(tx, { workItem, day, stage, agentName, status, offset, now });
      historyRuns.push(run);
      runByWorkItemDay.set(`${block.workItemId}:${day}`, run);
    }
  }

  const todayWorkItem = workItemsById.get('wi_demo_8');
  if (todayWorkItem) {
    const run = insertHistoryRun(tx, {
      workItem: todayWorkItem,
      day: 0,
      stage: 'TRIAGE',
      agentName: 'triage',
      status: 'SUCCEEDED',
      offset: 0,
      now,
    });
    historyRuns.push(run);
    runByWorkItemDay.set('wi_demo_8:0', run);
  }

  let prNumber = 200;
  for (const [blockIndex, block] of historyBlocks.entries()) {
    const workItem = workItemsById.get(block.workItemId);
    if (!workItem) continue;
    const repository = repositoryByKey.get(`${workItem.factoryId}:${block.repository}`);
    if (!repository) continue;

    for (let index = 0; index < 3; index += 1) {
      const day = block.startDay - 2 - index * 4;
      const run = runByWorkItemDay.get(`${block.workItemId}:${day}`);
      if (!run) continue;

      const status: 'OPEN' | 'MERGED' | 'CLOSED' =
        (blockIndex === 0 && index === 2) || (blockIndex === 4 && index === 2)
          ? 'OPEN'
          : blockIndex === 1 && index === 2
            ? 'CLOSED'
            : 'MERGED';
      const humanPushCount = index === 1 ? 1 + (blockIndex % 2) : 0;
      const size = historyPrSizes[(blockIndex * 3 + index) % historyPrSizes.length] ?? historyPrSizes[0];
      const createdAt = addMinutes(run.finishedAt, 10);
      const firstReviewAt =
        status === 'MERGED'
          ? addHours(createdAt, 2 + index)
          : status === 'OPEN' && index === 0
            ? addHours(createdAt, 3)
            : null;
      const mergedAt =
        status === 'MERGED' && firstReviewAt ? addHours(firstReviewAt, 6 + index * 2) : null;
      const closedAt = status === 'CLOSED' ? addHours(createdAt, 24) : null;
      const branch = run.branch ?? `factory/history-${block.workItemId.replace('wi_demo_', 'wi')}-${day}`;

      insertHistoryPullRequest(tx, {
        id: `pr_hist_${blockIndex}_${index}`,
        factoryId: workItem.factoryId,
        workItemId: workItem.id,
        runId: run.id,
        repositoryId: repository.id,
        number: prNumber,
        title: historyPrTitles[(blockIndex * 3 + index) % historyPrTitles.length] ?? 'History pull request',
        branch,
        status,
        authorType: humanPushCount > 0 ? 'HUMAN' : 'AGENT',
        humanPushCount,
        filesChanged: size.filesChanged,
        additions: size.additions,
        deletions: size.deletions,
        createdAt,
        firstReviewAt,
        mergedAt,
        closedAt,
      });
      prNumber += 1;
    }
  }

  // A local verification run with screenshot evidence, linked to the PR whose
  // run produced it. Artifacts point at the run; the PR points at the same run.
  const verificationRun = runByWorkItemDay.get('wi_demo_8:5');
  const verificationWorkItem = workItemsById.get('wi_demo_8');
  const verificationRepository = verificationWorkItem
    ? repositoryByKey.get(`${verificationWorkItem.factoryId}:payments-api`)
    : undefined;
  if (verificationRun && verificationWorkItem && verificationRepository) {
    insertHistoryArtifact(tx, {
      runId: verificationRun.id,
      workItemId: verificationWorkItem.id,
      kind: 'SCREENSHOT',
      name: 'checkout-mobile.png',
      content: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      mime: 'image/png',
      createdAt: addMinutes(verificationRun.finishedAt, 2),
    });
    insertHistoryArtifact(tx, {
      runId: verificationRun.id,
      workItemId: verificationWorkItem.id,
      kind: 'TEST_OUTPUT',
      name: 'verification.txt',
      content: 'PASS checkout layout at 390x844\nTests: 1 passed, 1 total',
      mime: 'text/plain',
      createdAt: addMinutes(verificationRun.finishedAt, 1),
    });
    const createdAt = addMinutes(verificationRun.finishedAt, 10);
    const firstReviewAt = addHours(createdAt, 2);
    insertHistoryPullRequest(tx, {
      id: 'pr_seed_verification',
      factoryId: verificationWorkItem.factoryId,
      workItemId: verificationWorkItem.id,
      runId: verificationRun.id,
      repositoryId: verificationRepository.id,
      number: prNumber,
      title: 'Verify checkout layout on small screens',
      branch: verificationRun.branch ?? 'factory/history-verification',
      status: 'MERGED',
      authorType: 'AGENT',
      humanPushCount: 0,
      filesChanged: 2,
      additions: 42,
      deletions: 8,
      createdAt,
      firstReviewAt,
      mergedAt: addHours(firstReviewAt, 6),
      closedAt: null,
    });
    prNumber += 1;
  }

  // One open self-improvement proposal backed by a failing review run and a PR.
  const proposalRun = runByWorkItemDay.get('wi_demo_8:2');
  const proposalWorkItem = workItemsById.get('wi_demo_8');
  const proposalRepository = proposalWorkItem
    ? repositoryByKey.get(`${proposalWorkItem.factoryId}:payments-api`)
    : undefined;
  let proposalPrId: string | null = null;
  if (proposalRun && proposalWorkItem && proposalRepository) {
    proposalPrId = 'pr_seed_proposal';
    const createdAt = addMinutes(proposalRun.finishedAt, 60);
    insertHistoryPullRequest(tx, {
      id: proposalPrId,
      factoryId: proposalWorkItem.factoryId,
      workItemId: proposalWorkItem.id,
      runId: proposalRun.id,
      repositoryId: proposalRepository.id,
      number: prNumber,
      title: 'Self-improvement: require a file-and-line finding in review',
      branch: 'self-improvement/reviewer-scope',
      status: 'OPEN',
      authorType: 'AGENT',
      humanPushCount: 0,
      filesChanged: 1,
      additions: 9,
      deletions: 2,
      createdAt,
      firstReviewAt: null,
      mergedAt: null,
      closedAt: null,
    });
    prNumber += 1;

    const proposalId = 'sip_seed_reviewer_scope';
    tx.insert(selfImprovementProposals)
      .values({
        id: proposalId,
        uid: uuid(),
        factoryId: proposalWorkItem.factoryId,
        status: 'OPEN',
        summary:
          'Add an explicit file-and-line requirement to the reviewer prompt: repeated review failures produced findings without a file or line.',
        analysisModel: 'auto',
        runId: proposalRun.id,
        pullRequestId: proposalPrId,
        createdAt: addMinutes(createdAt, 1),
        groupKey: 'reviewer:no-file-and-line',
      })
      .run();
    writeAudit(tx, {
      actorUserId: null,
      action: 'self_improvement_proposal.created',
      subjectType: 'self_improvement_proposal',
      subjectId: proposalId,
      detail: { seeded: true, runId: proposalRun.id, pullRequestId: proposalPrId },
    });
  }

  // Two scorers give the dashboard cards and the benchmark grids real labels.
  const qualityScorerId = 'sc_seed_quality';
  const reviewScorerId = 'sc_seed_review';
  const paymentsId = demoFactoryIds.payments;
  tx.insert(scorers)
    .values([
      {
        id: qualityScorerId,
        uid: uuid(),
        factoryId: paymentsId,
        name: 'Implementation quality',
        description: 'Grades implementation evidence: tests, review findings, and diff scope.',
        agentNames: JSON.stringify([]),
        labels: JSON.stringify(qualityLabels),
        passingScore: 0.6,
        samplingRate: 0,
        model: null,
        selfImprovement: true,
        instructions: 'Use the test output, review report, and diff as evidence.',
        enabled: true,
        sourcePath: null,
      },
      {
        id: reviewScorerId,
        uid: uuid(),
        factoryId: paymentsId,
        name: 'Review thoroughness',
        description: 'Grades whether review findings are actionable.',
        agentNames: JSON.stringify(['reviewer', 'ux-reviewer', 'verifier']),
        labels: JSON.stringify(reviewLabels),
        passingScore: 0.6,
        samplingRate: 0,
        model: null,
        selfImprovement: true,
        instructions: 'A finding must cite a file and line to be actionable.',
        enabled: true,
        sourcePath: null,
      },
    ])
    .run();
  for (const scorerId of [qualityScorerId, reviewScorerId]) {
    writeAudit(tx, {
      actorUserId: null,
      action: 'scorer.created',
      subjectType: 'scorer',
      subjectId: scorerId,
      detail: { seeded: true },
    });
  }

  // Benchmark suite: two completed runs, three configurations, two tasks.
  const benchmarkId = 'bm_seed_harness';
  tx.insert(benchmarks)
    .values({
      id: benchmarkId,
      uid: uuid(),
      factoryId: paymentsId,
      name: 'Implementer harness comparison',
      description: 'Compares the demo implementer across model and runner configurations.',
      agentId: agentIdByName(tx, paymentsId, 'implementer'),
      sourcePath: null,
    })
    .run();
  tx.insert(benchmarkTasks)
    .values(
      benchmarkTaskSpecs.map((task) => ({
        id: task.id,
        benchmarkId,
        name: task.name,
        prompt: task.prompt,
        correctnessCriteria: task.correctnessCriteria,
        sourceRunId: null,
      })),
    )
    .run();
  writeAudit(tx, {
    actorUserId: null,
    action: 'benchmark.created',
    subjectType: 'benchmark',
    subjectId: benchmarkId,
    detail: { seeded: true, tasks: benchmarkTaskSpecs.length },
  });

  const benchmarkWorkItem = workItemsById.get('wi_demo_5');
  for (let benchmarkIndex = 0; benchmarkIndex < 2; benchmarkIndex += 1) {
    const benchmarkRunId = `bmr_seed_${benchmarkIndex + 1}`;
    const trialCount = benchmarkTaskSpecs.length * benchmarkConfigurations.length;
    const trialCosts = Array.from({ length: trialCount }, (_, index) => 4 + ((benchmarkIndex * 7 + index) % 9));
    const totalCostCents = trialCosts.reduce((sum, value) => sum + value, 0);
    const startedAt = historyTimestamp(now, 50 - benchmarkIndex * 15, 10);
    const finishedAt = addHours(startedAt, 2);

    tx.insert(benchmarkRuns)
      .values({
        id: benchmarkRunId,
        uid: uuid(),
        benchmarkId,
        status: 'SUCCEEDED',
        configurations: JSON.stringify(benchmarkConfigurations),
        scorerIds: JSON.stringify([qualityScorerId, reviewScorerId]),
        repetitions: 1,
        totalCostCents,
        startedAt,
        finishedAt,
        concurrency: 1,
      })
      .run();
    writeAudit(tx, {
      actorUserId: null,
      action: 'benchmark_run.created',
      subjectType: 'benchmark_run',
      subjectId: benchmarkRunId,
      detail: { seeded: true, benchmarkId, status: 'SUCCEEDED' },
    });

    let trialIndex = 0;
    for (const [taskIndex, task] of benchmarkTaskSpecs.entries()) {
      for (const [configIndex, config] of benchmarkConfigurations.entries()) {
        if (!benchmarkWorkItem) continue;
        const agentId = agentIdByName(tx, paymentsId, 'implementer');
        if (!agentId) throw new Error('seed: no implementer for benchmark trials');
        const trialId = `bmtl_seed_${benchmarkIndex + 1}_${trialIndex}`;
        const runId = `run_bench_${benchmarkIndex + 1}_${trialIndex}`;
        const queuedAt = historyTimestamp(now, 50 - benchmarkIndex * 15, 10 + trialIndex);
        const runStartedAt = addMinutes(queuedAt, 2);
        const runFinishedAt = addMinutes(queuedAt, 28);
        const score = Number((0.55 + (taskIndex * 3 + configIndex) * 0.05 + benchmarkIndex * 0.02).toFixed(2));
        const costCents = trialCosts[trialIndex] ?? 4;
        const branch = `factory/benchmark-${benchmarkIndex + 1}-${trialIndex}`;

        tx.insert(runs)
          .values({
            id: runId,
            uid: uuid(),
            factoryId: paymentsId,
            workItemId: benchmarkWorkItem.id,
            parentRunId: null,
            agentId,
            title: `Benchmark: ${task.name} (${config.model})`,
            prompt: task.prompt,
            stage: 'IMPLEMENT',
            status: 'SUCCEEDED',
            source: 'MANUAL',
            createdByUserId: benchmarkWorkItem.requesterUserId,
            harness: config.harness,
            model: config.model,
            workerHost: null,
            branch,
            baseBranch: 'main',
            commitSha: '0'.repeat(40),
            pullRequestId: null,
            inputTokens: 2200 + trialIndex * 311,
            outputTokens: 620 + trialIndex * 97,
            costCents,
            error: null,
            queuedAt,
            cancelRequested: false,
            timeoutAt: null,
            startedAt: runStartedAt,
            finishedAt: runFinishedAt,
            metadata: JSON.stringify({ seeded: true, benchmarkRunId, trialId }),
            createdAt: queuedAt,
            updatedAt: runFinishedAt,
          })
          .run();
        writeAudit(tx, {
          actorUserId: benchmarkWorkItem.requesterUserId,
          action: 'run.created',
          subjectType: 'run',
          subjectId: runId,
          detail: { seeded: true, benchmarkRunId, trialId },
        });
        insertHistoryRunEvents(tx, {
          runId,
          stage: 'IMPLEMENT',
          status: 'SUCCEEDED',
          queuedAt,
          startedAt: runStartedAt,
          finishedAt: runFinishedAt,
          error: null,
        });

        tx.insert(benchmarkTrials)
          .values({
            id: trialId,
            benchmarkRunId,
            taskId: task.id,
            configuration: JSON.stringify(config),
            runId,
            status: 'SUCCEEDED',
            score,
            costCents,
            error: null,
          })
          .run();
        writeAudit(tx, {
          actorUserId: null,
          action: 'benchmark_trial.created',
          subjectType: 'benchmark_trial',
          subjectId: trialId,
          detail: { seeded: true, benchmarkRunId, runId, score },
        });

        trialIndex += 1;
      }
    }
  }

  // Twenty history runs carry scorer results. Benchmark trials are excluded
  // from the dashboard's scorer cards, so their verdicts would not appear there.
  const scoredRuns: HistoryRun[] = [];
  const addScoredRun = (run: HistoryRun | undefined): void => {
    if (run && scoredRuns.length < 20 && !scoredRuns.includes(run)) scoredRuns.push(run);
  };
  addScoredRun(runByWorkItemDay.get('wi_demo_8:2'));
  for (const offset of [2, 6, 10, 0, 4, 8, 12, 1, 3, 5]) {
    for (const block of historyBlocks) {
      addScoredRun(runByWorkItemDay.get(`${block.workItemId}:${block.startDay - offset}`));
    }
    if (scoredRuns.length >= 20) break;
  }
  for (const run of historyRuns) {
    if (scoredRuns.length >= 20) break;
    addScoredRun(run);
  }
  let resultCount = 0;
  scoredRuns.forEach((run, index) => {
    const createdAt = addMinutes(run.finishedAt, 1);
    const quality =
      run.status === 'FAILED'
        ? index % 2 === 0
          ? { classification: 'poor', score: 0 }
          : { classification: 'fair', score: 0.4 }
        : index % 3 === 0
          ? { classification: 'excellent', score: 0.95 }
          : { classification: 'good', score: 0.7 };
    insertSeedScorerResult(tx, {
      scorerId: qualityScorerId,
      runId: run.id,
      classification: quality.classification,
      score: quality.score,
      passing: quality.score >= 0.6,
      reasoning:
        run.status === 'FAILED'
          ? `Run ended FAILED: ${run.error ?? 'the harness reported an error'}; no passing test output; the diff spans ${6 + (index % 12)} files.`
          : `Completed run: test output present and passing; diff is scoped to ${1 + (index % 6)} files; review findings cite a file and line.`,
      createdAt,
    });
    resultCount += 1;

    if (run.stage === 'REVIEW' || run.stage === 'VERIFY') {
      const review =
        run.status === 'FAILED'
          ? { classification: 'weak', score: 0 }
          : index % 2 === 0
            ? { classification: 'exemplary', score: 1 }
            : { classification: 'strong', score: 0.8 };
      insertSeedScorerResult(tx, {
        scorerId: reviewScorerId,
        runId: run.id,
        classification: review.classification,
        score: review.score,
        passing: review.score >= 0.6,
        reasoning:
          run.status === 'FAILED'
            ? 'Run ended FAILED: review present without a file-and-line finding; three advisory notes were not actionable.'
            : 'Completed run: review findings cite a file and line; no blocking findings were raised.',
        createdAt,
      });
      resultCount += 1;
    }
  });

  writeAudit(tx, {
    actorUserId: null,
    action: 'scorer.results_seeded',
    subjectType: 'scorer_results',
    subjectId: 'seed:measurement-history',
    detail: {
      projection: 'scorer_results',
      trigger: 'seed',
      results: resultCount,
      runs: scoredRuns.length,
      range: {
        from: historyTimestamp(now, 90, 9),
        to: historyTimestamp(now, 1, 9),
      },
    },
  });
}

/**
 * Seeds the demo team, users, factories, memberships, definition trees, the
 * demo work-item history, and ninety days of measurement history.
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
    seedMeasurementHistory(tx, now);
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
