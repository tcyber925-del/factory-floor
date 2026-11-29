import { DemoHarness } from './demo';
import { createLiveStub } from './live-stub';
import type { Harness } from './types';

const LIVE_LABELS: Record<string, string> = {
  openai: 'OpenAI-compatible',
  anthropic: 'Anthropic',
  'claude-code': 'Claude Code',
  codex: 'Codex',
};

/**
 * Resolves a harness by id. `demo` is the default; the live ids return a stub
 * that reports unavailable until Phase 6, so a misconfigured agent fails loudly
 * instead of quietly running the demo.
 */
export function getHarness(id: string | null | undefined): Harness {
  const key = id ?? 'demo';
  if (key === 'demo') return new DemoHarness();
  const label = LIVE_LABELS[key];
  if (label) return createLiveStub(key as 'openai' | 'anthropic' | 'claude-code' | 'codex', label);
  return createLiveStub('openai', `Unknown harness "${key}"`);
}

/**
 * Synchronous availability, for a caller that must decide before it enqueues
 * anything. `isAvailable()` is async so a live harness can probe a CLI or an
 * endpoint; today only the demo harness actually executes, and every other id
 * resolves to a stub that reports unavailable.
 */
export function isHarnessAvailable(id: string | null | undefined): boolean {
  return (id ?? 'demo') === 'demo';
}
