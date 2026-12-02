import { LineCounter, parseDocument } from 'yaml';
import type { AgentType } from '../../shared/types';
import { validateDocument, type SchemaDocument } from './schema';
import type {
  DefinitionFile,
  ParsedAgent,
  ParsedDefinition,
  ParsedPreserved,
  ParsedRepository,
  ParsedRouter,
  ParsedRunner,
  ParsedSkill,
  ValidationIssue,
} from './types';

export type ParseResult =
  | { ok: true; definition: ParsedDefinition }
  | { ok: false; issues: ValidationIssue[] };

const IGNORED_BASENAMES = new Set(['README.md', 'NOTICE.md', 'NOTICE', '.gitkeep', '.DS_Store']);
const SUPPORTED_HARNESSES = new Set(['oz', 'claude', 'claude-code', 'codex']);
const AGENT_TYPE_VALUES = new Set<string>([
  'FOREMAN',
  'TRIAGE',
  'SPEC',
  'IMPLEMENT',
  'REVIEW',
  'VERIFY',
  'CUSTOM',
]);
const DEFAULT_CODEFORGES: readonly string[] = ['GITHUB'];
const DEFAULT_SHAPE = { vcpus: 4, memoryGb: 8 };
const FRONTMATTER_LINE = 1;
const AGENT_FIELD_KEYS = new Set([
  'description',
  'agentType',
  'model',
  'harness',
  'runner',
  'environmentId',
  'secrets',
  'mcpServers',
  'spawnableBy',
]);

type Kind =
  | 'factory'
  | 'agent'
  | 'agent-skill'
  | 'skill'
  | 'runner'
  | 'router'
  | 'automation'
  | 'webhook'
  | 'scorer'
  | 'benchmark-suite'
  | 'benchmark-task';

interface Classified {
  kind: Kind;
  name: string;
  skill?: string;
}

