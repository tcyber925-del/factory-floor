import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import type { Db } from '../../db/client';
import {
  agentMcpServers, agents, automations, automationSchedules, configChecks, factoryFiles,
  factories, mcpServers, repositories, routers, runners, runs, secrets, skills, agentSecrets,
  webhookEndpoints,
} from '../../db/schema';
import { newId } from '../ids';
import { writeAudit } from '../audit';
import { AppError } from '../../shared/errors';
import { assertProviderNameAllowed } from '../provider-endpoint-names';
import type { Role } from '../../shared/types';
import { parseDefinitionTree } from './parse';
import { buildDefinitionFiles, isManagedPath, treeDigest } from './build';
import type { DefinitionFile, ParsedDefinition, ValidationIssue } from './types';
import { writeDefinitionMirror } from './mirror';
import { parseCron } from '../scheduler';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface ApplyDefinitionInput {
  factoryId: string;
  files: DefinitionFile[];
  actorUserId: string | null;
  /** The actor's factory role, so a definition cannot grant a reserved name. */
  actorRole?: Role;
  definitionsDir?: string;
}
export interface ApplyDefinitionResult {
  applied: boolean;
  issues: ValidationIssue[];
  checkId: string;
  files: DefinitionFile[];
  mirror: 'written' | 'skipped' | 'failed';
}

function issue(path: string, message: string): ValidationIssue {
  return { path, message };
}

function checkSecretReferences(
  db: Pick<Db, 'select'>,
  factoryId: string,
  parsed: ParsedDefinition,
): ValidationIssue[] {
  const factory = db.select().from(factories).where(eq(factories.id, factoryId)).get();
  if (!factory) return [issue('factory.yaml', 'factory not found')];
  const names = new Set<string>(parsed.factory.secrets ?? []);
  for (const agent of parsed.agents) for (const name of agent.secrets ?? []) names.add(name);
  if (!names.size) return [];
  const rows = db
    .select()
    .from(secrets)
    .where(
      and(
        inArray(secrets.name, [...names]),
        or(eq(secrets.factoryId, factoryId), and(isNull(secrets.factoryId), eq(secrets.teamId, factory.teamId))),
      ),
    )
    .all();
  const known = new Set(rows.map((row) => row.name));
  return [...names]
    .filter((name) => !known.has(name))
    .map((name) => issue('factory.yaml', `secret "${name}" is not registered for this factory or team`));
}

function upsertRepositories(tx: Tx, factoryId: string, parsed: ParsedDefinition, timestamp: string): void {
  const existing = tx.select().from(repositories).where(eq(repositories.factoryId, factoryId)).all();
  const primary = existing.find((row) => row.isPrimary);
  const keep = new Set<string>();
  parsed.repositories.forEach((repo, index) => {
    const current = existing.find(
      (row) => row.owner === repo.owner && row.name === repo.name && row.codeForge === repo.codeForge,
    );
    if (current) {
      keep.add(current.id);
      tx.update(repositories).set({ defaultBranch: repo.defaultBranch ?? current.defaultBranch }).where(eq(repositories.id, current.id)).run();
      return;
    }
    const id = newId.repository();
    keep.add(id);
    tx.insert(repositories).values({
      id,
      factoryId,
      owner: repo.owner,
      name: repo.name,
      codeForge: repo.codeForge,
      defaultBranch: repo.defaultBranch ?? 'main',
      isPrimary: !primary && index === 0,
      createdAt: timestamp,
    }).run();
  });
  for (const row of existing) if (!keep.has(row.id)) tx.delete(repositories).where(eq(repositories.id, row.id)).run();
  const remaining = tx.select().from(repositories).where(eq(repositories.factoryId, factoryId)).all();
  if (remaining.length && !remaining.some((row) => row.isPrimary)) {
    tx.update(repositories).set({ isPrimary: false }).where(eq(repositories.factoryId, factoryId)).run();
    tx.update(repositories).set({ isPrimary: true }).where(eq(repositories.id, remaining[0]!.id)).run();
  }
}

