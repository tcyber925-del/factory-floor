import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AnthropicHarness,
  type AnthropicConfig,
} from '../../src/core/harness/live/anthropic';
import type { HarnessContext, HarnessEvent } from '../../src/core/harness/types';
import type { RunStage } from '../../src/shared/types';

const NOW = '2026-01-01T00:00:00.000Z';
const API_KEY = 'sk-ant-test-secret';
const FACTORY_ID = 'fac_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const FACTORY_UID = '22222222-2222-4222-8222-222222222222';
const WORK_ITEM_ID = 'wi_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const AGENT_ID = 'agt_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const RUN_ID = 'run_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const USER_ID = 'usr_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const REPOSITORY_ID = 'repo_01ARZ3NDEKTSV4RRFFQ69G5FAV';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function config(overrides: Partial<AnthropicConfig> = {}): AnthropicConfig {
  return {
    liveMode: true,
    anthropicApiKey: API_KEY,
    anthropicModel: 'claude-test',
    ...overrides,
  };
}

function baseContext(workspace: string, overrides: Partial<HarnessContext> = {}): HarnessContext {
  const base: HarnessContext = {
    run: {
      id: RUN_ID,
      uid: '11111111-1111-4111-8111-111111111111',
      factoryId: FACTORY_ID,
      workItemId: WORK_ITEM_ID,
      parentRunId: null,
      agentId: AGENT_ID,
      title: 'Add a file',
      prompt: 'Add src/added.ts',
      stage: 'IMPLEMENT',
      status: 'INPROGRESS',
      source: 'MANUAL',
      createdByUserId: null,
      harness: 'anthropic',
      model: null,
      workerHost: null,
      branch: null,
      baseBranch: 'main',
      commitSha: null,
      pullRequestId: null,
      inputTokens: null,
      outputTokens: null,
      costCents: null,
      error: null,
      queuedAt: NOW,
      cancelRequested: false,
      timeoutAt: null,
      startedAt: NOW,
      finishedAt: null,
      metadata: {},
      createdAt: NOW,
      updatedAt: NOW,
    },
    workItem: {
      id: WORK_ITEM_ID,
      uid: 'abcdef12-0000-4000-8000-000000000000',
      factoryId: FACTORY_ID,
      factoryUid: FACTORY_UID,
      factoryName: 'Payments',
      title: 'Add a file',
      prompt: 'Add src/added.ts',
      stage: 'IMPLEMENT',
      status: 'ACTIVE',
      checkpoint: 'NONE',
      priority: 'MEDIUM',
      requesterUserId: USER_ID,
      labels: [],
      revisionCount: 0,
      createdAt: NOW,
      updatedAt: NOW,
      completedAt: null,
    },
    factory: {
      id: FACTORY_ID,
      uid: FACTORY_UID,
      name: 'Payments',
      alias: 'payments',
      settings: {},
    },
    agent: {
      id: AGENT_ID,
      uid: '33333333-3333-4333-8333-333333333333',
      factoryId: FACTORY_ID,
      name: 'implementer',
      displayName: 'Implementer',
      agentType: 'IMPLEMENT',
      description: '',
      instructions: '',
      model: null,
      harness: 'anthropic',
      authSecretId: null,
      runnerId: null,
      runnerName: null,
      environmentId: null,
      environmentName: null,
      enabled: true,
      isDefault: false,
      settings: {},
      metadata: {},
      createdAt: NOW,
      updatedAt: NOW,
    },
    repositories: [
      {
        id: REPOSITORY_ID,
        factoryId: FACTORY_ID,
        owner: 'acme',
        name: 'payments',
        codeForge: 'GITHUB',
        defaultBranch: 'main',
        localPath: null,
        cloneUrl: null,
        isPrimary: true,
        createdAt: NOW,
      },
    ],
    workspace,
    instructions: 'Follow the repository conventions.',
    skills: [],
    secrets: {},
    allowCommands: true,
    hasVerifyAgent: false,
    demoSpeed: 0,
    signal: new AbortController().signal,
    emit: async () => {},
  };
  return { ...base, ...overrides };
}

function stageContext(
  workspace: string,
  stage: RunStage,
  overrides: Partial<HarnessContext> = {},
): HarnessContext {
  const base = baseContext(workspace, overrides);
  return {
    ...base,
    run: { ...base.run, stage },
  };
}

