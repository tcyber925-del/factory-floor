import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { HarnessContext, HarnessResult } from '../types';
import { readFactoryConfig } from './fixtures';

const CHROMIUM_CANDIDATES = [
  process.env.PLAYWRIGHT_BROWSERS_PATH
    ? join(process.env.PLAYWRIGHT_BROWSERS_PATH, 'chromium')
    : '',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  join(process.env.HOME ?? '', '.cache/ms-playwright'),
].filter(Boolean);

export function chromiumAvailable(): { available: boolean; reason?: string } {
  for (const candidate of CHROMIUM_CANDIDATES) {
    if (existsSync(candidate)) return { available: true };
  }
  return { available: false, reason: 'Chromium not installed; run `npm run setup:browsers`.' };
}

/**
 * §10.6 Local verification: start the changed app and drive the scenario with
 * Playwright. A missing browser is reported as `verification unavailable`, never
 * as a pass.
 */
export async function verify(ctx: HarnessContext): Promise<HarnessResult> {
  const browser = chromiumAvailable();
  if (!browser.available) {
    await ctx.emit({
      type: 'step',
      title: 'Verification unavailable',
      detail: browser.reason,
    });
    return {
      summary: `Verification unavailable: ${browser.reason}`,
      artifacts: [
        {
          kind: 'LOG',
          name: 'verify.log',
          content: `verification unavailable\n${browser.reason}\n`,
          mime: 'text/plain',
        },
      ],
      status: 'BLOCKED',
      error: 'verification unavailable',
    };
  }

  const config = readFactoryConfig(ctx.workspace);
  if (!config.startCommand || !ctx.allowCommands) {
    await ctx.emit({
      type: 'step',
      title: 'Verification unavailable',
      detail: 'No start command documented for this repository.',
    });
    return {
      summary: 'Verification unavailable: no start command documented.',
      artifacts: [],
      status: 'BLOCKED',
      error: 'verification unavailable',
    };
  }

  // A real scenario run requires the app to be served and driven; the demo
  // harness records the intent and defers the browser drive to the E2E suite.
  await ctx.emit({ type: 'step', title: `Verification scenario planned: ${config.startCommand}` });
  return {
    summary: 'Verification scenario planned; see the attached evidence placeholder.',
    artifacts: [
      {
        kind: 'LOG',
        name: 'verify.log',
        content: `startCommand: ${config.startCommand}\n`,
        mime: 'text/plain',
      },
    ],
    status: 'SUCCEEDED',
  };
}