function upsertRunners(tx: Tx, factoryId: string, parsed: ParsedDefinition): Map<string, string> {
  const existing = tx.select().from(runners).where(eq(runners.factoryId, factoryId)).all();
  const keep = new Set<string>();
  const ids = new Map<string, string>();
  for (const runner of parsed.runners) {
    const current = existing.find((row) => row.name === runner.name);
    const id = current?.id ?? newId.runner();
    keep.add(id);
    ids.set(runner.name, id);
    const values = {
      factoryId,
      name: runner.name,
      description: runner.description,
      os: runner.os,
      arch: runner.arch,
      vcpus: runner.vcpus,
      memoryGb: runner.memoryGb,
      dockerImage: runner.dockerImage ?? null,
      macosVersion: runner.macosVersion ?? null,
      setupCommands: JSON.stringify(runner.setupCommands),
      enabled: true,
    };
    if (current) tx.update(runners).set(values).where(eq(runners.id, current.id)).run();
    else tx.insert(runners).values({ id, ...values }).run();
  }
  for (const row of existing) if (!keep.has(row.id)) tx.delete(runners).where(eq(runners.id, row.id)).run();
  return ids;
}

function upsertRouters(tx: Tx, factoryId: string, parsed: ParsedDefinition): void {
  const existing = tx.select().from(routers).where(eq(routers.factoryId, factoryId)).all();
  const keep = new Set<string>();
  for (const router of parsed.routers) {
    const current = existing.find((row) => row.name === router.name);
    const id = current?.id ?? newId.router();
    keep.add(id);
    const values = {
      factoryId,
      name: router.name,
      description: router.description,
      type: router.type,
      defaultModel: router.defaultModel,
      routing: JSON.stringify(router.routing),
      sourcePath: router.sourcePath,
    };
    if (current) tx.update(routers).set(values).where(eq(routers.id, current.id)).run();
    else tx.insert(routers).values({ id, ...values }).run();
  }
  for (const row of existing) if (!keep.has(row.id)) tx.delete(routers).where(eq(routers.id, row.id)).run();
}

function upsertAgents(
  tx: Tx,
  factoryId: string,
  parsed: ParsedDefinition,
  runnerIds: Map<string, string>,
  timestamp: string,
): Map<string, string> {
  const existing = tx.select().from(agents).where(eq(agents.factoryId, factoryId)).all();
  const keep = new Set<string>();
  const ids = new Map<string, string>();
  for (const agent of parsed.agents) {
    const current = existing.find((row) => row.name === agent.name);
    const id = current?.id ?? newId.agent();
    keep.add(id);
    ids.set(agent.name, id);
    const values = {
      factoryId,
      name: agent.name,
      displayName: current?.displayName ?? agent.displayName,
      agentType: agent.agentType,
      description: agent.description,
      instructions: agent.instructions,
      model: agent.model ?? null,
      harness: agent.harness?.type ?? null,
      runnerId: agent.runner ? runnerIds.get(agent.runner) ?? null : null,
      enabled: true,
      settings: JSON.stringify({
        ...agent.settings,
        harness: agent.harness,
        environmentId: agent.environmentId,
        spawnableBy: agent.spawnableBy,
      }),
      updatedAt: timestamp,
    };
    if (current) tx.update(agents).set(values).where(eq(agents.id, current.id)).run();
    else tx.insert(agents).values({ id, uid: newId.agent(), ...values, isDefault: false, createdAt: timestamp }).run();
  }
  // `runs.agent_id` is NOT NULL with ON DELETE RESTRICT, so an agent that has
  // run history cannot be deleted without destroying or orphaning that history.
  // Retire it instead: disabling removes it from routing (see enabledAgents)
  // while keeping the runs it owns readable.
  for (const row of existing) {
    if (keep.has(row.id)) continue;
    const hasRuns = tx.select().from(runs).where(eq(runs.agentId, row.id)).get();
    if (hasRuns) {
      tx.update(agents).set({ enabled: false, updatedAt: timestamp }).where(eq(agents.id, row.id)).run();
    } else {
      tx.delete(agents).where(eq(agents.id, row.id)).run();
    }
  }
  return ids;
}

function replaceSkills(tx: Tx, factoryId: string, parsed: ParsedDefinition, agentIds: Map<string, string>): void {
  tx.delete(skills).where(eq(skills.factoryId, factoryId)).run();
  for (const skill of parsed.skills) {
    tx.insert(skills).values({
      id: newId.skill(),
      factoryId,
      agentId: skill.agentName ? agentIds.get(skill.agentName) ?? null : null,
      name: skill.name,
      description: skill.description,
      content: skill.content,
      sourcePath: skill.sourcePath,
    }).run();
  }
}

