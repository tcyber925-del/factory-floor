import { AppError } from '../../shared/errors';
import type { Harness, HarnessContext, HarnessResult } from './types';

/**
 * Fallback for a live harness id when live mode is off, or for an id the runtime
 * does not implement. It reports unavailable and refuses to run rather than
 * silently degrading to the demo harness.
 */
export function createLiveStub(
  id: 'openai' | 'anthropic' | 'openhands' | 'claude-code' | 'codex' | 'unknown',
  label: string,
  reason = 'Live mode is off; set LIVE_MODE=true to enable this harness.',
): Harness {
  return {
    id,
    label,
    async isAvailable() {
      return { available: false, reason };
    },
    async run(_ctx: HarnessContext): Promise<HarnessResult> {
      throw new AppError('operation_not_supported', `${label} is not available`, 501);
    },
  };
}
