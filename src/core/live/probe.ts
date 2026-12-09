import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { Config } from '../../shared/config';

export interface ProbeResult {
  available: boolean;
  reason?: string;
}

/**
 * The config fields the probe reads. `Config` satisfies this structurally, so
 * callers pass the config they already hold rather than letting the module
 * reach into `process.env`.
 */
export type ProbeConfig = Pick<
  Config,
  'liveMode' | 'openaiApiKey' | 'anthropicApiKey' | 'openhandsApiKey' | 'githubToken'
>;

export interface ProbeDeps {
  config: ProbeConfig;
  /** True when `binary` resolves to an executable file on PATH. */
  isOnPath: (binary: string) => boolean;
}

const LIVE_OFF_REASON =
  'Live mode is off; set LIVE_MODE=true to enable live harnesses, the live judge, and outbound sends.';

function available(): ProbeResult {
  return { available: true };
}

function unavailable(reason: string): ProbeResult {
  return { available: false, reason };
}

/**
 * Resolves `binary` against a PATH value. The PATH is a parameter so a caller
 * (and a test) can supply its own instead of mutating the process environment.
 */
export function binaryOnPath(binary: string, pathValue: string | undefined): boolean {
  if (!pathValue) return false;
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    try {
      accessSync(join(dir, binary), constants.X_OK);
      return true;
    } catch {
      // Not an executable in this directory; keep looking.
    }
  }
  return false;
}

/**
 * Probes one harness without touching the network. `demo` is always available;
 * every live id is unavailable while `LIVE_MODE` is off, regardless of whether
 * its credentials happen to be configured.
 *
 * Synchronous because the probe only reads config and the filesystem; callers
 * that must decide before enqueuing (the harness registry) cannot await.
 */
export function probeHarnessSync(id: string, deps: ProbeDeps): ProbeResult {
  const { config, isOnPath } = deps;

  if (id === 'demo') return available();
  if (!config.liveMode) return unavailable(LIVE_OFF_REASON);

  if (id === 'openai') {
    return config.openaiApiKey
      ? available()
      : unavailable('OPENAI_API_KEY is not set; configure it to run the OpenAI-compatible harness.');
  }
  if (id === 'anthropic') {
    return config.anthropicApiKey
      ? available()
      : unavailable('ANTHROPIC_API_KEY is not set; configure it to run the Anthropic harness.');
  }
  if (id === 'openhands') {
    if (!config.openhandsApiKey) {
      return unavailable('OPENHANDS_API_KEY is not set; configure it to run the OpenHands harness.');
    }
    return config.githubToken
      ? available()
      : {
          available: true,
          reason:
            'OPENHANDS_API_KEY is set; GITHUB_TOKEN is not, so the harness can only fetch public repositories.',
        };
  }
  if (id === 'claude-code') {
    return isOnPath('claude')
      ? available()
      : unavailable(
          'The `claude` binary is not on PATH; install Claude Code and make sure `claude` is executable on PATH.',
        );
  }
  if (id === 'codex') {
    return isOnPath('codex')
      ? available()
      : unavailable(
          'The `codex` binary is not on PATH; install the Codex CLI and make sure `codex` is executable on PATH.',
        );
  }

  return unavailable(`Unknown harness "${id}".`);
}

/** Async view of {@link probeHarnessSync}, for callers that can await. */
export async function probeHarness(id: string, deps: ProbeDeps): Promise<ProbeResult> {
  return probeHarnessSync(id, deps);
}

/**
 * Probes the live judge. It uses the OpenAI-compatible chat-completions path,
 * so it is ready when `OPENAI_API_KEY` is configured and live mode is on.
 */
export async function probeJudge(deps: ProbeDeps): Promise<ProbeResult> {
  if (!deps.config.liveMode) return unavailable(LIVE_OFF_REASON);
  return deps.config.openaiApiKey
    ? available()
    : unavailable('OPENAI_API_KEY is not set; configure it to run the live judge.');
}
