import type { Config } from '../../../shared/config';
import { loadConfig, secretValues } from '../../../shared/config';
import { diffAgainstBase } from '../../git';
import { liveRequest, readJson, redact } from '../../live/http';
import { binaryOnPath, probeHarness } from '../../live/probe';
import type {
  ArtifactInput,
  Harness,
  HarnessContext,
  HarnessEvent,
  HarnessResult,
} from '../types';
import {
  createLiveToolSession,
  MAX_TOOL_DURATION_MS,
  MAX_TOOL_STEPS,
  type LiveToolOptions,
  type ToolDefinition,
} from './tools';

const DEFAULT_BASE_URL = 'https://api.anthropic.com/v1';
const ANTHROPIC_VERSION = '2023-06-01';
const MAX_OUTPUT_TOKENS = 8192;
const MAX_ERROR_BODY_CHARS = 500;
const MAX_TOOL_RESULT_CHARS = 20_000;

function boundToolOutput(output: string): string {
  return output.length > MAX_TOOL_RESULT_CHARS
    ? `${output.slice(0, MAX_TOOL_RESULT_CHARS)}\n[truncated]`
    : output;
}

export type AnthropicConfig = Pick<
  Config,
  'liveMode' | 'anthropicApiKey' | 'anthropicModel'
>;

export interface AnthropicHarnessOptions {
  config?: AnthropicConfig;
  /** Test seam; production uses the public Messages API endpoint. */
  baseUrl?: string;
  /** Test seam; production uses the spec limit of 40 steps. */
  maxSteps?: number;
  /** Test seam; production uses the spec limit of 15 minutes. */
  maxDurationMs?: number;
  /** Test seam for the wall clock. */
  now?: () => number;
  toolOptions?: LiveToolOptions;
}

interface TextBlock {
  type: 'text';
  text: string;
}

interface ToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: unknown;
}

type AssistantBlock = TextBlock | ToolUseBlock;

interface ToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

interface MessagesRequestMessage {
  role: 'user' | 'assistant';
  content: string | AssistantBlock[] | ToolResultBlock[];
}

