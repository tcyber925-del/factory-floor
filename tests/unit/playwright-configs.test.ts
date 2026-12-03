import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

interface TsConfig {
  include?: string[];
}

const tsconfig = JSON.parse(readFileSync('tsconfig.json', 'utf8')) as TsConfig;
const include = tsconfig.include ?? [];

/** Every Playwright config lives in the repository root. */
function playwrightConfigs(): string[] {
  return readdirSync('.')
    .filter((name) => name.startsWith('playwright.') && name.endsWith('.config.ts'))
    .sort();
}

describe('tsconfig include', () => {
  it('type-checks every Playwright config', () => {
    const configs = playwrightConfigs();
    expect(configs.length, 'no Playwright configs found').toBeGreaterThan(0);

    const missing = configs.filter((name) => !include.includes(name));
    expect(missing, `add these to tsconfig.json include: ${missing.join(', ')}`).toEqual([]);
  });
});
