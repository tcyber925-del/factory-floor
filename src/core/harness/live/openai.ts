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

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const MAX_ERROR_BODY_CHARS = 500;
const MAX_TOOL_RESULT_CHARS = 20_000;

function boundToolOutput(output: string): string {
  return output.length > MAX_TOOL_RESULT_CHARS
    ? `${output.slice(0, MAX_TOOL_RESULT_CHARS)}\n[truncated]`
    : output;
}

export type OpenAIConfig = Pick<
  Config,
  'liveMode' | 'openaiBaseUrl' | 'openaiApiKey' | 'openaiModel'
>;

export interface OpenAIHarnessOptions {
  config?: OpenAIConfig;
  /** Test seam; production uses the spec limit of 40 steps. */
  maxSteps?: number;
  /** Test seam; production uses the spec limit of 15 minutes. */
  maxDurationMs?: number;
  /** Test seam for the wall clock. */
  now?: () => number;
  toolOptions?: LiveToolOptions;
}

interface AssistantToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: AssistantToolCall[];
  tool_call_id?: string;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown } }>;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failed(summary: string, artifacts: ArtifactInput[] = []): HarnessResult {
  return { summary, artifacts, status: 'FAILED', error: summary };
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function normalizeToolCalls(raw: unknown): AssistantToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: AssistantToolCall[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
    const fn = record.function;
    if (typeof record.id !== 'string' || !fn || typeof fn.name !== 'string') continue;
    calls.push({
      id: record.id,
      type: 'function',
      function: {
        name: fn.name,
        arguments: typeof fn.arguments === 'string' ? fn.arguments : '',
      },
    });
  }
  return calls;
}

function providerTools(definitions: ToolDefinition[]): unknown[] {
  return definitions.map((definition) => ({
    type: 'function',
    function: {
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
    },
  }));
}

