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

/** Reads the repository's `factory.config.json`; a missing or invalid file is empty. */
export function readFactoryConfig(root: string): FactoryConfig {
  const path = join(root, 'factory.config.json');
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as FactoryConfig;
  } catch {
    return {};
  }
}