/**
 * A definition's automation is the source of truth: every definition-owned row
 * is replaced on apply, and a row the tree no longer declares disappears. A
 * UI-created automation (`source='UI'`) is never touched, because the tree does
 * not own it.
 *
 * One automation may declare several triggers. Each becomes its own row — the
 * matcher and the scheduler work on one (provider, event) pair at a time — and
 * they share the definition's name, suffixed when there is more than one so the
 * unique (factory, name) index still holds.
 */
function replaceDefinitionAutomations(
  tx: Tx,
  factoryId: string,
  parsed: ParsedDefinition,
  agentIds: Map<string, string>,
  timestamp: string,
): void {
  const owned = tx
    .select()
    .from(automations)
    .where(and(eq(automations.factoryId, factoryId), eq(automations.source, 'DEFINITION')))
    .all();
  const byName = new Map(owned.map((row) => [row.name, row]));

  // Identity is the definition name, not the row id: a save must keep the row
  // it already owns so its uid, creation time, schedule history, and the
  // work-item references pointing at it all survive.
  const kept = new Set<string>();

  for (const document of parsed.preserved) {
    if (document.document !== 'automation.schema.json') continue;
    const data = document.data as Record<string, unknown>;
    const triggers = Array.isArray(data.triggers) ? data.triggers : [];
    if (triggers.length === 0) continue;

    const directory = document.path.split('/')[1] ?? 'automation';
    const agentName = typeof data.agent === 'string' ? data.agent : undefined;
    const prompt = (document.body ?? '').trim();

    triggers.forEach((trigger, index) => {
      if (typeof trigger !== 'object' || trigger === null) return;
      const entry = trigger as Record<string, unknown>;
      const provider = typeof entry.provider === 'string' ? entry.provider : undefined;
      const event = typeof entry.event === 'string' ? entry.event : undefined;
      if (provider === undefined || event === undefined) return;

      const name = triggers.length === 1 ? directory : `${directory}-${index + 1}`;
      const existing = byName.get(name);
      const values = {
        provider,
        event,
        filters: JSON.stringify(entry.filter ?? {}),
        prompt,
        agentId: agentName ? agentIds.get(agentName) ?? null : null,
        enabled: data.enabled !== false,
        updatedAt: timestamp,
      };

      let automationId: string;
      if (existing === undefined) {
        automationId = newId.automation();
        tx.insert(automations)
          .values({
            id: automationId,
            uid: crypto.randomUUID(),
            factoryId,
            name,
            ...values,
            source: 'DEFINITION',
            createdAt: timestamp,
          })
          .run();
      } else {
        automationId = existing.id;
        tx.update(automations).set(values).where(eq(automations.id, automationId)).run();
      }
      kept.add(name);

      const schedule = entry.schedule;
      const cron =
        typeof schedule === 'object' && schedule !== null
          ? (schedule as Record<string, unknown>).cron
          : undefined;
      const cronText = typeof cron === 'string' ? cron.trim() : '';

      const current = tx
        .select()
        .from(automationSchedules)
        .where(eq(automationSchedules.automationId, automationId))
        .get();

      if (cronText === '') {
        if (current !== undefined) {
          tx.delete(automationSchedules).where(eq(automationSchedules.id, current.id)).run();
        }
        return;
      }

      // The first run is derived from the cron, not left empty: a schedule
      // with no next run is one the scheduler never claims. An unchanged cron
      // keeps the row, so `lastRunAt` and a paused flag are not reset.
      if (current !== undefined && current.cron === cronText) {
        tx.update(automationSchedules)
          .set({ updatedAt: timestamp })
          .where(eq(automationSchedules.id, current.id))
          .run();
        return;
      }

      const nextRunAt = parseCron(cronText, new Date(timestamp)).toISOString();
      if (current === undefined) {
        tx.insert(automationSchedules)
          .values({
            id: newId.schedule(),
            uid: crypto.randomUUID(),
            automationId,
            cron: cronText,
            nextRunAt,
            lastRunAt: null,
            paused: false,
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .run();
      } else {
        tx.update(automationSchedules)
          .set({ cron: cronText, nextRunAt, updatedAt: timestamp })
          .where(eq(automationSchedules.id, current.id))
          .run();
      }
    });
  }

  for (const row of owned) {
    if (kept.has(row.name)) continue;
    tx.delete(automationSchedules).where(eq(automationSchedules.automationId, row.id)).run();
    tx.delete(automations).where(eq(automations.id, row.id)).run();
  }
}

/**
 * A file-declared webhook source names its secret but never carries it: the
 * schema requires `secretName`, and the value stays in the managed store. As
 * with automations, the definition owns its rows and they are replaced on
 * apply; a UI-created endpoint is left alone.
 */
function replaceDefinitionWebhooks(
  tx: Tx,
  factoryId: string,
  parsed: ParsedDefinition,
  timestamp: string,
  actorRole?: Role,
): void {
  const owned = tx
    .select()
    .from(webhookEndpoints)
    .where(and(eq(webhookEndpoints.factoryId, factoryId), eq(webhookEndpoints.source, 'DEFINITION')))
    .all();
  const byName = new Map(owned.map((row) => [row.name, row]));
  // The name is the identity. Keeping the row keeps its uid — the custom
  // endpoint URL a sender is configured with — and its delivery log, which
  // `webhook_deliveries.endpoint_id` cascades away with a delete.
  const kept = new Set<string>();

  for (const document of parsed.preserved) {
    if (document.document !== 'webhook.schema.json') continue;
    const data = document.data as Record<string, unknown>;
    // webhooks/<name>.yaml — the file name is the source's identity.
    const fileName = document.path.split('/')[1] ?? 'webhook';
    const name = fileName.replace(/\.yaml$/, '');
    // Same reservation as the API route: a definition edit must not be a way
    // for a non-admin to claim a provider's deployment-wide ingress.
    if (actorRole !== undefined) assertProviderNameAllowed(name, actorRole);
    const secretName = typeof data.secretName === 'string' ? data.secretName : undefined;
    if (secretName === undefined) continue;

    const authMode = typeof data.authMode === 'string' ? data.authMode : 'token';
    const signatureScheme =
      authMode === 'signature' && typeof data.signatureScheme === 'string'
        ? data.signatureScheme
        : null;

    const values = {
      // A file-declared source has no URL token: its secret is the managed one.
      tokenHash: '',
      authMode,
      signatureScheme,
      secretName,
      deliveryIdHeader: typeof data.deliveryIdHeader === 'string' ? data.deliveryIdHeader : null,
      enabled: data.enabled !== false,
      updatedAt: timestamp,
    };

    const existing = byName.get(name);
    if (existing === undefined) {
      tx.insert(webhookEndpoints)
        .values({
          id: newId.webhook(),
          uid: crypto.randomUUID(),
          factoryId,
          name,
          ...values,
          source: 'DEFINITION',
          createdAt: timestamp,
        })
        .run();
    } else {
      tx.update(webhookEndpoints).set(values).where(eq(webhookEndpoints.id, existing.id)).run();
    }
    kept.add(name);
  }

  for (const row of owned) {
    if (kept.has(row.name)) continue;
    tx.delete(webhookEndpoints).where(eq(webhookEndpoints.id, row.id)).run();
  }
}

function upsertDefinitionMcp(
  tx: Tx,
  factoryId: string,
  parsed: ParsedDefinition,
  agentIds: Map<string, string>,
): void {
  const root = parsed.factory.mcpServers ?? {};
  const perAgent = new Map<string, Record<string, Record<string, unknown>>>();
  for (const agent of parsed.agents) if (agent.mcpServers) perAgent.set(agent.name, agent.mcpServers);

  const all = new Map<string, Record<string, unknown>>();
  for (const [name, entry] of Object.entries(root)) all.set(name, entry);
  for (const map of perAgent.values()) for (const [name, entry] of Object.entries(map)) all.set(name, entry);

  const existing = tx.select().from(mcpServers).where(eq(mcpServers.factoryId, factoryId)).all();
  const ids = new Map<string, string>();
  for (const [name, entry] of all) {
    const current = existing.find((row) => row.name === name);
    const id = current?.id ?? newId.mcpServer();
    ids.set(name, id);
    const transport = 'warpId' in entry ? 'WARP' : 'command' in entry ? 'STDIO' : 'HTTP';
    const values = {
      factoryId,
      name,
      transport,
      warpId: typeof entry.warpId === 'string' ? entry.warpId : null,
      command: typeof entry.command === 'string' ? entry.command : null,
      args: JSON.stringify(Array.isArray(entry.args) ? entry.args : []),
      env: JSON.stringify(entry.env && typeof entry.env === 'object' ? entry.env : {}),
      url: typeof entry.url === 'string' ? entry.url : null,
      headers: JSON.stringify(entry.headers && typeof entry.headers === 'object' ? entry.headers : {}),
      enabled: true,
    };
    if (current) tx.update(mcpServers).set(values).where(eq(mcpServers.id, current.id)).run();
    else tx.insert(mcpServers).values({ id, ...values }).run();
  }

  // In WARP mode the definition is authoritative: a server removed from the
  // tree is removed from the factory.
  for (const row of existing) {
    if (![...ids.values()].includes(row.id)) {
      tx.delete(mcpServers).where(eq(mcpServers.id, row.id)).run();
    }
  }

  if (ids.size) {
    tx.delete(agentMcpServers).where(inArray(agentMcpServers.mcpServerId, [...ids.values()])).run();
  }
  for (const agent of parsed.agents) {
    const agentId = agentIds.get(agent.name);
    if (!agentId) continue;
    const own = perAgent.get(agent.name);
    const names = own ? Object.keys(own) : Object.keys(root);
    for (const name of names) {
      const serverId = ids.get(name);
      if (serverId) tx.insert(agentMcpServers).values({ agentId, mcpServerId: serverId }).onConflictDoNothing().run();
    }
  }
}

function applySecretAttachments(
  tx: Tx,
  factoryId: string,
  parsed: ParsedDefinition,
  agentIds: Map<string, string>,
): void {
  const names = new Set<string>(parsed.factory.secrets ?? []);
  for (const agent of parsed.agents) for (const name of agent.secrets ?? []) names.add(name);
  const agentIdsInFactory = [...agentIds.values()];
  if (!names.size) {
    if (agentIdsInFactory.length) {
      tx.delete(agentSecrets).where(inArray(agentSecrets.agentId, agentIdsInFactory)).run();
    }
    return;
  }
  const factory = tx.select().from(factories).where(eq(factories.id, factoryId)).get()!;
  const rows = tx
    .select()
    .from(secrets)
    .where(
      and(
        inArray(secrets.name, [...names]),
        or(eq(secrets.factoryId, factoryId), and(isNull(secrets.factoryId), eq(secrets.teamId, factory.teamId))),
      ),
    )
    .all();
  const byName = new Map(rows.map((row) => [row.name, row.id]));
  if (rows.length) tx.delete(agentSecrets).where(inArray(agentSecrets.secretId, rows.map((row) => row.id))).run();
  for (const agent of parsed.agents) {
    const agentId = agentIds.get(agent.name);
    if (!agentId) continue;
    const list = agent.secrets ?? parsed.factory.secrets ?? [];
    for (const name of list) {
      const secretId = byName.get(name);
      if (secretId) tx.insert(agentSecrets).values({ agentId, secretId }).onConflictDoNothing().run();
    }
  }
}

export function applyDefinitionTx(
  tx: Tx,
  factoryId: string,
  parsed: ParsedDefinition,
  actorUserId: string | null,
  actorRole?: Role,
): string {
  const factory = tx.select().from(factories).where(eq(factories.id, factoryId)).get();
  if (!factory) throw new AppError('resource_not_found', 'Factory not found', 404);
  const timestamp = new Date().toISOString();
  const settings = JSON.parse(factory.settings) as Record<string, unknown>;

  tx.update(factories)
    .set({
      name: parsed.factory.name,
      description: parsed.factory.description ?? '',
      alias: parsed.factory.alias ?? factory.alias,
      credentialStrategy: parsed.factory.credentialStrategy ?? factory.credentialStrategy,
      settings: JSON.stringify({ ...settings, agentDefaults: parsed.factory.agentDefaults }),
      updatedAt: timestamp,
    })
    .where(eq(factories.id, factoryId))
    .run();

  upsertRepositories(tx, factoryId, parsed, timestamp);
  const runnerIds = upsertRunners(tx, factoryId, parsed);
  upsertRouters(tx, factoryId, parsed);
  const agentIds = upsertAgents(tx, factoryId, parsed, runnerIds, timestamp);
  replaceSkills(tx, factoryId, parsed, agentIds);
  upsertDefinitionMcp(tx, factoryId, parsed, agentIds);
  applySecretAttachments(tx, factoryId, parsed, agentIds);
  replaceDefinitionAutomations(tx, factoryId, parsed, agentIds, timestamp);
  replaceDefinitionWebhooks(tx, factoryId, parsed, timestamp, actorRole);

  tx.delete(factoryFiles).where(eq(factoryFiles.factoryId, factoryId)).run();
  for (const file of [...parsed.files].sort((a, b) => a.path.localeCompare(b.path))) {
    tx.insert(factoryFiles).values({
      id: newId.factoryFile(),
      factoryId,
      path: file.path,
      content: file.content,
      sha256: treeDigest([file]),
      updatedAt: timestamp,
    }).run();
  }

  const checkId = newId.configCheck();
  tx.insert(configChecks).values({
    id: checkId,
    factoryId,
    commitSha: treeDigest(parsed.files),
    status: 'SUCCESS',
    errors: '[]',
    createdAt: timestamp,
  }).run();

  writeAudit(tx, {
    actorUserId,
    action: 'definition.applied',
    subjectType: 'factory',
    subjectId: factoryId,
    detail: {
      agents: parsed.agents.length,
      repositories: parsed.repositories.length,
      routers: parsed.routers.length,
      skills: parsed.skills.length,
      runners: parsed.runners.length,
    },
  });
  return checkId;
}

export function applyDefinition(db: Db, input: ApplyDefinitionInput): ApplyDefinitionResult {
  const factory = db.select().from(factories).where(eq(factories.id, input.factoryId)).get();
  if (!factory) throw new AppError('resource_not_found', 'Factory not found', 404);

  const parsed = parseDefinitionTree(input.files);
  const issues = parsed.ok ? checkSecretReferences(db, input.factoryId, parsed.definition) : parsed.issues;
  if (!parsed.ok || issues.length) {
    const timestamp = new Date().toISOString();
    const checkId = newId.configCheck();
    db.transaction((tx) => {
      tx.insert(configChecks).values({
        id: checkId,
        factoryId: input.factoryId,
        commitSha: treeDigest(input.files),
        status: 'FAILED',
        errors: JSON.stringify(issues),
        createdAt: timestamp,
      }).run();
      writeAudit(tx, {
        actorUserId: input.actorUserId,
        action: 'definition.rejected',
        subjectType: 'factory',
        subjectId: input.factoryId,
        detail: { issues: issues.length },
      });
    });
    return { applied: false, issues, checkId, files: input.files, mirror: 'skipped' };
  }

  let checkId = '';
  db.transaction((tx) => {
    checkId = applyDefinitionTx(
      tx,
      input.factoryId,
      parsed.definition,
      input.actorUserId,
      input.actorRole,
    );
  });

  let mirror: 'written' | 'skipped' | 'failed' = 'skipped';
  if (input.definitionsDir) {
    try {
      writeDefinitionMirror(input.definitionsDir, factory.uid, parsed.definition.files);
      mirror = 'written';
    } catch {
      // The database is authoritative in WARP mode. A read-only or full disk
      // must not turn a committed apply into an error response.
      mirror = 'failed';
    }
  }
  return { applied: true, issues: [], checkId, files: parsed.definition.files, mirror };
}

export function syncFactoryFiles(tx: Tx, factoryId: string): void {
  const existing = tx.select().from(factoryFiles).where(eq(factoryFiles.factoryId, factoryId)).all();
  const preserved = existing
    .filter((file) => !isManagedPath(file.path))
    .map((file) => ({ path: file.path, content: file.content }));
  const files = buildDefinitionFiles(tx, factoryId, preserved);
  const timestamp = new Date().toISOString();
  tx.delete(factoryFiles).where(eq(factoryFiles.factoryId, factoryId)).run();
  for (const file of files) {
    tx.insert(factoryFiles).values({
      id: newId.factoryFile(),
      factoryId,
      path: file.path,
      content: file.content,
      sha256: treeDigest([file]),
      updatedAt: timestamp,
    }).run();
  }
}

export function exportDefinition(db: Db, factoryId: string): DefinitionFile[] {
  const rows = db.select().from(factoryFiles).where(eq(factoryFiles.factoryId, factoryId)).all();
  if (rows.length) return rows.map((row) => ({ path: row.path, content: row.content })).sort((a, b) => a.path.localeCompare(b.path));
  return buildDefinitionFiles(db, factoryId);
}