interface Frontmatter {
  data: Record<string, unknown>;
  body: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function classify(path: string): Classified | null {
  const segments = path.split('/');
  const [a, b, c, d, e] = segments;
  if (segments.length === 1 && a === 'factory.yaml') return { kind: 'factory', name: '' };
  if (segments.length === 3 && a === 'agents' && c === 'agent.md') return { kind: 'agent', name: b! };
  if (segments.length === 5 && a === 'agents' && c === 'skills' && e === 'SKILL.md') {
    return { kind: 'agent-skill', name: b!, skill: d! };
  }
  if (segments.length === 3 && a === 'skills' && c === 'SKILL.md') return { kind: 'skill', name: b! };
  if (segments.length === 2 && a === 'runners' && b!.endsWith('.yaml')) {
    const name = b!.slice(0, -'.yaml'.length);
    if (name) return { kind: 'runner', name };
  }
  if (segments.length === 2 && a === 'routers' && b!.endsWith('.yaml')) {
    const name = b!.slice(0, -'.yaml'.length);
    if (name) return { kind: 'router', name };
  }
  if (segments.length === 3 && a === 'automations' && c === 'automation.md') {
    return { kind: 'automation', name: b! };
  }
  if (segments.length === 2 && a === 'webhooks' && b!.endsWith('.yaml')) {
    const name = b!.slice(0, -'.yaml'.length);
    if (name) return { kind: 'webhook', name };
  }
  if (segments.length === 3 && a === 'scorers' && c === 'scorer.md') return { kind: 'scorer', name: b! };
  if (segments.length === 3 && a === 'benchmarks' && c === 'suite.yaml') {
    return { kind: 'benchmark-suite', name: b! };
  }
  if (segments.length === 4 && a === 'benchmarks' && c === 'tasks' && d!.endsWith('.yaml')) {
    const name = d!.slice(0, -'.yaml'.length);
    if (name) return { kind: 'benchmark-task', name };
  }
  return null;
}

/** True when `path` is one of the definition files `parseDefinitionTree` accepts. */
export function isDefinitionPath(path: string): boolean {
  return classify(path) !== null;
}

function pathProblem(path: string): string | null {
  if (path.length === 0) return 'empty path';
  if (path.startsWith('/')) return 'absolute paths are not allowed';
  if (path.includes('\\')) return 'backslashes are not allowed';
  for (const segment of path.split('/')) {
    if (segment === '') return 'empty path segment';
    if (segment === '.' || segment === '..') return 'relative path segments are not allowed';
  }
  return null;
}

function readYaml(
  path: string,
  content: string,
  issues: ValidationIssue[],
  offset = 0,
): { ok: boolean; value?: unknown } {
  try {
    const lineCounter = new LineCounter();
    const doc = parseDocument(content, { prettyErrors: false, lineCounter });
    if (doc.errors.length > 0) {
      for (const error of doc.errors) {
        const pos = error.linePos?.[0] ?? lineCounter.linePos(error.pos[0] ?? 0);
        issues.push({
          path,
          line: pos.line + offset,
          column: pos.col,
          message: error.message,
          keyword: error.code,
        });
      }
      return { ok: false };
    }
    return { ok: true, value: doc.toJS() };
  } catch (error) {
    issues.push({ path, message: `YAML parsing failed: ${(error as Error).message}` });
    return { ok: false };
  }
}

function readFrontmatter(
  path: string,
  content: string,
  issues: ValidationIssue[],
): Frontmatter | null {
  const lines = content.split('\n');
  if ((lines[0] ?? '').trimEnd() !== '---') {
    issues.push({
      path,
      line: FRONTMATTER_LINE,
      column: 1,
      message: 'Definition Markdown must open with a --- frontmatter fence',
    });
    return null;
  }
  let end = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if ((lines[index] ?? '').trimEnd() === '---') {
      end = index;
      break;
    }
  }
  if (end === -1) {
    issues.push({
      path,
      line: FRONTMATTER_LINE,
      column: 1,
      message: 'Definition Markdown frontmatter is missing its closing --- fence',
    });
    return null;
  }
  const yamlText = lines.slice(1, end).join('\n');
  const body = lines.slice(end + 1).join('\n');
  const parsed = readYaml(path, yamlText, issues, 1);
  if (!parsed.ok) return null;
  const value = parsed.value ?? {};
  if (!isRecord(value)) {
    issues.push({ path, line: FRONTMATTER_LINE, message: 'Frontmatter must be a YAML mapping' });
    return null;
  }
  return { data: value, body };
}

function validateAjv(
  document: SchemaDocument,
  value: unknown,
  path: string,
  issues: ValidationIssue[],
  line?: number,
): void {
  for (const message of validateDocument(document, value)) {
    issues.push({ path, line, column: line === undefined ? undefined : 1, message, keyword: 'schema' });
  }
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((entry): entry is string => typeof entry === 'string');
}

function parseAgentType(value: unknown): AgentType {
  const raw = asString(value)?.toUpperCase();
  if (!raw) return 'CUSTOM';
  if (raw === 'MAIN') return 'FOREMAN';
  return AGENT_TYPE_VALUES.has(raw) ? (raw as AgentType) : 'CUSTOM';
}

function compareIssues(a: ValidationIssue, b: ValidationIssue): number {
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  const lineDiff = (a.line ?? 0) - (b.line ?? 0);
  if (lineDiff !== 0) return lineDiff;
  return (a.column ?? 0) - (b.column ?? 0);
}

