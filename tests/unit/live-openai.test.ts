import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenAIHarness, type OpenAIConfig } from '../../src/core/harness/live/openai';
import type { HarnessContext, HarnessEvent } from '../../src/core/harness/types';
import type { RunStage } from '../../src/shared/types';

const NOW = '2026-01-01T00:00:00.000Z';
const API_KEY = 'sk-test-secret';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function config(overrides: Partial<OpenAIConfig> = {}): OpenAIConfig {
  return {
    liveMode: true,
    openaiBaseUrl: 'https://openai.test/v1',
    openaiApiKey: API_KEY,
    openaiModel: 'gpt-test',
    ...overrides,
  };
}

function baseContext(workspace: string, overrides: Partial<HarnessContext> = {}): HarnessContext {
  const base: HarnessContext = {
    run: {
      id: 'run_1',
      uid: 'run-1',
      factoryId: 'fac_1',
      workItemId: 'wi_1',
      parentRunId: null,
      agentId: 'agt_1',
      title: 'Add a file',
      prompt: 'Add src/added.ts',
      stage: 'IMPLEMENT',
      status: 'INPROGRESS',
      source: 'MANUAL',
      createdByUserId: null,
      harness: 'openai',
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
      id: 'wi_1',
      uid: 'abcdef12-0000-4000-8000-000000000000',
      factoryId: 'fac_1',
      factoryUid: 'factory-1',
      factoryName: 'Payments',
      title: 'Add a file',
      prompt: 'Add src/added.ts',
      stage: 'IMPLEMENT',
      status: 'ACTIVE',
      checkpoint: 'NONE',
      priority: 'MEDIUM',
      requesterUserId: 'usr_1',
      labels: [],
      revisionCount: 0,
      createdAt: NOW,
      updatedAt: NOW,
      completedAt: null,
    },
    factory: { id: 'fac_1', uid: 'factory-1', name: 'Payments', alias: 'payments', settings: {} },
    agent: {
      id: 'agt_1',
      uid: 'agent-1',
      factoryId: 'fac_1',
      name: 'implementer',
      displayName: 'Implementer',
      agentType: 'IMPLEMENT',
      description: '',
      instructions: '',
      model: null,
      harness: 'openai',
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
        id: 'repo_1',
        factoryId: 'fac_1',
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

function completion(
  message: { content?: string | null; tool_calls?: unknown },
  usage: { prompt_tokens?: number; completion_tokens?: number } = {},
): Reply {
  return {
    status: 200,
    body: JSON.stringify({ choices: [{ message }], usage }),
  };
}

function toolCall(name: string, args: unknown, id = 'call_1'): unknown {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

describe('openai harness', () => {
  let root: string;
  let workspace: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'live-openai-'));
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
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it('reports availability from the live-mode switch and the API key', async () => {
    const off = await new OpenAIHarness({ config: config({ liveMode: false }) }).isAvailable();
    expect(off.available).toBe(false);
    expect(off.reason).toContain('LIVE_MODE');

    const noKey = await new OpenAIHarness({
      config: config({ openaiApiKey: undefined }),
    }).isAvailable();
    expect(noKey.available).toBe(false);
    expect(noKey.reason).toContain('OPENAI_API_KEY');

    const ready = await new OpenAIHarness({ config: config() }).isAvailable();
    expect(ready).toEqual({ available: true });
  });

  it('reports unavailable when OPENAI_MODEL is unset', async () => {
    const result = await new OpenAIHarness({
      config: config({ openaiModel: undefined }),
    }).isAvailable();
    expect(result.available).toBe(false);
    expect(result.reason).toContain('OPENAI_MODEL');
  });

  it('refuses to run without live mode, an API key, or a model', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const off = await new OpenAIHarness({ config: config({ liveMode: false }) }).run(
      baseContext(workspace),
    );
    expect(off.status).toBe('FAILED');
    expect(off.error).toContain('LIVE_MODE');

    const noKey = await new OpenAIHarness({ config: config({ openaiApiKey: undefined }) }).run(
      baseContext(workspace),
    );
    expect(noKey.status).toBe('FAILED');
    expect(noKey.error).toContain('OPENAI_API_KEY');

    const noModel = await new OpenAIHarness({ config: config({ openaiModel: undefined }) }).run(
      baseContext(workspace),
    );
    expect(noModel.status).toBe('FAILED');
    expect(noModel.error).toContain('OPENAI_MODEL');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('runs the tool loop and returns DIFF, commitSha, and token counts', async () => {
    const requests = stubFetch([
      completion(
        {
          content: null,
          tool_calls: [
            toolCall('write_file', {
              path: 'src/added.ts',
              content: 'export const added = 1;\n',
            }),
          ],
        },
        { prompt_tokens: 10, completion_tokens: 5 },
      ),
      completion(
        { content: null, tool_calls: [toolCall('run_command', { command: 'echo tests-ok' }, 'call_2')] },
        { prompt_tokens: 20, completion_tokens: 7 },
      ),
      completion(
        { content: null, tool_calls: [toolCall('commit', { message: 'feat: add added.ts' }, 'call_3')] },
        { prompt_tokens: 30, completion_tokens: 9 },
      ),
      completion({ content: 'Added src/added.ts and committed.' }, {
        prompt_tokens: 40,
        completion_tokens: 4,
      }),
    ]);

    const result = await new OpenAIHarness({
      config: config(),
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
    expect(first?.url).toBe('https://openai.test/v1/chat/completions');
    expect(first?.headers.authorization).toBe(`Bearer ${API_KEY}`);
    expect(first?.body?.model).toBe('gpt-test');
    expect(first?.body?.tools).toHaveLength(14);
    const systemMessage = (first?.body?.messages as Array<{ role: string; content: string }>)[0];
    expect(systemMessage?.content).toContain('IMPLEMENT run');
    expect(systemMessage?.content).toContain('commit');

    const secondMessages = requests[1]?.body?.messages as Array<{
      role: string;
      tool_call_id?: string;
      content?: string;
    }>;
    const writeResult = secondMessages.find(
      (message) => message.role === 'tool' && message.tool_call_id === 'call_1',
    );
    expect(writeResult?.content).toContain('Wrote');

    const thirdMessages = requests[2]?.body?.messages as Array<{
      role: string;
      tool_call_id?: string;
      content?: string;
    }>;
    const commandResult = thirdMessages.find(
      (message) => message.role === 'tool' && message.tool_call_id === 'call_2',
    );
    expect(commandResult?.content).toContain('tests-ok');
  });

  it('fails at the 40-step limit', async () => {
    stubFetch(
      Array.from({ length: 41 }, (_, index) =>
        completion({
          content: null,
          tool_calls: [toolCall('git_status', {}, `call_${index}`)],
        }),
      ),
    );

    const result = await new OpenAIHarness({ config: config() }).run(baseContext(workspace));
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
        completion({
          content: null,
          tool_calls: [toolCall('git_status', {}, `call_${index}`)],
        }),
      ),
    );

    const result = await new OpenAIHarness({ config: config(), now }).run(baseContext(workspace));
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

    const result = await new OpenAIHarness({ config: config() }).run(baseContext(workspace));
    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('500');
    expect(result.error).not.toContain(API_KEY);
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('***');
    expect(log?.content).not.toContain(API_KEY);
  });

  it('fails an IMPLEMENT run without a commit', async () => {
    stubFetch([completion({ content: 'Nothing to do.' })]);

    const result = await new OpenAIHarness({ config: config() }).run(baseContext(workspace));
    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('IMPLEMENT');
    expect(result.error).toContain('without committing');
    expect(result.artifacts.some((artifact) => artifact.kind === 'LOG')).toBe(true);
    expect(result.artifacts.some((artifact) => artifact.kind === 'DIFF')).toBe(false);
  });

  it('succeeds a TRIAGE run without a commit and refuses mutating tools', async () => {
    const requests = stubFetch([
      completion({
        content: null,
        tool_calls: [toolCall('write_file', { path: 'triage.txt', content: 'x' })],
      }),
      completion({ content: 'Triage complete; no change was allowed.' }),
    ]);

    const result = await new OpenAIHarness({ config: config() }).run(
      stageContext(workspace, 'TRIAGE'),
    );

    expect(result.status).toBe('SUCCEEDED');
    expect(result.summary).toBe('Triage complete; no change was allowed.');
    expect(result.commitSha).toBeUndefined();
    expect(result.pullRequest).toBeUndefined();
    expect(result.artifacts.some((artifact) => artifact.kind === 'DIFF')).toBe(false);
    expect(existsSync(join(workspace, 'triage.txt'))).toBe(false);

    const systemMessage = (requests[0]?.body?.messages as Array<{ role: string; content: string }>)[0];
    expect(systemMessage?.content).toContain('TRIAGE run');
    expect(systemMessage?.content).not.toContain('succeeds only when it leaves a commit');
  });

  it.each(['REVIEW', 'VERIFY'] as const)(
    'succeeds a %s run without a commit',
    async (stage) => {
      const requests = stubFetch([completion({ content: `${stage} complete.` })]);

      const result = await new OpenAIHarness({ config: config() }).run(
        stageContext(workspace, stage),
      );

      expect(result.status).toBe('SUCCEEDED');
      expect(result.summary).toBe(`${stage} complete.`);
      expect(result.commitSha).toBeUndefined();
      expect(result.pullRequest).toBeUndefined();
      expect(result.artifacts.some((artifact) => artifact.kind === 'DIFF')).toBe(false);

      const systemMessage = (requests[0]?.body?.messages as Array<{
        role: string;
        content: string;
      }>)[0];
      expect(systemMessage?.content).toContain(`${stage} run`);
    },
  );

  it('succeeds a read-only run without a commit', async () => {
    const requests = stubFetch([
      completion({
        content: null,
        tool_calls: [toolCall('run_command', { command: 'echo should-not-run' })],
      }),
      completion({ content: 'Read-only inspection complete.' }),
    ]);

    const result = await new OpenAIHarness({ config: config() }).run(
      stageContext(workspace, 'IMPLEMENT', { allowCommands: false }),
    );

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

    const systemMessage = (requests[0]?.body?.messages as Array<{ role: string; content: string }>)[0];
    expect(systemMessage?.content).toContain('read-only');
  });

  it('stamps tool events with the openai harness id', async () => {
    stubFetch([
      completion({ content: null, tool_calls: [toolCall('post_message', { message: 'Working' })] }),
      completion({
        content: null,
        tool_calls: [toolCall('write_file', { path: 'added.txt', content: 'x' }, 'call_2')],
      }),
      completion({
        content: null,
        tool_calls: [toolCall('commit', { message: 'feat: add' }, 'call_3')],
      }),
      completion({ content: 'Done' }),
    ]);
    const events: HarnessEvent[] = [];
    const result = await new OpenAIHarness({ config: config() }).run(
      baseContext(workspace, {
        emit: async (event) => {
          events.push(event);
        },
      }),
    );
    expect(result.status).toBe('SUCCEEDED');
    expect(events).toContainEqual({ type: 'message', title: 'Working', payload: { harness: 'openai' } });
  });

  it('bounds a large tool result before sending it back to the provider', async () => {
    writeFileSync(join(workspace, 'large.txt'), 'x'.repeat(30_000));
    const requests = stubFetch([
      completion({ content: null, tool_calls: [toolCall('read_file', { path: 'large.txt' })] }),
      completion({
        content: null,
        tool_calls: [toolCall('commit', { message: 'chore: big' }, 'call_2')],
      }),
      completion({ content: 'Read a large file.' }),
    ]);

    await new OpenAIHarness({ config: config() }).run(baseContext(workspace));

    const secondMessages = requests[1]?.body?.messages as Array<{
      role: string;
      content?: string;
    }>;
    const toolMessage = secondMessages.find((message) => message.role === 'tool');
    expect(toolMessage?.content).toContain('[truncated]');
    expect((toolMessage?.content ?? '').length).toBeLessThan(21_000);
  });
});
