// src/core/definitions/build.ts
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { Db } from '../../db/client';
import {
  agentMcpServers, agents, factories, integrations, mcpServers,
  repositories, routers, runners, secrets, skills, agentSecrets,
} from '../../db/schema';
import { normalizeModelOrHarness } from '../defaults';
import type { DefinitionFile } from './types';

export type DbLike = Pick<Db, 'select'>;

/** Paths regenerated from the database. Everything else is preserved. */
export function isManagedPath(path: string): boolean {
  return (
    path === 'factory.yaml' ||
    path.startsWith('agents/') ||
    path.startsWith('skills/') ||
    path.startsWith('runners/') ||
    path.startsWith('routers/')
  );
}

export function treeDigest(files: DefinitionFile[]): string {
  const hash = createHash('sha256');
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    hash.update(file.path).update('\0').update(file.content).update('\0');
  }
  return hash.digest('hex');
}

function frontmatter(data: Record<string, unknown>, body: string): string {
  return `---\n${stringifyYaml(data, { lineWidth: 0 }).trimEnd()}\n---\n\n${body.trim()}\n`;
}

function yaml(data: unknown): string {
  return `${stringifyYaml(data, { lineWidth: 0 }).trimEnd()}\n`;
}

export function officialHarness(harness: string | null): string | null {
  if (!harness) return null;
  const map: Record<string, string> = {
    demo: 'oz',
    // The vendored schema has no `openai` or `openhands` value, so both export
    // as `oz`. On re-import `oz` normalizes to `demo`; this is a known,
    // documented round-trip limitation, not a runtime mapping.
    openai: 'oz',
    openhands: 'oz',
    anthropic: 'claude',
    'claude-code': 'claude-code',
    codex: 'codex',
    oz: 'oz',
    claude: 'claude',
    gemini: 'gemini',
    pi: 'pi',
  };
  return map[harness] ?? harness;
}