export function parseDefinitionTree(files: DefinitionFile[]): ParseResult {
  const issues: ValidationIssue[] = [];
  let definition: ParsedDefinition | null = null;

  try {
    const accepted: Array<{ file: DefinitionFile; cls: Classified }> = [];
    const seenPaths = new Set<string>();
    for (const file of files) {
      const problem = pathProblem(file.path);
      if (problem) {
        issues.push({ path: file.path, message: `Invalid definition path: ${problem}` });
        continue;
      }
      if (seenPaths.has(file.path)) {
        issues.push({ path: file.path, message: 'Duplicate definition path' });
        continue;
      }
      seenPaths.add(file.path);
      const basename = file.path.split('/').pop() ?? '';
      if (IGNORED_BASENAMES.has(basename)) continue;
      const cls = classify(file.path);
      if (!cls) {
        issues.push({ path: file.path, message: `Unrecognized definition file: ${file.path}` });
        continue;
      }
      accepted.push({ file, cls });
    }

    const ofKind = (kind: Kind) => accepted.filter((entry) => entry.cls.kind === kind);

    const factoryFiles = ofKind('factory');
    if (factoryFiles.length !== 1) {
      issues.push({
        path: 'factory.yaml',
        message: `Definition tree must contain exactly one factory.yaml (found ${factoryFiles.length})`,
      });
    }

    let factoryData: Record<string, unknown> | null = null;
    const factoryEntry = factoryFiles[0];
    if (factoryEntry) {
      const parsed = readYaml(factoryEntry.file.path, factoryEntry.file.content, issues);
      if (parsed.ok) {
        validateAjv('factory.schema.json', parsed.value, factoryEntry.file.path, issues);
        if (isRecord(parsed.value)) factoryData = parsed.value;
      }
    }

    const repositories = factoryData ? resolveRepositories(factoryData, issues) : [];

    if (factoryData) {
      const defaults = isRecord(factoryData.agentDefaults) ? factoryData.agentDefaults : {};
      if (isRecord(defaults.harness)) {
        const type = asString(defaults.harness.type);
        if (type && !SUPPORTED_HARNESSES.has(type)) {
          issues.push({
            path: 'factory.yaml',
            message: `Unsupported harness type '${type}' in agentDefaults (supported: ${[...SUPPORTED_HARNESSES].join(', ')})`,
          });
        }
      }
    }

    const runners: ParsedRunner[] = [];
    const runnerNames = new Set<string>();
    for (const entry of ofKind('runner')) {
      const parsed = readYaml(entry.file.path, entry.file.content, issues);
      if (!parsed.ok) continue;
      validateAjv('runner.schema.json', parsed.value, entry.file.path, issues);
      const data = isRecord(parsed.value) ? parsed.value : {};
      const platform = isRecord(data.platform) ? data.platform : {};
      const linux = isRecord(platform.linux) ? platform.linux : {};
      const mac = isRecord(platform.mac) ? platform.mac : {};
      const shape = isRecord(data.instanceShape) ? data.instanceShape : {};
      const setup = asStringArray(data.setupCommands) ?? [];
      const os = asString(platform.os) ?? 'linux';
      const arch = asString(platform.arch) ?? 'x86_64';
      const runner: ParsedRunner = {
        name: entry.cls.name,
        description: asString(data.description) ?? '',
        os: os === 'macos' || os === 'windows' ? os : 'linux',
        arch,
        vcpus: typeof shape.vcpus === 'number' ? shape.vcpus : DEFAULT_SHAPE.vcpus,
        memoryGb: typeof shape.memoryGb === 'number' ? shape.memoryGb : DEFAULT_SHAPE.memoryGb,
        setupCommands: setup,
      };
      const dockerImage = asString(linux.dockerImage);
      if (dockerImage !== undefined) runner.dockerImage = dockerImage;
      const macosVersion = asString(mac.version);
      if (macosVersion !== undefined) runner.macosVersion = macosVersion;
      runners.push(runner);
      runnerNames.add(runner.name);
    }

    const routers: ParsedRouter[] = [];
    const routerNames = new Set<string>();
    for (const entry of ofKind('router')) {
      const parsed = readYaml(entry.file.path, entry.file.content, issues);
      if (!parsed.ok) continue;
      validateAjv('router.schema.json', parsed.value, entry.file.path, issues);
      const data = isRecord(parsed.value) ? parsed.value : {};
      const router: ParsedRouter = {
        name: entry.cls.name,
        description: asString(data.name) ?? '',
        type: data.type === 'prompt' ? 'PROMPT' : 'COMPLEXITY',
        defaultModel: asString(data.default) ?? '',
        routing: data.routing ?? null,
        sourcePath: entry.file.path,
      };
      routers.push(router);
      routerNames.add(router.name);
    }

    const agents: ParsedAgent[] = [];
    const agentNames = new Set<string>();
    const agentFrontmatters: Array<{ path: string; data: Record<string, unknown> }> = [];
    for (const entry of ofKind('agent')) {
      const frontmatter = readFrontmatter(entry.file.path, entry.file.content, issues);
      if (!frontmatter) continue;
      const { data, body } = frontmatter;
      validateAjv('agent.schema.json', data, entry.file.path, issues, FRONTMATTER_LINE);
      agentFrontmatters.push({ path: entry.file.path, data });

      const settings: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(data)) {
        if (!AGENT_FIELD_KEYS.has(key)) settings[key] = value;
      }

      let harness: ParsedAgent['harness'];
      if (isRecord(data.harness)) {
        const type = asString(data.harness.type) ?? 'oz';
        harness = { ...data.harness, type };
      }

      const agent: ParsedAgent = {
        name: entry.cls.name,
        displayName: entry.cls.name,
        agentType: parseAgentType(data.agentType),
        description: asString(data.description) ?? '',
        instructions: body,
        settings,
      };
      const model = asString(data.model);
      if (model !== undefined) agent.model = model;
      if (harness) agent.harness = harness;
      const runner = asString(data.runner);
      if (runner !== undefined) agent.runner = runner;
      const environmentId = asString(data.environmentId);
      if (environmentId !== undefined) agent.environmentId = environmentId;
      const secrets = asStringArray(data.secrets);
      if (secrets) agent.secrets = secrets;
      if (isRecord(data.mcpServers)) {
        agent.mcpServers = data.mcpServers as Record<string, Record<string, unknown>>;
      }
      const spawnableBy = asStringArray(data.spawnableBy);
      if (spawnableBy) agent.spawnableBy = spawnableBy;

      agents.push(agent);
      agentNames.add(agent.name);
    }

    for (const { path, data } of agentFrontmatters) {
      if (data.model !== undefined && data.model !== null && data.harness !== undefined && data.harness !== null) {
        issues.push({
          path,
          message: 'An agent must declare either model or harness, never both',
        });
      }
      if (isRecord(data.harness)) {
        const type = asString(data.harness.type);
        if (type && !SUPPORTED_HARNESSES.has(type)) {
          issues.push({
            path,
            message: `Unsupported harness type '${type}' (supported: ${[...SUPPORTED_HARNESSES].join(', ')})`,
          });
        }
      }
      const runner = asString(data.runner);
      if (runner && !runnerNames.has(runner)) {
        issues.push({
          path,
          message: `Agent references unknown runner '${runner}'`,
        });
      }
      for (const spawn of asStringArray(data.spawnableBy) ?? []) {
        if (!agentNames.has(spawn)) {
          issues.push({
            path,
            message: `spawnableBy references unknown agent '${spawn}'`,
          });
        }
      }
    }

    const foremen = agents.filter((agent) => agent.agentType === 'FOREMAN');
    if (foremen.length !== 1) {
      issues.push({
        path: 'factory.yaml',
        message: `Factory must declare exactly one FOREMAN agent (found ${foremen.length})`,
      });
    }

    const skills: ParsedSkill[] = [];
    const scopeNames = new Map<string, Set<string>>();
    const registerSkill = (scope: string, skill: ParsedSkill) => {
      const names = scopeNames.get(scope) ?? new Set<string>();
      if (names.has(skill.name)) {
        issues.push({
          path: skill.sourcePath,
          message: `Duplicate skill name '${skill.name}' in the same scope`,
        });
      } else {
        names.add(skill.name);
      }
      scopeNames.set(scope, names);
    };

    for (const entry of accepted) {
      if (entry.cls.kind !== 'skill' && entry.cls.kind !== 'agent-skill') continue;
      const directory = entry.cls.kind === 'agent-skill' ? entry.cls.skill! : entry.cls.name;
      const frontmatter = readFrontmatter(entry.file.path, entry.file.content, issues);
      if (!frontmatter) continue;
      const { data, body } = frontmatter;
      const name = asString(data.name);
      const description = asString(data.description);
      if (!name) {
        issues.push({ path: entry.file.path, message: 'Skill frontmatter requires a non-empty name' });
      } else if (name !== directory) {
        issues.push({
          path: entry.file.path,
          message: `Skill name '${name}' must match its directory '${directory}'`,
        });
      }
      if (!description) {
        issues.push({
          path: entry.file.path,
          message: 'Skill frontmatter requires a non-empty description',
        });
      }
      if (body.trim().length === 0) {
        issues.push({ path: entry.file.path, message: 'Skill body must not be empty' });
      }
      const skill: ParsedSkill = {
        name: name ?? directory,
        description: description ?? '',
        content: body,
        agentName: entry.cls.kind === 'agent-skill' ? entry.cls.name : null,
        sourcePath: entry.file.path,
      };
      skills.push(skill);
      registerSkill(skill.agentName ?? '__factory__', skill);
    }

    const preserved: ParsedPreserved[] = [];
    const preserve = (
      path: string,
      document: SchemaDocument,
      data: Record<string, unknown>,
      body?: string,
    ) => {
      preserved.push({ path, document, data, body });
    };

    for (const entry of ofKind('automation')) {
      const frontmatter = readFrontmatter(entry.file.path, entry.file.content, issues);
      if (!frontmatter) continue;
      validateAjv('automation.schema.json', frontmatter.data, entry.file.path, issues, FRONTMATTER_LINE);
      const agent = asString(frontmatter.data.agent);
      if (agent && !agentNames.has(agent)) {
        issues.push({
          path: entry.file.path,
          message: `Automation references unknown agent '${agent}'`,
        });
      }
      preserve(entry.file.path, 'automation.schema.json', frontmatter.data, frontmatter.body);
    }

    for (const entry of ofKind('scorer')) {
      const frontmatter = readFrontmatter(entry.file.path, entry.file.content, issues);
      if (!frontmatter) continue;
      validateAjv('scorer.schema.json', frontmatter.data, entry.file.path, issues, FRONTMATTER_LINE);
      const referenced = frontmatter.data.agents;
      if (Array.isArray(referenced)) {
        for (const item of referenced) {
          const agent = typeof item === 'string' ? item : isRecord(item) ? asString(item.name) : undefined;
          if (agent && !agentNames.has(agent)) {
            issues.push({
              path: entry.file.path,
              message: `Scorer references unknown agent '${agent}'`,
            });
          }
        }
      }
      preserve(entry.file.path, 'scorer.schema.json', frontmatter.data);
    }

    for (const entry of ofKind('webhook')) {
      const parsed = readYaml(entry.file.path, entry.file.content, issues);
      if (!parsed.ok) continue;
      validateAjv('webhook.schema.json', parsed.value, entry.file.path, issues);
      preserve(entry.file.path, 'webhook.schema.json', isRecord(parsed.value) ? parsed.value : {});
    }

    for (const entry of ofKind('benchmark-suite')) {
      const parsed = readYaml(entry.file.path, entry.file.content, issues);
      if (!parsed.ok) continue;
      validateAjv('benchmark_suite.schema.json', parsed.value, entry.file.path, issues);
      preserve(entry.file.path, 'benchmark_suite.schema.json', isRecord(parsed.value) ? parsed.value : {});
    }

    for (const entry of ofKind('benchmark-task')) {
      const parsed = readYaml(entry.file.path, entry.file.content, issues);
      if (!parsed.ok) continue;
      validateAjv('benchmark_suite_task.schema.json', parsed.value, entry.file.path, issues);
      preserve(
        entry.file.path,
        'benchmark_suite_task.schema.json',
        isRecord(parsed.value) ? parsed.value : {},
      );
    }

    for (const router of routers) {
      const targets = routingTargets(router);
      for (const target of targets) {
        // A null target (or routing: null) inherits the router default.
        if (target === null) continue;
        if (target.trim().length === 0) {
          issues.push({ path: router.sourcePath, message: 'Router targets must be non-empty' });
        } else if (target === 'auto') {
          issues.push({
            path: router.sourcePath,
            message: `Router target '${target}' must name a concrete model, not 'auto'`,
          });
        } else if (routerNames.has(target)) {
          issues.push({
            path: router.sourcePath,
            message: `Router target '${target}' must name a concrete model, not another router`,
          });
        }
      }
      if (!router.defaultModel) {
        issues.push({ path: router.sourcePath, message: 'Router default must be non-empty' });
      } else if (router.defaultModel === 'auto') {
        issues.push({
          path: router.sourcePath,
          message: `Router default must name a concrete model, not 'auto'`,
        });
      } else if (routerNames.has(router.defaultModel)) {
        issues.push({
          path: router.sourcePath,
          message: `Router default must name a concrete model, not another router`,
        });
      }
    }

    if (factoryData) {
      definition = {
        factory: factoryData as unknown as ParsedDefinition['factory'],
        repositories,
        agents,
        skills,
        runners,
        routers,
        preserved,
        files,
      };
    }
  } catch (error) {
    issues.push({
      path: '',
      message: `Definition parsing failed: ${(error as Error).message}`,
    });
  }

  if (issues.length > 0) {
    issues.sort(compareIssues);
    return { ok: false, issues };
  }
  if (!definition) {
    return {
      ok: false,
      issues: [
        { path: 'factory.yaml', message: 'Definition tree must contain exactly one factory.yaml' },
      ],
    };
  }
  return { ok: true, definition };
}

