import type { Harness, HarnessContext, HarnessResult } from '../types';
import { decideForeman } from './foreman';
import { implement } from './implement';
import { review } from './review';
import { spec } from './spec';
import { triage } from './triage';
import { verify } from './verify';
import type { SpecApproval } from '../types';

const STAGE_FUNCTIONS = {
  TRIAGE: triage,
  SPEC: spec,
  IMPLEMENT: implement,
  REVIEW: review,
  VERIFY: verify,
} as const;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function specApprovalOf(ctx: HarnessContext): SpecApproval {
  const value = ctx.factory.settings.specApproval;
  return value === 'auto' || value === 'never' ? value : 'required';
}

/**
 * The deterministic demo harness (§10.2). It makes every flow work immediately:
 * real Git work, real test runs, simulated step delays. Every event is labelled
 * `demo`, and the summary says the change is a demonstration.
 */
export class DemoHarness implements Harness {
  readonly id = 'demo' as const;
  readonly label = 'Demo harness (deterministic)';

  async isAvailable(): Promise<{ available: boolean; reason?: string }> {
    return { available: true };
  }

  async run(ctx: HarnessContext): Promise<HarnessResult> {
    const emit = async (event: Parameters<HarnessContext['emit']>[0]) => {
      await ctx.emit({ ...event, payload: { ...event.payload, harness: 'demo' } });
    };

    if (ctx.run.stage === 'TRIAGE') {
      await delay(250 * ctx.demoSpeed);
      const decision = decideForeman({
        prompt: ctx.workItem.prompt,
        specApproval: specApprovalOf(ctx),
        hasVerifyAgent: false,
      });
      await emit({ type: 'plan', title: decision.plan, payload: { stage: decision.stage } });
      const result = await STAGE_FUNCTIONS.TRIAGE(ctx);
      return {
        ...result,
        artifacts: [
          ...result.artifacts,
          {
            kind: 'FINDINGS',
            name: 'foreman-plan.md',
            content: `# Foreman plan\n\n${decision.plan}\n`,
            mime: 'text/markdown',
          },
        ],
      };
    }

    await delay(300 * ctx.demoSpeed);
    const fn = STAGE_FUNCTIONS[ctx.run.stage as keyof typeof STAGE_FUNCTIONS];
    if (!fn) {
      return {
        summary: `The demo harness has no implementation for stage ${ctx.run.stage}.`,
        artifacts: [],
        status: 'FAILED',
        error: `unsupported stage ${ctx.run.stage}`,
      };
    }
    return fn(ctx);
  }
}