export function buildDefinitionFiles(
  db: DbLike,
  factoryId: string,
  preserved: DefinitionFile[] = [],
): DefinitionFile[] {
  const factory = db.select().from(factories).where(eq(factories.id, factoryId)).get();
  if (!factory) throw new Error(`factory ${factoryId} not found`);

  const settings = JSON.parse(factory.settings) as Record<string, unknown>;
  const repoRows = db.select().from(repositories).where(eq(repositories.factoryId, factoryId)).all();
  const agentRows = db.select().from(agents).where(eq(agents.factoryId, factoryId)).all();
  const skillRows = db.select().from(skills).where(eq(skills.factoryId, factoryId)).all();
  const runnerRows = db.select().from(runners).where(eq(runners.factoryId, factoryId)).all();
  const routerRows = db.select().from(routers).where(eq(routers.factoryId, factoryId)).all();
  const integrationRows = db.select().from(integrations).where(eq(integrations.factoryId, factoryId)).all();
  const mcpRows = db.select().from(mcpServers).where(eq(mcpServers.factoryId, factoryId)).all();
  const secretRows = db.select().from(secrets).where(eq(secrets.factoryId, factoryId)).all();
  const attachments = db.select().from(agentMcpServers).all();
  const secretAttachments = db.select().from(agentSecrets).all();

  const priorFactory = preserved.find((file) => file.path === 'factory.yaml');
  const prior = priorFactory ? (parseYaml(priorFactory.content) as Record<string, unknown> | null) ?? {} : {};

  const codeForges = [...new Set(repoRows.map((repo) => repo.codeForge))];
  // Code hosts are declared through codeForges/repositories. The official
  // factory schema rejects code-forge providers in `integrations`.
  const codeForgeProviders = new Set(['GITHUB', 'GITLAB', 'AZURE_DEVOPS']);
  const integrationSlugs: Record<string, string> = { TEAMS: 'microsoft-teams' };
  const integrationDocs = integrationRows
    .filter((row) => !codeForgeProviders.has(row.provider))
    .map((row) => ({ type: integrationSlugs[row.provider] ?? row.provider.toLowerCase() }));
  const factoryDoc: Record<string, unknown> = {
    ...prior,
    schemaVersion: 'v1alpha1',
    name: factory.name,
    description: factory.description || undefined,
    alias: factory.alias,
    credentialStrategy: factory.credentialStrategy,
    codeForges: codeForges.length ? codeForges : undefined,
    repositories: repoRows.map((repo) => ({ owner: repo.owner, name: repo.name, codeForge: repo.codeForge })),
    integrations: integrationDocs.length ? integrationDocs : undefined,
    agentDefaults: settings.agentDefaults ?? { model: 'auto' },
  };
  for (const key of Object.keys(factoryDoc)) {
    if (factoryDoc[key] === undefined) delete factoryDoc[key];
  }

  const files: DefinitionFile[] = [{ path: 'factory.yaml', content: yaml(factoryDoc) }];

  for (const runner of runnerRows) {
    files.push({
      path: `runners/${runner.name}.yaml`,
      content: yaml({
        description: runner.description || undefined,
        setupCommands: JSON.parse(runner.setupCommands),
        instanceShape: { vcpus: runner.vcpus, memoryGb: runner.memoryGb },
        platform: {
          os: runner.os,
          arch: runner.arch,
          linux: runner.os === 'linux' && runner.dockerImage ? { dockerImage: runner.dockerImage } : undefined,
          mac: runner.os === 'macos' && runner.macosVersion ? { version: runner.macosVersion } : undefined,
        },
      }),
    });
  }

  for (const router of routerRows) {
    files.push({
      path: `routers/${router.name}.yaml`,
      content: yaml({
        name: router.description || undefined,
        type: router.type.toLowerCase(),
        default: router.defaultModel,
        routing: JSON.parse(router.routing),
      }),
    });
  }

  for (const skill of skillRows) {
    const base = skill.agentId
      ? `agents/${agentRows.find((agent) => agent.id === skill.agentId)?.name}/skills/${skill.name}`
      : `skills/${skill.name}`;
    files.push({
      path: `${base}/SKILL.md`,
      content: frontmatter({ name: skill.name, description: skill.description }, skill.content),
    });
  }

  for (const agent of agentRows) {
    const runnerName = runnerRows.find((runner) => runner.id === agent.runnerId)?.name;
    const settings = JSON.parse(agent.settings) as Record<string, unknown>;
    const agentModel = normalizeModelOrHarness(agent.model);
    const agentHarness = normalizeModelOrHarness(agent.harness);
    const attachedMcp = attachments
      .filter((row) => row.agentId === agent.id)
      .map((row) => mcpRows.find((server) => server.id === row.mcpServerId)?.name)
      .filter((name): name is string => Boolean(name));
    const attachedSecrets = secretAttachments
      .filter((row) => row.agentId === agent.id)
      .map((row) => secretRows.find((secret) => secret.id === row.secretId)?.name)
      .filter((name): name is string => Boolean(name));

    files.push({
      path: `agents/${agent.name}/agent.md`,
      content: frontmatter(
        {
          description: agent.description || undefined,
          agentType: agent.agentType,
          model: agentModel ?? undefined,
          harness: agentModel
            ? undefined
            : (settings.harness ?? (agentHarness ? { type: officialHarness(agentHarness) } : undefined)),
          runner: runnerName ?? undefined,
          environmentId: settings.environmentId ?? undefined,
          secrets: attachedSecrets.length ? attachedSecrets : undefined,
          mcpServers: attachedMcp.length
            ? Object.fromEntries(
                attachedMcp.map((name) => {
                  const server = mcpRows.find((row) => row.name === name)!;
                  return [
                    name,
                    server.transport === 'WARP'
                      ? { warpId: server.warpId }
                      : server.transport === 'STDIO'
                        ? { command: server.command, args: JSON.parse(server.args), env: JSON.parse(server.env) }
                        : { url: server.url, headers: JSON.parse(server.headers) },
                  ];
                }),
              )
            : undefined,
          spawnableBy: settings.spawnableBy ?? undefined,
        },
        agent.instructions,
      ),
    });
  }

  return [...files, ...preserved.filter((file) => !isManagedPath(file.path))]
    .sort((a, b) => a.path.localeCompare(b.path));
}