function systemPrompt(ctx: HarnessContext, branch: string, baseBranch: string): string {
  const skills = ctx.skills.map((skill) => skill.name).join(', ') || '(none)';
  return [
    `You are ${ctx.agent.displayName} (${ctx.agent.agentType}) working inside a factory.`,
    ctx.instructions,
    `Workspace: ${ctx.workspace}`,
    `Current branch: ${branch}. Base branch: ${baseBranch}.`,
    'Use the tools to inspect the repository, make the change, run tests, commit, and open a pull request.',
    'Stay inside the workspace. Do not modify anything outside it.',
    'A run succeeds only when it leaves a commit; a run without a commit has no DIFF evidence and fails.',
    `Skills available through read_skill: ${skills}.`,
    'When the work is complete, reply with a short summary and stop calling tools.',
  ]
    .filter((part) => part.trim() !== '')
    .join('\n\n');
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
 * The OpenAI-compatible harness (spec §10.3): chat completions with tool
 * calling over the shared live tool set. The loop is capped at 40 steps and 15
 * minutes; it never falls back to demo (design D2).
 */
export class OpenAIHarness implements Harness {
  readonly id = 'openai' as const;
  readonly label = 'OpenAI-compatible';

  constructor(private readonly options: OpenAIHarnessOptions = {}) {}

  private config(): OpenAIConfig {
    return this.options.config ?? loadConfig();
  }

  async isAvailable(): Promise<{ available: boolean; reason?: string }> {
    let config: OpenAIConfig;
    try {
      config = this.config();
    } catch (error) {
      return { available: false, reason: errorMessage(error) };
    }
    const probe = await probeHarness('openai', {
      config,
      isOnPath: (binary) => binaryOnPath(binary, process.env.PATH),
    });
    if (probe.available && !config.openaiModel) {
      return {
        available: false,
        reason: 'OPENAI_MODEL is not set; configure it to run the OpenAI-compatible harness.',
      };
    }
    return probe;
  }

  async run(ctx: HarnessContext): Promise<HarnessResult> {
    let config: OpenAIConfig;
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
    config: OpenAIConfig,
    secrets: Array<string | undefined>,
  ): Promise<HarnessResult> {
    if (!config.liveMode) {
      return failed('Live mode is off; set LIVE_MODE=true to run the OpenAI-compatible harness.');
    }
    if (!config.openaiApiKey) {
      return failed('OPENAI_API_KEY is not set; configure it to run the OpenAI-compatible harness.');
    }
    if (!config.openaiModel) {
      return failed('OPENAI_MODEL is not set; configure it to run the OpenAI-compatible harness.');
    }

    const emit = async (event: HarnessEvent) => {
      await ctx.emit({ ...event, payload: { ...event.payload, harness: 'openai' } });
    };
    const tools = createLiveToolSession(
      { ...ctx, emit },
      { ...this.options.toolOptions, redactionValues: secretValues(config) },
    );
    const baseUrl = (config.openaiBaseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    const maxSteps = this.options.maxSteps ?? MAX_TOOL_STEPS;
    const maxDurationMs = this.options.maxDurationMs ?? MAX_TOOL_DURATION_MS;
    const now = this.options.now ?? Date.now;
    const startedAt = now();

    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: systemPrompt(ctx, tools.state.branch, tools.state.baseBranch),
      },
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

    for (;;) {
      if (ctx.signal.aborted) return failed('The run was aborted.');
      if (steps >= maxSteps) {
        return failed(`The tool loop exceeded its ${maxSteps}-step limit.`);
      }
      if (now() - startedAt >= maxDurationMs) {
        return failed(
          `The tool loop exceeded its ${Math.round(maxDurationMs / 60_000)}-minute time limit.`,
        );
      }
      steps += 1;

      const response = await liveRequest({
        url: `${baseUrl}/chat/completions`,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${config.openaiApiKey}`,
        },
        body: JSON.stringify({
          model: config.openaiModel,
          messages,
          tools: providerTools(tools.definitions),
          tool_choice: 'auto',
          temperature: 0,
        }),
      });

      if (response.status < 200 || response.status >= 300) {
        const detail = redact(response.body, secrets).slice(0, MAX_ERROR_BODY_CHARS).trim();
        return failed(
          `OpenAI provider returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
        );
      }

      const payload = readJson<ChatCompletionResponse>(response.body);
      const message = payload.choices?.[0]?.message;
      if (!message || typeof message !== 'object') {
        return failed('OpenAI provider returned no message.');
      }
      inputTokens += numberOrZero(payload.usage?.prompt_tokens);
      outputTokens += numberOrZero(payload.usage?.completion_tokens);

      const content = typeof message.content === 'string' ? message.content : '';
      const toolCalls = normalizeToolCalls(message.tool_calls);
      if (content.trim() !== '') transcript.push(`assistant: ${content.trim()}`);
      if (toolCalls.length === 0) {
        finalText = content.trim();
        break;
      }

      messages.push({
        role: 'assistant',
        content: content === '' ? null : content,
        tool_calls: toolCalls,
      });

      for (const call of toolCalls) {
        let parsed: unknown = {};
        if (call.function.arguments.trim() !== '') {
          try {
            parsed = JSON.parse(call.function.arguments);
          } catch {
            const output = 'Tool arguments were not valid JSON.';
            transcript.push(`tool ${call.function.name}: ${output}`);
            messages.push({ role: 'tool', tool_call_id: call.id, content: output });
            continue;
          }
        }
        const outcome = await tools.execute(call.function.name, parsed);
        const output = boundToolOutput(redact(outcome.output, secrets));
        transcript.push(`tool ${call.function.name} ${outcome.ok ? 'ok' : 'error'}: ${output}`);
        messages.push({ role: 'tool', tool_call_id: call.id, content: output });
      }
    }

    if (finalText === '') {
      return failed('OpenAI provider returned an empty final message.');
    }

    const logArtifact: ArtifactInput = {
      kind: 'LOG',
      name: 'agent.log',
      content: redact(transcript.join('\n') || '(no steps)', secrets),
      mime: 'text/plain',
    };
    const state = tools.state;
    if (!state.commitSha) {
      return {
        ...failed(
          'The model finished without committing; a live run must produce a commit and a DIFF.',
        ),
        artifacts: [logArtifact],
      };
    }

    let diff;
    try {
      diff = diffAgainstBase(ctx.workspace, state.baseBranch);
    } catch (error) {
      return {
        ...failed(`Could not compute the run diff: ${redact(errorMessage(error), secrets)}`),
        artifacts: [logArtifact],
      };
    }
    if (diff.filesChanged === 0) {
      return {
        ...failed('The committed run produced no diff against the base branch.'),
        artifacts: [logArtifact],
      };
    }

    const artifacts: ArtifactInput[] = [
      { kind: 'DIFF', name: 'diff.patch', content: redact(diff.diff, secrets), mime: 'text/x-patch' },
    ];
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
      : {
          title: ctx.workItem.title,
          body: redact(`${finalText}\n\n\`\`\`\n${diff.stat.trim()}\n\`\`\``, secrets),
          branch: state.branch,
          baseBranch: state.baseBranch,
        };

    return {
      summary,
      artifacts,
      branch: state.branch,
      baseBranch: state.baseBranch,
      commitSha: state.commitSha,
      pullRequest,
      inputTokens,
      outputTokens,
      status: 'SUCCEEDED',
    };
  }
}

export function createOpenAIHarness(options: OpenAIHarnessOptions = {}): OpenAIHarness {
  return new OpenAIHarness(options);
}
