import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { decodeKey } from './keys';

const emptyToUndefined = (value: unknown) => (value === '' || value === undefined ? undefined : value);
const optionalString = z.preprocess(emptyToUndefined, z.string().optional());
const optionalUrl = z.preprocess(emptyToUndefined, z.string().url().optional());
const databaseUrl = z.preprocess(
  (value) => (typeof value === 'string' ? value.trim() || undefined : value),
  z.string().default('file:./data/factory.db'),
);
const optionalPort = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(1).max(65535).optional(),
);
const bool = (defaultValue: boolean) =>
  z.preprocess(
    (value) =>
      value === undefined || value === ''
        ? defaultValue
        : value === true || value === 'true' || value === '1',
    z.boolean(),
  );

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: optionalPort,
  HOST: optionalString,
  APP_URL: optionalUrl,
  TRUSTED_ORIGINS: optionalString,
  DATABASE_URL: databaseUrl,
  SESSION_SECRET: optionalString,
  FACTORY_SECRET_KEY: optionalString,
  DEMO_MODE: bool(true),
  TRUST_PROXY: bool(false),
  ALLOW_AGENT_COMMANDS: bool(true),
  HARNESS_DEMO_SPEED: z.coerce.number().positive().default(1),
  KEEP_WORKSPACES: bool(false),
  /**
   * Gates live harnesses, the live judge, and outbound sends. Off by default:
   * an unset switch must never silently spend money or touch the network.
   */
  LIVE_MODE: bool(false),
  OPENAI_BASE_URL: optionalUrl,
  OPENAI_API_KEY: optionalString,
  OPENAI_MODEL: optionalString,
  ANTHROPIC_API_KEY: optionalString,
  ANTHROPIC_MODEL: optionalString,
  OPENHANDS_BASE_URL: optionalUrl,
  OPENHANDS_API_KEY: optionalString,
  GITHUB_TOKEN: optionalString,
  GITHUB_WEBHOOK_SECRET: optionalString,
  SLACK_SIGNING_SECRET: optionalString,
  SLACK_BOT_TOKEN: optionalString,
  LINEAR_API_KEY: optionalString,
  LINEAR_WEBHOOK_SECRET: optionalString,
  JIRA_WEBHOOK_SECRET: optionalString,
  GITLAB_TOKEN: optionalString,
  GITLAB_WEBHOOK_SECRET: optionalString,
  AZURE_DEVOPS_TOKEN: optionalString,
  AZURE_DEVOPS_WEBHOOK_SECRET: optionalString,
  JIRA_API_TOKEN: optionalString,
  JIRA_BASE_URL: optionalUrl,
  TEAMS_WEBHOOK_URL: optionalUrl,
});

export interface Config {
  env: 'development' | 'test' | 'production';
  isProduction: boolean;
  port: number;
  host: string;
  appUrl: string;
  /** Additional browser origins allowed to mutate a session (proxy/alternate host). */
  trustedOrigins: string[];
  dbPath: string;
  dataDir: string;
  demoMode: boolean;
  /**
   * Whether the API trusts the proxy headers: `X-Forwarded-For` when it
   * resolves the client address, and `X-Forwarded-Proto`/`-Host`/`-Port` when it
   * matches a browser `Origin`. Off by default: those headers are
   * client-supplied otherwise, and the client address feeds the login rate
   * limit. Enable it only behind a proxy that overwrites the headers.
   */
  trustProxy: boolean;
  allowAgentCommands: boolean;
  demoSpeed: number;
  keepWorkspaces: boolean;
  /**
   * Opt-in switch for the live harnesses, the live judge, and outbound sends.
   * Off by default; when false every live path behaves exactly as it does in
   * demo mode.
   */
  liveMode: boolean;
  /**
   * Wall-clock budget for one run. Also the stale-run recovery threshold, so a
   * run killed by a crash is reclaimed on the same schedule.
   */
  runTimeoutMs: number;
  sessionSecret?: string;
  secretKey?: string;
  openaiBaseUrl?: string;
  openaiApiKey?: string;
  openaiModel?: string;
  anthropicApiKey?: string;
  anthropicModel?: string;
  openhandsBaseUrl?: string;
  openhandsApiKey?: string;
  githubToken?: string;
  githubWebhookSecret?: string;
  slackSigningSecret?: string;
  slackBotToken?: string;
  linearApiKey?: string;
  linearWebhookSecret?: string;
  jiraWebhookSecret?: string;
  gitlabToken?: string;
  gitlabWebhookSecret?: string;
  azureDevOpsToken?: string;
  azureDevOpsWebhookSecret?: string;
  jiraApiToken?: string;
  jiraBaseUrl?: string;
  teamsWebhookUrl?: string;
}

