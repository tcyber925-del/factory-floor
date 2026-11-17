import { AppError } from '../../shared/errors';
import type { Harness, HarnessContext, HarnessResult } from './types';

/**
 * Placeholder for the live harnesses (OpenAI-compatible, Anthropic, Claude Code,
 * Codex). They are selectable in configuration but not implemented until
 * Phase 6, so they report unavailable and refuse to run rather than silently
 * degrading to the demo harness.
 */
export function createLiveStub(
  id: 'openai' | 'anthropic' | 'claude-code' | 'codex',
  label: string,
): Harness {
  return {
    id,
    label,
    async isAvailable() {
      return { available: false, reason: 'Live harnesses arrive in Phase 6.' };
    },
    async run(_ctx: HarnessContext): Promise<HarnessResult> {
      throw new AppError('operation_not_supported', `${label} is not available yet`, 501);
    },
  };
}