function resolveRepositories(
  factoryData: Record<string, unknown>,
  issues: ValidationIssue[],
): ParsedRepository[] {
  const rawRepositories = Array.isArray(factoryData.repositories) ? factoryData.repositories : [];
  const codeForges = Array.isArray(factoryData.codeForges)
    ? factoryData.codeForges.filter((entry): entry is string => typeof entry === 'string')
    : DEFAULT_CODEFORGES;
  const repositories: ParsedRepository[] = [];
  const seen = new Set<string>();
  for (const raw of rawRepositories) {
    if (!isRecord(raw)) continue;
    const owner = asString(raw.owner) ?? '';
    const name = asString(raw.name) ?? '';
    let codeForge = asString(raw.codeForge);
    if (!codeForge) {
      if (codeForges.length === 1) {
        codeForge = codeForges[0]!;
      } else {
        issues.push({
          path: 'factory.yaml',
          message: `Repository ${owner}/${name} must declare codeForge because codeForges lists ${codeForges.length} forges`,
        });
        continue;
      }
    }
    const key = `${owner}\u0000${name}\u0000${codeForge}`;
    if (seen.has(key)) {
      issues.push({ path: 'factory.yaml', message: `Duplicate repository ${owner}/${name}` });
      continue;
    }
    seen.add(key);
    const repository: ParsedRepository = {
      owner,
      name,
      codeForge: codeForge as ParsedRepository['codeForge'],
    };
    const defaultBranch = asString(raw.defaultBranch);
    if (defaultBranch !== undefined) repository.defaultBranch = defaultBranch;
    repositories.push(repository);
  }
  return repositories;
}

function routingTargets(router: ParsedRouter): Array<string | null> {
  const routing = router.routing;
  if (routing === null || routing === undefined) return [];
  if (Array.isArray(routing)) {
    return routing.map((item) => {
      if (typeof item === 'string') return item;
      if (isRecord(item)) return asString(item.model) ?? null;
      return null;
    });
  }
  if (isRecord(routing)) {
    return Object.values(routing).map((value) => asString(value) ?? null);
  }
  return [];
}
