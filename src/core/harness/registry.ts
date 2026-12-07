import { loadConfig, type Config } from '../../shared/config';
import { binaryOnPath, probeHarnessSync, type ProbeConfig } from '../live/probe';
import { DemoHarness } from './demo';
import { createAnthropicHarness } from './live/anthropic';
import { createCliHarness, type CliHarnessId } from './live/cli';
import { createOpenAIHarness } from './live/openai';
import { createLiveStub } from './live-stub';
import type { Harness } from './types';

type LiveHarnessId = CliHarnessId | 'openai' | 'anthropic';

const LIVE_LABELS: Record<LiveHarnessId, string> = {
  openai: 'OpenAI-compatible',
  anthropic: 'Anthropic',
  'claude-code': 'Claude Code',
  codex: 'Codex',
};

function isLiveHarnessId(id: string): id is LiveHarnessId {
  return id in LIVE_LABELS;
}

export interface HarnessSelectionOptions {
  /** Defaults to `config.liveMode`, then `loadConfig().liveMode`. */
  liveMode?: boolean;
  /** Passed through to the live harness so it reads the caller's config, not `process.env`. */
  config?: Config;
}

export interface HarnessAvailabilityOptions {
  /** Defaults to `loadConfig()`. */
  config?: ProbeConfig;
  /** Defaults to resolving `binary` against `process.env.PATH`. */
  isOnPath?: (binary: string) => boolean;
}

function createLiveHarness(id: LiveHarnessId, config: Config | undefined): Harness {
  const options = config ? { config } : {};
  switch (id) {
    case 'openai':
      return createOpenAIHarness(options);
    case 'anthropic':
      return createAnthropicHarness(options);
    case 'claude-code':
    case 'codex':
      return createCliHarness(id, options);
  }
}

/**
 * Resolves a harness by id. `demo` is the default. A live id returns its real
 * implementation only when live mode is on; otherwise it returns a stub that
 * reports unavailable and refuses to run, so a misconfigured agent fails loudly
 * instead of quietly running the demo or touching the network.
 */
export function getHarness(
  id: string | null | undefined,
  options: HarnessSelectionOptions = {},
): Harness {
  const key = id ?? 'demo';
  if (key === 'demo') return new DemoHarness();
  if (!isLiveHarnessId(key)) return createLiveStub('openai', `Unknown harness "${key}"`);
  const liveMode = options.liveMode ?? options.config?.liveMode ?? loadConfig().liveMode;
  if (!liveMode) return createLiveStub(key, LIVE_LABELS[key]);
  return createLiveHarness(key, options.config);
}

/**
 * Synchronous availability, for a caller that must decide before it enqueues
 * anything. Delegates to the credential/CLI probe. Live mode is checked first
 * so an off switch never reaches the filesystem.
 */
export function isHarnessAvailable(
  id: string | null | undefined,
  options: HarnessAvailabilityOptions = {},
): boolean {
  const key = id ?? 'demo';
  if (key === 'demo') return true;
  const config = options.config ?? loadConfig();
  if (!config.liveMode) return false;
  return probeHarnessSync(key, {
    config,
    isOnPath: options.isOnPath ?? ((binary) => binaryOnPath(binary, process.env.PATH)),
  }).available;
}