/**
 * Every value that must never reach a log, an audit row, a stored verdict or a
 * response body. Kept next to the fields themselves so a new credential cannot
 * be added without appearing here.
 */
export const SECRET_FIELDS = [
  'sessionSecret',
  'secretKey',
  'openaiApiKey',
  'anthropicApiKey',
  'openhandsApiKey',
  'githubToken',
  'githubWebhookSecret',
  'slackSigningSecret',
  'slackBotToken',
  'linearApiKey',
  'linearWebhookSecret',
  'jiraWebhookSecret',
  'jiraApiToken',
  'gitlabToken',
  'gitlabWebhookSecret',
  'azureDevOpsToken',
  'azureDevOpsWebhookSecret',
  'teamsWebhookUrl',
] as const;

export type SecretField = (typeof SECRET_FIELDS)[number];

export function secretValues(config: Partial<Pick<Config, SecretField>>): string[] {
  return SECRET_FIELDS.map((field) => config[field]).filter(
    (value): value is string => typeof value === 'string' && value !== '',
  );
}

export type RuntimeConfig = Config & { sessionSecret: string; secretKey: string };

function resolveDataDir(dbPath: string): string {
  if (dbPath === ':memory:') return resolve('./data');
  const dir = dirname(dbPath);
  return dir === '.' ? resolve('./data') : resolve(dir);
}

function parseTrustedOrigins(value: string | undefined): string[] {
  if (!value) return [];
  const origins = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      let url: URL;
      try {
        url = new URL(entry);
      } catch {
        throw new Error('TRUSTED_ORIGINS entries must be valid http(s) origins');
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error('TRUSTED_ORIGINS entries must use http or https');
      }
      if (url.username !== '' || url.password !== '') {
        throw new Error('TRUSTED_ORIGINS entries must not contain credentials');
      }
      if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
        throw new Error('TRUSTED_ORIGINS entries must be origins without a path');
      }
      return url.origin;
    });
  return [...new Set(origins)];
}

/**
 * A production server with demo mode off and a loopback APP_URL cannot match the
 * public browser origin. TRUSTED_ORIGINS or TRUST_PROXY can unblock mutations,
 * but the value is still wrong for generated links, so the warning stands.
 */
export function loopbackAppUrlWarning(
  config: Pick<Config, 'isProduction' | 'demoMode' | 'appUrl'>,
): string | null {
  // A local `npm start` smoke run is demo mode on loopback by design; the
  // warning is for a deployment that is supposed to be reachable.
  if (config.demoMode) return null;
  return loopbackAppUrlError(config);
}

/**
 * A production server whose APP_URL is loopback cannot match the browser origin
 * of a hosted deployment, in demo mode or not.
 */
export function loopbackAppUrlError(
  config: Pick<Config, 'isProduction' | 'appUrl'>,
): string | null {
  if (!config.isProduction || loopbackAppUrlHost(config.appUrl) === null) return null;
  return 'APP_URL is loopback in a production deployment; set APP_URL to the public origin. TRUSTED_ORIGINS and TRUST_PROXY do not clear this warning.';
}