interface Reply {
  status: number;
  body: string;
}

interface CapturedRequest {
  url: string;
  body: Record<string, unknown> | null;
  headers: Record<string, string>;
}

function stubFetch(replies: Reply[]): CapturedRequest[] {
  const requests: CapturedRequest[] = [];
  let index = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(input),
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null,
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      const reply = replies[index];
      index += 1;
      if (!reply) throw new Error('stub fetch exhausted');
      return new Response(reply.body, {
        status: reply.status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return requests;
}

function text(value: string): unknown {
  return { type: 'text', text: value };
}

function toolUse(name: string, input: unknown, id = 'toolu_1'): unknown {
  return { type: 'tool_use', id, name, input };
}

function message(
  content: unknown[],
  usage: { input_tokens?: number; output_tokens?: number } = {},
): Reply {
  return {
    status: 200,
    body: JSON.stringify({ content, stop_reason: 'end_turn', usage }),
  };
}

describe('anthropic harness', () => {
  let root: string;
  let workspace: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'live-anthropic-'));
    workspace = join(root, 'repo');
    mkdirSync(workspace);
    git(workspace, 'init', '-b', 'main');
    git(workspace, 'config', 'user.email', 'test@example.com');
    git(workspace, 'config', 'user.name', 'Test');
    writeFileSync(join(workspace, 'README.md'), '# Payments\n');
    mkdirSync(join(workspace, 'src'));
    writeFileSync(join(workspace, 'src/index.ts'), 'export const value = 1;\n');
    git(workspace, 'add', '-A');
    git(workspace, 'commit', '-m', 'chore: init');
    git(workspace, 'checkout', '-b', 'factory/test');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it('reports availability from the live-mode switch and the API key', async () => {
    const off = await new AnthropicHarness({ config: config({ liveMode: false }) }).isAvailable();
    expect(off.available).toBe(false);
    expect(off.reason).toContain('LIVE_MODE');

    const noKey = await new AnthropicHarness({
      config: config({ anthropicApiKey: undefined }),
    }).isAvailable();
    expect(noKey.available).toBe(false);
    expect(noKey.reason).toContain('ANTHROPIC_API_KEY');

    const ready = await new AnthropicHarness({ config: config() }).isAvailable();
    expect(ready).toEqual({ available: true });
  });

  it('reports unavailable when ANTHROPIC_MODEL is unset', async () => {
    const result = await new AnthropicHarness({
      config: config({ anthropicModel: undefined }),
    }).isAvailable();
    expect(result.available).toBe(false);
    expect(result.reason).toContain('ANTHROPIC_MODEL');
  });

  it('refuses to run without live mode, an API key, or a model', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const off = await new AnthropicHarness({ config: config({ liveMode: false }) }).run(
      baseContext(workspace),
    );
    expect(off.status).toBe('FAILED');
    expect(off.error).toContain('LIVE_MODE');

    const noKey = await new AnthropicHarness({
      config: config({ anthropicApiKey: undefined }),
    }).run(baseContext(workspace));
    expect(noKey.status).toBe('FAILED');
    expect(noKey.error).toContain('ANTHROPIC_API_KEY');

    const noModel = await new AnthropicHarness({
      config: config({ anthropicModel: undefined }),
    }).run(baseContext(workspace));
    expect(noModel.status).toBe('FAILED');
    expect(noModel.error).toContain('ANTHROPIC_MODEL');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('runs the tool loop and returns DIFF, commitSha, and token counts', async () => {
    const requests = stubFetch([
      message(
        [
          text('Writing the file.'),
          toolUse('write_file', { path: 'src/added.ts', content: 'export const added = 1;\n' }),
        ],
        { input_tokens: 10, output_tokens: 5 },
      ),
      message([toolUse('run_command', { command: 'echo tests-ok' }, 'toolu_2')], {
        input_tokens: 20,
        output_tokens: 7,
      }),
      message([toolUse('commit', { message: 'feat: add added.ts' }, 'toolu_3')], {
        input_tokens: 30,
        output_tokens: 9,
      }),
      message([text('Added src/added.ts and committed.')], {
        input_tokens: 40,
        output_tokens: 4,
      }),
    ]);

    const result = await new AnthropicHarness({
      config: config(),
      baseUrl: 'https://anthropic.test/v1',
      toolOptions: { sandbox: 'none' },
    }).run(baseContext(workspace));

    expect(result.status).toBe('SUCCEEDED');
    expect(result.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(result.inputTokens).toBe(100);
    expect(result.outputTokens).toBe(25);
    expect(result.summary).toBe('Added src/added.ts and committed.');
    expect(result.branch).toBe('factory/test');
    expect(result.baseBranch).toBe('main');

    const diff = result.artifacts.find((artifact) => artifact.kind === 'DIFF');
    expect(diff?.content).toContain('src/added.ts');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('tests-ok');
    expect(result.artifacts.some((artifact) => artifact.kind === 'LOG')).toBe(true);
    expect(result.pullRequest?.branch).toBe('factory/test');
    expect(result.pullRequest?.baseBranch).toBe('main');

    expect(requests).toHaveLength(4);
    const first = requests[0];
    expect(first?.url).toBe('https://anthropic.test/v1/messages');
    expect(first?.headers['x-api-key']).toBe(API_KEY);
    expect(first?.headers['anthropic-version']).toBe('2023-06-01');
    expect(first?.body?.model).toBe('claude-test');
    expect(typeof first?.body?.max_tokens).toBe('number');
    const system = first?.body?.system;
    expect(system).toContain('IMPLEMENT run');
    expect(system).toContain('commit');

    const tools = first?.body?.tools as Array<{
      name: string;
      input_schema: { type?: string };
      parameters?: unknown;
    }>;
    expect(tools).toHaveLength(14);
    expect(tools[0]?.name).toBe('list_files');
    expect(tools[0]?.input_schema.type).toBe('object');
    expect(tools[0]?.parameters).toBeUndefined();

    const secondMessages = requests[1]?.body?.messages as Array<{
      role: string;
      content: unknown;
    }>;
    const assistant = secondMessages.find((entry) => entry.role === 'assistant');
    const assistantBlocks = assistant?.content as Array<{
      type: string;
      id?: string;
      name?: string;
    }>;
    expect(
      assistantBlocks.some(
        (block) => block.type === 'tool_use' && block.id === 'toolu_1' && block.name === 'write_file',
      ),
    ).toBe(true);

    const toolResultMessage = [...secondMessages]
      .reverse()
      .find((entry) => entry.role === 'user' && Array.isArray(entry.content));
    const toolResults = toolResultMessage?.content as Array<{
      type: string;
      tool_use_id?: string;
      content?: string;
    }>;
    const writeResult = toolResults.find(
      (block) => block.type === 'tool_result' && block.tool_use_id === 'toolu_1',
    );
    expect(writeResult?.content).toContain('Wrote');

    const thirdMessages = requests[2]?.body?.messages as Array<{
      role: string;
      content: unknown;
    }>;
    const thirdResults = [...thirdMessages]
      .reverse()
      .find((entry) => entry.role === 'user' && Array.isArray(entry.content))?.content as Array<{
      type: string;
      tool_use_id?: string;
      content?: string;
    }>;
    const commandResult = thirdResults.find(
      (block) => block.type === 'tool_result' && block.tool_use_id === 'toolu_2',
    );
    expect(commandResult?.content).toContain('tests-ok');
  });

  it('fails at the 40-step limit', async () => {
    stubFetch(
      Array.from({ length: 41 }, (_, index) =>
        message([toolUse('git_status', {}, `toolu_${index}`)]),
      ),
    );

    const result = await new AnthropicHarness({
      config: config(),
      baseUrl: 'https://anthropic.test/v1',
    }).run(baseContext(workspace));
    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('40-step');
  });

  it('fails at the 15-minute limit', async () => {
    let calls = 0;
    const now = () => {
      calls += 1;
      return calls === 1 ? 0 : (calls - 1) * 60_000;
    };
    stubFetch(
      Array.from({ length: 20 }, (_, index) =>
        message([toolUse('git_status', {}, `toolu_${index}`)]),
      ),
    );

    const result = await new AnthropicHarness({
      config: config(),
      baseUrl: 'https://anthropic.test/v1',
      now,
    }).run(baseContext(workspace));
    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('15-minute');
  });

  it('aborts an in-flight request when the 15-minute deadline fires', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
            { once: true },
          );
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const pending = new AnthropicHarness({
      config: config(),
      baseUrl: 'https://anthropic.test/v1',
    }).run(baseContext(workspace));

    await vi.advanceTimersByTimeAsync(15 * 60_000);
    const result = await pending;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('15-minute');
  });

  it('fails a provider error with a redacted reason and a redacted LOG artifact', async () => {
    stubFetch([
      {
        status: 500,
        body: JSON.stringify({ error: { message: `provider rejected ${API_KEY}` } }),
      },
    ]);

    const result = await new AnthropicHarness({
      config: config(),
      baseUrl: 'https://anthropic.test/v1',
    }).run(baseContext(workspace));
    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('500');
    expect(result.error).not.toContain(API_KEY);
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('***');
    expect(log?.content).not.toContain(API_KEY);
  });

  it('stops before executing tools when the run is aborted during the provider call', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async () => {
      controller.abort();
      return new Response(
        JSON.stringify({ content: [toolUse('write_file', { path: 'aborted.txt', content: 'x' })] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await new AnthropicHarness({
      config: config(),
      baseUrl: 'https://anthropic.test/v1',
    }).run(baseContext(workspace, { signal: controller.signal }));

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('aborted');
    expect(existsSync(join(workspace, 'aborted.txt'))).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('aborts an in-flight provider request when the run is cancelled', async () => {
    const controller = new AbortController();
    let requestSignal: AbortSignal | undefined;
    const fetchMock = vi.fn((_input: string | URL | Request, init?: RequestInit) => {
      requestSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        if (init?.signal?.aborted) onAbort();
        else init?.signal?.addEventListener('abort', onAbort, { once: true });
        controller.abort();
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await new AnthropicHarness({
      config: config(),
      baseUrl: 'https://anthropic.test/v1',
    }).run(baseContext(workspace, { signal: controller.signal }));

    expect(requestSignal).toBeInstanceOf(AbortSignal);
    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('aborted');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails a response truncated at max_tokens instead of reporting success', async () => {
    stubFetch([
      {
        status: 200,
        body: JSON.stringify({ content: [text('Partial answer')], stop_reason: 'max_tokens' }),
      },
    ]);

    const result = await new AnthropicHarness({
      config: config(),
      baseUrl: 'https://anthropic.test/v1',
    }).run(stageContext(workspace, 'REVIEW'));

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('max_tokens');
  });

  it('redacts a ctx.secrets value echoed through a tool result and artifact', async () => {
    const secret = 'ctx-secret-value-123';
    const requests = stubFetch([
      message([toolUse('write_file', { path: 'added.txt', content: 'x' })]),
      message([toolUse('run_command', { command: 'printf "token=%s" "$TEST_TOKEN"' }, 'toolu_2')]),
      message([toolUse('commit', { message: 'chore: redaction' }, 'toolu_3')]),
      message([text('Command ran.')]),
    ]);

    const result = await new AnthropicHarness({
      config: config(),
      baseUrl: 'https://anthropic.test/v1',
      toolOptions: { sandbox: 'none' },
    }).run(baseContext(workspace, { secrets: { TEST_TOKEN: secret } }));

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('token=***');
    expect(testOutput?.content).not.toContain(secret);
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).not.toContain(secret);

    // Every request carries the redacted tool result back to the provider.
    expect(JSON.stringify(requests)).not.toContain(secret);
  });

  it('fails an IMPLEMENT run without a commit', async () => {
    stubFetch([message([text('Nothing to do.')])]);

    const result = await new AnthropicHarness({
      config: config(),
      baseUrl: 'https://anthropic.test/v1',
    }).run(baseContext(workspace));
    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('IMPLEMENT');
    expect(result.error).toContain('without committing');
    expect(result.artifacts.some((artifact) => artifact.kind === 'LOG')).toBe(true);
    expect(result.artifacts.some((artifact) => artifact.kind === 'DIFF')).toBe(false);
  });

  it('succeeds a TRIAGE run without a commit and refuses mutating tools', async () => {
    const requests = stubFetch([
      message([toolUse('write_file', { path: 'triage.txt', content: 'x' })]),
      message([text('Triage complete; no change was allowed.')]),
    ]);

    const result = await new AnthropicHarness({
      config: config(),
      baseUrl: 'https://anthropic.test/v1',
    }).run(stageContext(workspace, 'TRIAGE'));

    expect(result.status).toBe('SUCCEEDED');
    expect(result.summary).toBe('Triage complete; no change was allowed.');
    expect(result.commitSha).toBeUndefined();
    expect(result.pullRequest).toBeUndefined();
    expect(result.artifacts.some((artifact) => artifact.kind === 'DIFF')).toBe(false);
    expect(existsSync(join(workspace, 'triage.txt'))).toBe(false);

    expect(requests[0]?.body?.system).toContain('TRIAGE run');
  });

  it.each(['SPEC', 'REVIEW', 'VERIFY'] as const)(
    'succeeds a %s run without a commit',
    async (stage) => {
      const requests = stubFetch([message([text(`${stage} complete.`)])]);

      const result = await new AnthropicHarness({
        config: config(),
        baseUrl: 'https://anthropic.test/v1',
      }).run(stageContext(workspace, stage));

      expect(result.status).toBe('SUCCEEDED');
      expect(result.summary).toBe(`${stage} complete.`);
      expect(result.commitSha).toBeUndefined();
      expect(result.pullRequest).toBeUndefined();
      expect(result.artifacts.some((artifact) => artifact.kind === 'DIFF')).toBe(false);
      expect(requests[0]?.body?.system).toContain(`${stage} run`);
    },
  );

  it('succeeds a read-only run without a commit', async () => {
    const requests = stubFetch([
      message([toolUse('run_command', { command: 'echo should-not-run' })]),
      message([text('Read-only inspection complete.')]),
    ]);

    const result = await new AnthropicHarness({
      config: config(),
      baseUrl: 'https://anthropic.test/v1',
    }).run(stageContext(workspace, 'IMPLEMENT', { allowCommands: false }));

    expect(result.status).toBe('SUCCEEDED');
    expect(result.summary).toBe('Read-only inspection complete.');
    expect(result.commitSha).toBeUndefined();
    expect(result.pullRequest).toBeUndefined();
    expect(result.artifacts.some((artifact) => artifact.kind === 'DIFF')).toBe(false);
    expect(
      result.artifacts.some(
        (artifact) => artifact.kind === 'TEST_OUTPUT' && artifact.content.includes('should-not-run'),
      ),
    ).toBe(false);
    expect(requests[0]?.body?.system).toContain('read-only');
  });

  it('stamps tool events with the anthropic harness id', async () => {
    stubFetch([
      message([toolUse('post_message', { message: 'Working' })]),
      message([toolUse('write_file', { path: 'added.txt', content: 'x' }, 'toolu_2')]),
      message([toolUse('commit', { message: 'feat: add' }, 'toolu_3')]),
      message([text('Done')]),
    ]);
    const events: HarnessEvent[] = [];
    const result = await new AnthropicHarness({
      config: config(),
      baseUrl: 'https://anthropic.test/v1',
    }).run(
      baseContext(workspace, {
        emit: async (event) => {
          events.push(event);
        },
      }),
    );
    expect(result.status).toBe('SUCCEEDED');
    expect(events).toContainEqual({
      type: 'message',
      title: 'Working',
      payload: { harness: 'anthropic' },
    });
  });

  it('bounds a large tool result before sending it back to the provider', async () => {
    writeFileSync(join(workspace, 'large.txt'), 'x'.repeat(30_000));
    const requests = stubFetch([
      message([toolUse('read_file', { path: 'large.txt' })]),
      message([toolUse('commit', { message: 'chore: big' }, 'toolu_2')]),
      message([text('Read a large file.')]),
    ]);

    await new AnthropicHarness({
      config: config(),
      baseUrl: 'https://anthropic.test/v1',
    }).run(baseContext(workspace));

    const secondMessages = requests[1]?.body?.messages as Array<{
      role: string;
      content: unknown;
    }>;
    const toolResults = [...secondMessages]
      .reverse()
      .find((entry) => entry.role === 'user' && Array.isArray(entry.content))?.content as Array<{
      type: string;
      content?: string;
    }>;
    const toolResult = toolResults.find((block) => block.type === 'tool_result');
    expect(toolResult?.content).toContain('[truncated]');
    expect((toolResult?.content ?? '').length).toBeLessThan(21_000);
  });
});
