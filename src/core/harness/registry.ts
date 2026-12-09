import { loadConfig, type Config } from '../../shared/config';
import { normalizeHarness } from '../defaults';
import { binaryOnPath, probeHarnessSync, type ProbeConfig } from '../live/probe';
import { DemoHarness } from './demo';
import { createAnthropicHarness } from './live/anthropic';
import { createCliHarness, type CliHarnessId } from './live/cli';
import { createOpenAIHarness } from './live/openai';
import { createOpenHandsHarness } from './live/openhands';
import { createLiveStub } from './live-stub';
import type { Harness } from './types';

type LiveHarnessId = CliHarnessId | 'openai' | 'anthropic' | 'openhands';

const LIVE_LABELS: Record<LiveHarnessId, string> = {
  openai: 'OpenAI-compatible',
  anthropic: 'Anthropic',
  openhands: 'OpenHands Cloud',
  'claude-code': 'Claude Code',
  codex: 'Codex',
};

function isLiveHarnessId(id: string): id is LiveHarnessId {
  // `in` would also match inherited names such as `constructor`.
  return Object.hasOwn(LIVE_LABELS, id);
}

export interface HarnessSelectionOptions {
  /** Defaults to `config.liveMode`, then the ambient `LIVE_MODE`. */
  liveMode?: boolean;
  /** Passed through to the live harness so it reads the caller's config, not `process.env`. */
  config?: Config;
}

export interface HarnessAvailabilityOptions {
  /** Defaults to the ambient config. */
  config?: ProbeConfig;
  /** Defaults to resolving `binary` against `process.env.PATH`. */
  isOnPath?: (binary: string) => boolean;
}

/** Ambient config is a fallback only; a malformed environment must not crash a resolver. */
function ambientConfig(): Config | undefined {
  try {
    return loadConfig();
  } catch {
    return undefined;
  }
}

function createLiveHarness(id: LiveHarnessId, config: Config | undefined): Harness {
  const options = config ? { config } : {};
  if (id === 'openai') return createOpenAIHarness(options);
  if (id === 'anthropic') return createAnthropicHarness(options);
  if (id === 'openhands') return createOpenHandsHarness(options);
  return createCliHarness(id, options);
}

/**
 * Resolves a harness by id. `demo` is the default. Definition aliases (`oz`,
 * `claude`) normalize to the runtime ids. A live id returns its real
 * implementation only when live mode is on; otherwise it returns a stub that
 * reports unavailable and refuses to run, so a misconfigured agent fails loudly
 * instead of quietly running the demo or touching the network.
 */
export function getHarness(
  id: string | null | undefined,
  options: HarnessSelectionOptions = {},
): Harness {
  const key = normalizeHarness(id ?? 'demo');
  if (key === 'demo') return new DemoHarness();
  if (!isLiveHarnessId(key)) {
    return createLiveStub('unknown', `Unknown harness "${key}"`, `Unknown harness "${key}".`);
  }
  const config = options.config;
  const liveMode = options.liveMode ?? config?.liveMode ?? ambientConfig()?.liveMode ?? false;
  if (!liveMode) return createLiveStub(key, LIVE_LABELS[key]);
  return createLiveHarness(key, config);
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
  const key = normalizeHarness(id ?? 'demo');
  if (key === 'demo') return true;
  const config = options.config ?? ambientConfig();
  if (!config?.liveMode) return false;
  return probeHarnessSync(key, {
    config,
    isOnPath: options.isOnPath ?? ((binary) => binaryOnPath(binary, process.env.PATH)),
  }).available;
}