/** The hostname when `appUrl` names a loopback address, else null. */
export function loopbackAppUrlHost(appUrl: string): string | null {
  let hostname: string;
  try {
    hostname = new URL(appUrl).hostname.replace(/\.$/, '').toLowerCase();
  } catch {
    return null;
  }
  const loopback =
    hostname === 'localhost' ||
    hostname === '0.0.0.0' ||
    hostname === '::1' ||
    hostname === '[::1]' ||
    /^127\.\d+\.\d+\.\d+$/.test(hostname);
  return loopback ? hostname : null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.parse(env);
  const isProduction = parsed.NODE_ENV === 'production';
  const port = parsed.PORT ?? (isProduction ? 3000 : 3001);
  // The API is local-first: it binds to loopback unless HOST says otherwise.
  const host = parsed.HOST ?? '127.0.0.1';
  const appUrl = parsed.APP_URL ?? (isProduction ? 'http://localhost:3000' : 'http://localhost:5173');
  const trustedOrigins = parseTrustedOrigins(parsed.TRUSTED_ORIGINS);
  const dbPath = parsed.DATABASE_URL.replace(/^file:/, '') || './data/factory.db';
  const dataDir = resolveDataDir(dbPath);

  if (parsed.SESSION_SECRET && parsed.SESSION_SECRET.length < 16) {
    throw new Error('SESSION_SECRET must be at least 16 characters');
  }
  if (parsed.FACTORY_SECRET_KEY) decodeKey(parsed.FACTORY_SECRET_KEY);
  if (!parsed.DEMO_MODE) {
    if (!parsed.SESSION_SECRET) throw new Error('SESSION_SECRET is required when DEMO_MODE=false');
    if (!parsed.FACTORY_SECRET_KEY) throw new Error('FACTORY_SECRET_KEY is required when DEMO_MODE=false');
  }

  return {
    env: parsed.NODE_ENV,
    isProduction,
    port,
    host,
    appUrl,
    trustedOrigins,
    dbPath,
    dataDir,
    demoMode: parsed.DEMO_MODE,
    trustProxy: parsed.TRUST_PROXY,
    allowAgentCommands: parsed.ALLOW_AGENT_COMMANDS,
    demoSpeed: parsed.HARNESS_DEMO_SPEED,
    keepWorkspaces: parsed.KEEP_WORKSPACES,
    liveMode: parsed.LIVE_MODE,
    runTimeoutMs: parsed.DEMO_MODE ? 15 * 60_000 : 60 * 60_000,
    sessionSecret: parsed.SESSION_SECRET,
    secretKey: parsed.FACTORY_SECRET_KEY,
    openaiBaseUrl: parsed.OPENAI_BASE_URL,
    openaiApiKey: parsed.OPENAI_API_KEY,
    openaiModel: parsed.OPENAI_MODEL,
    anthropicApiKey: parsed.ANTHROPIC_API_KEY,
    anthropicModel: parsed.ANTHROPIC_MODEL,
    openhandsBaseUrl: parsed.OPENHANDS_BASE_URL,
    openhandsApiKey: parsed.OPENHANDS_API_KEY,
    githubToken: parsed.GITHUB_TOKEN,
    githubWebhookSecret: parsed.GITHUB_WEBHOOK_SECRET,
    slackSigningSecret: parsed.SLACK_SIGNING_SECRET,
    slackBotToken: parsed.SLACK_BOT_TOKEN,
    linearApiKey: parsed.LINEAR_API_KEY,
    linearWebhookSecret: parsed.LINEAR_WEBHOOK_SECRET,
    jiraWebhookSecret: parsed.JIRA_WEBHOOK_SECRET,
    gitlabToken: parsed.GITLAB_TOKEN,
    gitlabWebhookSecret: parsed.GITLAB_WEBHOOK_SECRET,
    azureDevOpsToken: parsed.AZURE_DEVOPS_TOKEN,
    azureDevOpsWebhookSecret: parsed.AZURE_DEVOPS_WEBHOOK_SECRET,
    jiraApiToken: parsed.JIRA_API_TOKEN,
    jiraBaseUrl: parsed.JIRA_BASE_URL,
    teamsWebhookUrl: parsed.TEAMS_WEBHOOK_URL,
  };
}

function readOrCreate(path: string, generate: () => string): string {
  const existing = existsSync(path) ? readFileSync(path, 'utf8').trim() : '';
  if (existing) return existing;
  const value = generate();
  writeFileSync(path, `${value}\n`, { mode: 0o600 });
  return value;
}

export function ensureRuntimeSecrets(config: Config): RuntimeConfig {
  if (!config.demoMode) {
    if (!config.sessionSecret) throw new Error('SESSION_SECRET is required when DEMO_MODE=false');
    if (!config.secretKey) throw new Error('FACTORY_SECRET_KEY is required when DEMO_MODE=false');
    if (config.sessionSecret.length < 16) throw new Error('SESSION_SECRET must be at least 16 characters');
    decodeKey(config.secretKey);
    return { ...config, sessionSecret: config.sessionSecret, secretKey: config.secretKey };
  }

  mkdirSync(config.dataDir, { recursive: true });
  const sessionSecret =
    config.sessionSecret ??
    readOrCreate(join(config.dataDir, 'demo-session-secret'), () => randomBytes(32).toString('base64url'));
  const secretKey =
    config.secretKey ??
    readOrCreate(join(config.dataDir, 'demo-factory-secret'), () => randomBytes(32).toString('base64'));
  if (sessionSecret.length < 16) throw new Error('SESSION_SECRET must be at least 16 characters');
  decodeKey(secretKey);
  return { ...config, sessionSecret, secretKey };
}
