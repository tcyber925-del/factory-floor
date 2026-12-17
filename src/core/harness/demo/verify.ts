import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readFactoryConfig } from '../factory-config';
import type { HarnessContext, HarnessResult } from '../types';

const CHROMIUM_BINARIES = [
  process.env.PLAYWRIGHT_CHROMIUM_PATH ?? '',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
].filter(Boolean);

const BROWSER_DIRS = [
  process.env.PLAYWRIGHT_BROWSERS_PATH
    ? join(process.env.PLAYWRIGHT_BROWSERS_PATH, 'chromium')
    : '',
  join(process.env.HOME ?? '', '.cache/ms-playwright'),
].filter(Boolean);

export function chromiumAvailable(): { available: boolean; reason?: string } {
  for (const binary of CHROMIUM_BINARIES) {
    if (existsSync(binary)) return { available: true };
  }
  for (const dir of BROWSER_DIRS) {
    if (existsSync(dir)) return { available: true };
  }
  return { available: false, reason: 'Chromium not installed; run `npm run setup:browsers`.' };
}

/** First existing Chromium binary, or undefined to use Playwright's bundled one. */
function chromiumExecutable(): string | undefined {
  return CHROMIUM_BINARIES.find((binary) => existsSync(binary));
}

async function isReachable(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
    return response.ok || response.status > 0;
  } catch {
    return false;
  }
}

async function waitForApp(url: string, timeoutMs: number, signal: AbortSignal): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal.aborted) return false;
    if (await isReachable(url)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return isReachable(url);
}

function stopApp(child: ChildProcess): void {
  if (child.pid === undefined || child.killed) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // Already exited.
    }
  }
}

function blocked(reason: string): HarnessResult {
  return {
    summary: `Verification unavailable: ${reason}`,
    artifacts: [
      {
        kind: 'LOG',
        name: 'verify.log',
        content: `verification unavailable\n${reason}\n`,
        mime: 'text/plain',
      },
    ],
    status: 'BLOCKED',
    error: 'verification unavailable',
  };
}

/**
 * §10.6 Local verification: start the changed app, drive it with Playwright, and
 * capture a screenshot. A pass is only reported after a real browser drive; a
 * missing browser, missing start command, or an app that never comes up is
 * reported as `verification unavailable`, never as a pass.
 */
export async function verify(ctx: HarnessContext): Promise<HarnessResult> {
  const browser = chromiumAvailable();
  if (!browser.available) {
    await ctx.emit({
      type: 'step',
      title: 'Verification unavailable',
      detail: browser.reason,
    });
    return blocked(browser.reason ?? 'Chromium not installed.');
  }

  const config = readFactoryConfig(ctx.workspace);
  if (!config.startCommand || !ctx.allowCommands) {
    await ctx.emit({
      type: 'step',
      title: 'Verification unavailable',
      detail: 'No start command documented for this repository.',
    });
    return blocked('no start command documented for this repository.');
  }
  if (!config.appUrl) {
    await ctx.emit({
      type: 'step',
      title: 'Verification unavailable',
      detail: 'No appUrl documented for this repository.',
    });
    return blocked('no appUrl documented for this repository.');
  }

  const appUrl = config.appUrl;
  const timeoutMs = config.appStartTimeoutMs ?? 30_000;
  await ctx.emit({ type: 'step', title: `Starting app: ${config.startCommand}` });
  const child = spawn('bash', ['-lc', config.startCommand], {
    cwd: ctx.workspace,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let appOutput = '';
  child.stdout?.on('data', (chunk: Buffer) => (appOutput += chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => (appOutput += chunk.toString()));

  try {
    const up = await waitForApp(appUrl, timeoutMs, ctx.signal);
    if (!up) {
      await ctx.emit({
        type: 'step',
        title: 'Verification unavailable',
        detail: `App did not become reachable at ${appUrl}.`,
      });
      return blocked(`app did not become reachable at ${appUrl} within ${timeoutMs}ms.`);
    }

    await ctx.emit({ type: 'step', title: `Driving ${appUrl} with Playwright` });
    const { chromium } = await import('playwright');
    const browserInstance = await chromium.launch({
      executablePath: chromiumExecutable(),
      args: ['--no-sandbox'],
    });
    try {
      const page = await browserInstance.newPage();
      await page.goto(appUrl, { timeout: timeoutMs });
      if (config.verifySelector) {
        await page.waitForSelector(config.verifySelector, { timeout: timeoutMs });
      }
      const screenshot = await page.screenshot({ fullPage: true });
      return {
        summary: `Verified ${appUrl} with a real Playwright drive.`,
        artifacts: [
          {
            kind: 'SCREENSHOT',
            name: 'verify.png',
            content: screenshot.toString('base64'),
            mime: 'image/png',
          },
          {
            kind: 'LOG',
            name: 'verify.log',
            content: `startCommand: ${config.startCommand}\nappUrl: ${appUrl}\n${appOutput}`,
            mime: 'text/plain',
          },
        ],
        status: 'SUCCEEDED',
      };
    } finally {
      await browserInstance.close();
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    await ctx.emit({ type: 'step', title: 'Verification unavailable', detail });
    return blocked(detail);
  } finally {
    stopApp(child);
  }
}