interface MessagesResponse {
  content?: unknown;
  stop_reason?: unknown;
  usage?: { input_tokens?: unknown; output_tokens?: unknown };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failed(summary: string, artifacts: ArtifactInput[] = []): HarnessResult {
  return { summary, artifacts, status: 'FAILED', error: summary };
}

/**
 * A provider error body is evidence of why a run failed, so it is persisted in
 * the LOG artifact — redacted, because the provider is the likeliest place for
 * a key to be echoed back.
 */
function failureLog(
  transcript: readonly string[],
  message: string,
  secrets: Array<string | undefined>,
): ArtifactInput {
  return {
    kind: 'LOG',
    name: 'agent.log',
    content: redact([...transcript, `error: ${message}`].join('\n'), secrets),
    mime: 'text/plain',
  };
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function normalizeContent(raw: unknown): AssistantBlock[] | null {
  if (!Array.isArray(raw)) return null;
  const blocks: AssistantBlock[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as { type?: unknown; text?: unknown; id?: unknown; name?: unknown };
    if (record.type === 'text' && typeof record.text === 'string') {
      blocks.push({ type: 'text', text: record.text });
    } else if (
      record.type === 'tool_use' &&
      typeof record.id === 'string' &&
      typeof record.name === 'string'
    ) {
      const input = (record as { input?: unknown }).input;
      blocks.push({
        type: 'tool_use',
        id: record.id,
        name: record.name,
        input: typeof input === 'object' && input !== null ? input : {},
      });
    }
  }
  return blocks;
}

function providerTools(definitions: ToolDefinition[]): unknown[] {
  return definitions.map((definition) => ({
    name: definition.name,
    description: definition.description,
    input_schema: definition.parameters,
  }));
}

function systemPrompt(ctx: HarnessContext, branch: string, baseBranch: string): string {
  const skills = ctx.skills.map((skill) => skill.name).join(', ') || '(none)';
  const stage = ctx.run.stage;
  const guidance = !ctx.allowCommands
    ? 'Commands are disabled, so this is a read-only run: inspect the repository with the read-only tools and finish with a clear summary; no commit or diff is required.'
    : requiresCommit(ctx)
      ? 'This is an IMPLEMENT run: use the tools to inspect the repository, make the change, run tests, commit, and open a pull request. Leave a commit and a non-empty diff against the base branch, or the run fails.'
      : `This is a ${stage} run: use the tools to inspect the repository and produce the stage output. Finish with a clear summary; a commit and diff are not required.`;
  return [
    `You are ${ctx.agent.displayName} (${ctx.agent.agentType}) working inside a factory.`,
    ctx.instructions,
    `Workspace: ${ctx.workspace}`,
    `Current branch: ${branch}. Base branch: ${baseBranch}.`,
    guidance,
    'Stay inside the workspace. Do not modify anything outside it.',
    `Skills available through read_skill: ${skills}.`,
    'When the work is complete, reply with a short summary and stop calling tools.',
  ]
    .filter((part) => part.trim() !== '')
    .join('\n\n');
}

function requiresCommit(ctx: HarnessContext): boolean {
  return ctx.allowCommands && ctx.run.stage === 'IMPLEMENT';
}

function commandLog(
  commands: Array<{ command: string; ok: boolean; output: string }>,
): string {
  return commands
    .map(
      (entry) =>
        `$ ${entry.command}\n${entry.output}${entry.ok ? '' : '\n[command exited non-zero]'}`,
    )
    .join('\n\n');
}

/**
 * The Anthropic harness (spec §10.3): the Messages API with tool use over the
 * shared live tool set. The loop is capped at 40 steps and 15 minutes; it never
 * falls back to demo (design D2).
 */
export class AnthropicHarness implements Harness {
  readonly id = 'anthropic' as const;
  readonly label = 'Anthropic';

  constructor(private readonly options: AnthropicHarnessOptions = {}) {}

  private config(): AnthropicConfig {
    return this.options.config ?? loadConfig();
  }

  async isAvailable(): Promise<{ available: boolean; reason?: string }> {
    let config: AnthropicConfig;
    try {
      config = this.config();
    } catch (error) {
      return { available: false, reason: errorMessage(error) };
    }
    const probe = await probeHarness('anthropic', {
      config,
      isOnPath: (binary) => binaryOnPath(binary, process.env.PATH),
    });
    if (probe.available && !config.anthropicModel) {
      return {
        available: false,
        reason: 'ANTHROPIC_MODEL is not set; configure it to run the Anthropic harness.',
      };
    }
    return probe;
  }

  async run(ctx: HarnessContext): Promise<HarnessResult> {
    let config: AnthropicConfig;
    try {
      config = this.config();
    } catch (error) {
      return failed(errorMessage(error));
    }
    const secrets = [...Object.values(ctx.secrets), ...secretValues(config)];
    try {
      return await this.loop(ctx, config, secrets);
    } catch (error) {
      return failed(redact(errorMessage(error), secrets));
    }
  }

  private async loop(
    ctx: HarnessContext,
    config: AnthropicConfig,
    secrets: Array<string | undefined>,
  ): Promise<HarnessResult> {
    if (!config.liveMode) {
      return failed('Live mode is off; set LIVE_MODE=true to run the Anthropic harness.');
    }
    if (!config.anthropicApiKey) {
      return failed('ANTHROPIC_API_KEY is not set; configure it to run the Anthropic harness.');
    }
    if (!config.anthropicModel) {
      return failed('ANTHROPIC_MODEL is not set; configure it to run the Anthropic harness.');
    }

    const baseUrl = (this.options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    const maxSteps = this.options.maxSteps ?? MAX_TOOL_STEPS;
    const maxDurationMs = this.options.maxDurationMs ?? MAX_TOOL_DURATION_MS;
    const now = this.options.now ?? Date.now;
    const startedAt = now();

    // The loop deadline aborts an in-flight request or command, so a long tool
    // call cannot push the run past its 15-minute budget.
    const deadline = new AbortController();
    const signal = AbortSignal.any([ctx.signal, deadline.signal]);
    const timeLimitFailure = () =>
      failed(`The tool loop exceeded its ${Math.round(maxDurationMs / 60_000)}-minute time limit.`);
    const abortFailure = () =>
      deadline.signal.aborted && !ctx.signal.aborted
        ? timeLimitFailure()
        : failed('The run was aborted.');

    const emit = async (event: HarnessEvent) => {
      await ctx.emit({ ...event, payload: { ...event.payload, harness: 'anthropic' } });
    };
    const tools = createLiveToolSession(
      { ...ctx, emit, signal },
      { ...this.options.toolOptions, redactionValues: secretValues(config) },
    );

    const system = systemPrompt(ctx, tools.state.branch, tools.state.baseBranch);
    const messages: MessagesRequestMessage[] = [
      {
        role: 'user',
        content: `Work item: ${ctx.workItem.title}\n\n${ctx.workItem.prompt}`,
      },
    ];
    const transcript: string[] = [];
    let steps = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let finalText = '';

    const deadlineTimer = setTimeout(() => deadline.abort(), maxDurationMs);
    try {
      for (;;) {
        if (signal.aborted) return abortFailure();
        if (steps >= maxSteps) {
          return failed(`The tool loop exceeded its ${maxSteps}-step limit.`);
        }
        if (now() - startedAt >= maxDurationMs) return timeLimitFailure();
        steps += 1;

        // Non-streaming Messages requests can legitimately outlive the shared
        // 30-second default while producing up to MAX_OUTPUT_TOKENS; bound the
        // request by what is left of the loop budget instead.
        const remainingMs = maxDurationMs - (now() - startedAt);
        const response = await liveRequest({
          url: `${baseUrl}/messages`,
          method: 'POST',
          timeoutMs: Math.max(1, remainingMs),
          signal,
          headers: {
            'content-type': 'application/json',
            'x-api-key': config.anthropicApiKey,
            'anthropic-version': ANTHROPIC_VERSION,
          },
          body: JSON.stringify({
            model: config.anthropicModel,
            max_tokens: MAX_OUTPUT_TOKENS,
            temperature: 0,
            system,
            messages,
            tools: providerTools(tools.definitions),
          }),
        }).catch((error: unknown) => {
          if (signal.aborted) return null;
          throw error;
        });
        if (!response) return abortFailure();

        if (response.status < 200 || response.status >= 300) {
          const detail = redact(response.body, secrets).slice(0, MAX_ERROR_BODY_CHARS).trim();
          const message = `Anthropic provider returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`;
          return { ...failed(message), artifacts: [failureLog(transcript, message, secrets)] };
        }
        if (signal.aborted) return abortFailure();

        const payload = readJson<MessagesResponse>(response.body);
        const content = normalizeContent(payload.content);
        if (!content) {
          return failed('Anthropic provider returned no content.');
        }
        if (payload.stop_reason === 'max_tokens') {
          return failed('Anthropic response was truncated at the max_tokens limit.');
        }
        inputTokens += numberOrZero(payload.usage?.input_tokens);
        outputTokens += numberOrZero(payload.usage?.output_tokens);

        const text = content
          .filter((block): block is TextBlock => block.type === 'text')
          .map((block) => block.text)
          .join('')
          .trim();
        if (text !== '') transcript.push(`assistant: ${text}`);
        const toolUses = content.filter(
          (block): block is ToolUseBlock => block.type === 'tool_use',
        );
        if (toolUses.length === 0) {
          finalText = text;
          break;
        }

        messages.push({ role: 'assistant', content });

        const results: ToolResultBlock[] = [];
        for (const use of toolUses) {
          if (signal.aborted) return abortFailure();
          const outcome = await tools.execute(use.name, use.input);
          const output = boundToolOutput(redact(outcome.output, secrets));
          transcript.push(`tool ${use.name} ${outcome.ok ? 'ok' : 'error'}: ${output}`);
          results.push({
            type: 'tool_result',
            tool_use_id: use.id,
            content: output,
            ...(outcome.ok ? {} : { is_error: true }),
          });
          if (signal.aborted) return abortFailure();
          if (now() - startedAt >= maxDurationMs) return timeLimitFailure();
        }
        messages.push({ role: 'user', content: results });
      }
    } finally {
      clearTimeout(deadlineTimer);
    }

    if (finalText === '') {
      return failed('Anthropic provider returned an empty final message.');
    }

    const logArtifact: ArtifactInput = {
      kind: 'LOG',
      name: 'agent.log',
      content: redact(transcript.join('\n') || '(no steps)', secrets),
      mime: 'text/plain',
    };
    const state = tools.state;
    const requireCommit = requiresCommit(ctx);
    if (requireCommit && !state.commitSha) {
      return {
        ...failed(
          'This IMPLEMENT run finished without committing; a commit and a non-empty DIFF are required.',
        ),
        artifacts: [logArtifact],
      };
    }

    let diff: ReturnType<typeof diffAgainstBase> | null = null;
    if (state.commitSha) {
      try {
        diff = diffAgainstBase(ctx.workspace, state.baseBranch);
      } catch (error) {
        if (requireCommit) {
          return {
            ...failed(`Could not compute the run diff: ${redact(errorMessage(error), secrets)}`),
            artifacts: [logArtifact],
          };
        }
      }
    }
    if (requireCommit && (!diff || diff.filesChanged === 0)) {
      return {
        ...failed('The committed IMPLEMENT run produced no diff against the base branch.'),
        artifacts: [logArtifact],
      };
    }

    // Non-IMPLEMENT stages succeed on a non-empty final message; no extra
    // artifact type is defined for TRIAGE/SPEC/REVIEW/VERIFY yet.
    const artifacts: ArtifactInput[] = [];
    if (diff && diff.filesChanged > 0) {
      artifacts.push({
        kind: 'DIFF',
        name: 'diff.patch',
        content: redact(diff.diff, secrets),
        mime: 'text/x-patch',
      });
    }
    const testOutput =
      state.commands.length > 0
        ? commandLog(state.commands)
        : 'No test command was run during this live run.\n';
    artifacts.push({
      kind: 'TEST_OUTPUT',
      name: 'test-output.txt',
      content: redact(testOutput, secrets),
      mime: 'text/plain',
    });
    artifacts.push(logArtifact);

    const summary = redact(finalText, secrets);
    const pullRequest = state.pullRequest
      ? {
          ...state.pullRequest,
          title: redact(state.pullRequest.title, secrets),
          body: redact(state.pullRequest.body, secrets),
        }
      : requireCommit && diff
        ? {
            title: ctx.workItem.title,
            body: redact(`${finalText}\n\n\`\`\`\n${diff.stat.trim()}\n\`\`\``, secrets),
            branch: state.branch,
            baseBranch: state.baseBranch,
          }
        : undefined;

    return {
      summary,
      artifacts,
      branch: state.branch,
      baseBranch: state.baseBranch,
      ...(state.commitSha ? { commitSha: state.commitSha } : {}),
      ...(pullRequest ? { pullRequest } : {}),
      inputTokens,
      outputTokens,
      status: 'SUCCEEDED',
    };
  }
}

export function createAnthropicHarness(options: AnthropicHarnessOptions = {}): AnthropicHarness {
  return new AnthropicHarness(options);
}
