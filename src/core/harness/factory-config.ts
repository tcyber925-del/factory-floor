import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface FactoryConfig {
  testCommand?: string;
  lintCommand?: string;
  buildCommand?: string;
  startCommand?: string;
  appUrl?: string;
  verifySelector?: string;
  appStartTimeoutMs?: number;
  /** Opt in to committing the spec into the target repo and opening a spec PR. */
  specPullRequest?: boolean;
}

const STRING_FIELDS = [
  'testCommand',
  'lintCommand',
  'buildCommand',
  'startCommand',
  'appUrl',
  'verifySelector',
] as const;

/** Parses a `factory.config.json` body; invalid JSON or a non-object is empty. */
export function parseFactoryConfig(raw: string): FactoryConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
  const record = parsed as Record<string, unknown>;
  const config: FactoryConfig = {};
  for (const field of STRING_FIELDS) {
    if (typeof record[field] === 'string') config[field] = record[field];
  }
  if (
    typeof record.appStartTimeoutMs === 'number' &&
    Number.isFinite(record.appStartTimeoutMs) &&
    record.appStartTimeoutMs > 0
  ) {
    config.appStartTimeoutMs = record.appStartTimeoutMs;
  }
  if (typeof record.specPullRequest === 'boolean') {
    config.specPullRequest = record.specPullRequest;
  }
  return config;
}

/** Reads the repository's `factory.config.json`; a missing or invalid file is empty. */
export function readFactoryConfig(root: string): FactoryConfig {
  const path = join(root, 'factory.config.json');
  if (!existsSync(path)) return {};
  try {
    return parseFactoryConfig(readFileSync(path, 'utf8'));
  } catch {
    return {};
  }
}
