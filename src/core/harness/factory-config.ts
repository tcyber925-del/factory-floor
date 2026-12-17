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
}

const STRING_FIELDS = [
  'testCommand',
  'lintCommand',
  'buildCommand',
  'startCommand',
  'appUrl',
  'verifySelector',
] as const;

/** Reads the repository's `factory.config.json`; a missing or invalid file is empty. */
export function readFactoryConfig(root: string): FactoryConfig {
  const path = join(root, 'factory.config.json');
  if (!existsSync(path)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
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
    return config;
  } catch {
    return {};
  }
}
