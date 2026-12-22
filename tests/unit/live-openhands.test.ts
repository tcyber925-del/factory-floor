import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RemoteBranchState } from '../../src/core/git';
import { readFactoryConfig } from '../../src/core/harness/factory-config';
import {
  OpenHandsHarness,
  parseGhPrCandidate,
  type OpenHandsConfig,
  type OpenHandsHarnessOptions,
} from '../../src/core/harness/live/openhands';
import { getHarness, isHarnessAvailable } from '../../src/core/harness/registry';
import type { HarnessContext, HarnessEvent } from '../../src/core/harness/types';
import { loadConfig } from '../../src/shared/config';

const NOW = '2026-01-01T00:00:00.000Z';
const API_KEY = 'oh-api-key-1a2b3c4d5e6f';
const SESSION_KEY = 'oh-sandbox-session-1a2b3c4d5e6f';
const COMMIT = 'a'.repeat(40);
const BASE_SHA = 'b'.repeat(40);
const BASE = 'https://cloud.test';
const CHAIN_MESSAGE = 'appears in a wrapper or chain';

const temporaryWorkspaces: string[] = [];

/** A throwaway workspace; `null` leaves `factory.config.json` absent. */
function workspaceWithConfig(contents: Record<string, unknown> | null): string {
  const dir = mkdtempSync(join(tmpdir(), 'oh-workspace-'));
  temporaryWorkspaces.push(dir);
  if (contents !== null) {
    writeFileSync(join(dir, 'factory.config.json'), JSON.stringify(contents));
  }
  return dir;
}

function workspaceWithRawConfig(contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'oh-workspace-'));
  temporaryWorkspaces.push(dir);
  writeFileSync(join(dir, 'factory.config.json'), contents);
  return dir;
}

function config(overrides: Partial<OpenHandsConfig> = {}): OpenHandsConfig {
  return {
    liveMode: true,
    openhandsBaseUrl: BASE,
    openhandsApiKey: API_KEY,
    githubToken: 'gh-test',
    ...overrides,
  };
}

function baseContext(overrides: Partial<HarnessContext> = {}): HarnessContext {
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
      harness: 'openhands',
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
      harness: 'openhands',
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
    workspace: workspaceWithConfig(null),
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

interface Reply {
  status: number;
  body: string;
  throws?: unknown;
}

interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function json(value: unknown, status = 200): Reply {
  return { status, body: JSON.stringify(value) };
}

function stubFetch(
  replies: Reply[],
  onRequest?: (request: CapturedRequest) => void,
): CapturedRequest[] {
  const requests: CapturedRequest[] = [];
  let index = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null;
      const request: CapturedRequest = {
        url: String(input),
        method: init?.method ?? 'GET',
        headers: (init?.headers ?? {}) as Record<string, string>,
        body,
      };
      requests.push(request);
      onRequest?.(request);
      const reply = replies[index];
      index += 1;
      if (!reply) throw new Error('stub fetch exhausted');
      if (reply.throws !== undefined) throw reply.throws;
      return new Response(reply.body, {
        status: reply.status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return requests;
}

function bashReply(stdout: string, exitCode = 0): Reply {
  return json({ exit_code: exitCode, stdout, stderr: '' });
}

/** Create, start task, and conversation replies for a finished conversation. */
function conversationReplies(
  options: { executionStatus?: string; detail?: string } = {},
): Reply[] {
  return [
    json({ id: 'task_1', status: 'WORKING' }),
    json([
      {
        id: 'task_1',
        status: 'READY',
        app_conversation_id: 'conv_1',
        sandbox_id: 'sbx_1',
      },
    ]),
    json({
      items: [
        {
          id: 'conv_1',
          execution_status: options.executionStatus ?? 'finished',
          detail: options.detail,
          sandbox_id: 'sbx_1',
          agent_server_url: 'https://agent.test',
          session_api_key: SESSION_KEY,
        },
      ],
    }),
  ];
}

function harness(options: OpenHandsHarnessOptions = {}) {
  return new OpenHandsHarness({
    config: config(),
    pollIntervalMs: 1,
    sleep: async () => {},
    repositoryUrl: 'https://github.com/acme/payments.git',
    adoptRemoteBranch: () => COMMIT,
    resolveStartSha: (): RemoteBranchState => ({ state: 'present', sha: 'e'.repeat(40) }),
    syncBase: () => true,
    ...options,
  });
}

const WORKER_BRANCH = 'factory/abcdef12-add-a-file';

function successfulRunReplies(prJson: string, events: unknown[] = []): Reply[] {
  const replies: Reply[] = [
    ...conversationReplies(),
    bashReply('/workspace/project\n/workspace/project/payments/\n'),
    bashReply(`origin/main\n${BASE_SHA}\n`),
    bashReply(' M src/added.ts\n'),
    bashReply('1\n'),
    bashReply(`${COMMIT}\n`),
    bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
    bashReply(prJson),
  ];
  let usablePr = false;
  try {
    const parsed = JSON.parse(prJson) as unknown;
    usablePr =
      Array.isArray(parsed) &&
      parsed.some(
        (candidate) =>
          typeof candidate === 'object' &&
          candidate !== null &&
          parseGhPrCandidate(candidate, 'acme/payments', 'main').pr !== undefined,
      );
  } catch {
    usablePr = false;
  }
  if (!usablePr) replies.push(json([]));
  replies.push(json({ items: events }));
  return replies;
}

function stageContext(
  stage: HarnessContext['run']['stage'],
  overrides: Partial<HarnessContext> = {},
): HarnessContext {
  const base = baseContext(overrides);
  return { ...base, run: { ...base.run, stage } };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const dir of temporaryWorkspaces.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('openhands harness', () => {
  it('reports availability from live mode and OPENHANDS_API_KEY', async () => {
    const off = await new OpenHandsHarness({ config: config({ liveMode: false }) }).isAvailable();
    expect(off.available).toBe(false);
    expect(off.reason).toContain('LIVE_MODE');

    const noKey = await new OpenHandsHarness({
      config: config({ openhandsApiKey: undefined }),
    }).isAvailable();
    expect(noKey.available).toBe(false);
    expect(noKey.reason).toContain('OPENHANDS_API_KEY');

    const noToken = await new OpenHandsHarness({
      config: config({ githubToken: undefined }),
    }).isAvailable();
    expect(noToken.available).toBe(false);
    expect(noToken.reason).toContain('GITHUB_TOKEN');

    await expect(new OpenHandsHarness({ config: config() }).isAvailable()).resolves.toMatchObject({
      available: true,
    });
  });

  it('is registered behind the live-mode and key probe', () => {
    const ready = loadConfig({
      LIVE_MODE: 'true',
      OPENHANDS_API_KEY: API_KEY,
      GITHUB_TOKEN: 'gh-test',
      OPENHANDS_BASE_URL: BASE,
    });
    const noKey = loadConfig({ LIVE_MODE: 'true', OPENHANDS_BASE_URL: BASE });
    const off = loadConfig({ LIVE_MODE: 'false', OPENHANDS_API_KEY: API_KEY });

    expect(isHarnessAvailable('openhands', { config: ready, isOnPath: () => false })).toBe(true);
    expect(isHarnessAvailable('openhands', { config: noKey, isOnPath: () => false })).toBe(false);
    expect(isHarnessAvailable('openhands', { config: off, isOnPath: () => false })).toBe(false);

    expect(getHarness('openhands', { config: ready })).toBeInstanceOf(OpenHandsHarness);
    expect(getHarness('openhands', { config: off })).toMatchObject({ id: 'openhands' });
  });

  it('refuses to run without live mode, an API key, or command permission', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const off = await new OpenHandsHarness({ config: config({ liveMode: false }) }).run(
      baseContext(),
    );
    expect(off.status).toBe('FAILED');
    expect(off.error).toContain('LIVE_MODE');

    const noKey = await new OpenHandsHarness({
      config: config({ openhandsApiKey: undefined }),
    }).run(baseContext());
    expect(noKey.status).toBe('FAILED');
    expect(noKey.error).toContain('OPENHANDS_API_KEY');

    const readOnly = await harness().run(baseContext({ allowCommands: false }));
    expect(readOnly.status).toBe('FAILED');
    expect(readOnly.error).toContain('ALLOW_AGENT_COMMANDS');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails when the factory has no primary repository', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await harness().run(baseContext({ repositories: [] }));
    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('primary repository');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a non-GitHub repository before creating a conversation', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const context = baseContext();
    context.repositories = [
      {
        ...context.repositories[0]!,
        codeForge: 'GITLAB',
        cloneUrl: 'https://gitlab.com/acme/payments.git',
      },
    ];

    const result = await harness({ repositoryUrl: undefined }).run(context);

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('canonical GitHub remote');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not echo a credentialed clone URL', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const context = baseContext();
    context.repositories = [
      {
        ...context.repositories[0]!,
        codeForge: 'GITLAB',
        cloneUrl: 'https://oauth2:secret-token@gitlab.com/acme/payments.git',
      },
    ];

    const result = await harness({ repositoryUrl: undefined }).run(context);

    expect(result.status).toBe('FAILED');
    expect(result.error).not.toContain('secret-token');
    expect(result.error).not.toContain('oauth2');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('creates one conversation on the worker branch and returns DIFF, TEST_OUTPUT, LOG, commit, and PR', async () => {
    const requests = stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply(
        '[{"url":"https://github.com/acme/payments/pull/7","number":7,"isDraft":false,"baseRefName":"main"}]',
      ),
      json({
        items: [
          {
            id: 'obs_1',
            kind: 'ObservationEvent',
            tool_name: 'terminal',
            tool_call_id: 'tc_1',
            observation: {
              command: 'npm test',
              exit_code: 0,
              stdout: 'legacy-output',
              content: { type: 'text', text: 'tests-ok' },
            },
          },
        ],
      }),
    ]);

    const context = baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) });
    context.repositories = [
      { ...context.repositories[0]!, cloneUrl: 'git@github.com:acme/payments.git' },
    ];
    const result = await harness({ repositoryUrl: undefined }).run(context);

    expect(result.status).toBe('SUCCEEDED');
    expect(result.commitSha).toBe(COMMIT);
    expect(result.branch).toBe(WORKER_BRANCH);
    expect(result.baseBranch).toBe('main');
    expect(result.diffBase).toBe('origin/main');

    const diff = result.artifacts.find((artifact) => artifact.kind === 'DIFF');
    expect(diff?.content).toContain('+export const added = 1;');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('tests-ok');
    expect(testOutput?.content).not.toContain('legacy-output');
    expect(testOutput?.content).toContain('$ npm test');
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('conversation: conv_1');
    expect(log?.content).toContain('execution_status: finished');
    expect(log?.content).toContain('remote branch: adopted');

    expect(result.pullRequest).toMatchObject({
      branch: WORKER_BRANCH,
      baseBranch: 'main',
      title: 'Add a file',
      url: 'https://github.com/acme/payments/pull/7',
      number: 7,
      draft: false,
    });
    expect(result.pullRequest?.body).toContain('https://github.com/acme/payments/pull/7');

    const create = requests[0];
    expect(create?.method).toBe('POST');
    expect(create?.url).toBe(`${BASE}/api/v1/app-conversations`);
    expect(create?.headers.authorization).toBe(`Bearer ${API_KEY}`);
    expect(create?.headers['X-Session-API-Key']).toBe(API_KEY);
    const payload = create?.body as {
      selected_repository?: string;
      selected_branch?: string;
      title?: string;
      trigger?: string;
      initial_message?: { content?: Array<{ text?: string }> };
    };
    expect(payload.selected_repository).toBe('acme/payments');
    expect(payload.selected_branch).toBe('main');
    expect(payload.title).toBe('Add a file');
    expect(payload.trigger).toBe('openhands_api');
    const baseCommand = requests.find((request) => {
      const body = request.body as { command?: unknown } | null;
      return (
        typeof body?.command === 'string' && body.command.includes('rev-parse --verify --quiet')
      );
    });
    expect((baseCommand?.body as { command: string } | undefined)?.command).toContain(
      '/workspace/project/payments',
    );
    const prompt = payload.initial_message?.content?.[0]?.text ?? '';
    expect(prompt).toContain('Add src/added.ts');
    expect(prompt).toContain('commit');
    expect(prompt).toContain('not as a draft');
    expect(prompt).toContain('run the configured test command `npm test`');
    expect(prompt).toContain(`git fetch 'https://github.com/acme/payments.git'`);
    expect(prompt).toContain(`+refs/heads/${WORKER_BRANCH}:refs/remotes/origin/${WORKER_BRANCH}`);
    expect(prompt).toContain('|| true');
    expect(prompt).toContain(`git checkout -B '${WORKER_BRANCH}' 'origin/main'`);
    expect(prompt).toContain('git rev-parse --abbrev-ref HEAD');
    expect(prompt).toContain('Do not merge or approve the pull request');
    expect(prompt).toContain('Do not push to main');
    expect(prompt).toContain('Do not force-push');

    expect(requests[1]?.url).toContain('/api/v1/app-conversations/start-tasks?ids=task_1');
    expect(requests[2]?.url).toContain('/api/v1/app-conversations?ids=conv_1');
    for (const poll of [requests[1], requests[2]]) {
      expect(poll?.headers.authorization).toBe(`Bearer ${API_KEY}`);
      expect(poll?.headers['X-Session-API-Key']).toBe(API_KEY);
    }

    const bash = requests[3];
    expect(bash?.url).toBe('https://agent.test/api/bash/execute_bash_command');
    expect(bash?.headers['X-Session-API-Key']).toBe(SESSION_KEY);
    expect((bash?.body as { command?: string }).command).toContain('pwd');

    const status = requests[5];
    expect((status?.body as { command?: string }).command).toContain(
      "git -C '/workspace/project/payments' status --porcelain",
    );

    const ahead = requests[6];
    expect((ahead?.body as { command?: string }).command).toContain(
      "git -C '/workspace/project/payments' rev-list --count 'origin/main'..HEAD",
    );

    const prList = requests[9];
    expect((prList?.body as { command?: string }).command).toContain(
      "gh pr list --repo 'acme/payments' --head 'factory/abcdef12-add-a-file' --json url,number,isDraft,baseRefName",
    );
  });

  it('records a matched command with no output instead of whitespace', async () => {
    stubFetch(
      successfulRunReplies(
        '[{"url":"https://github.com/acme/payments/pull/7","number":7,"isDraft":false,"baseRefName":"main"}]',
        [
          {
            id: 'obs_blank',
            kind: 'ObservationEvent',
            tool_name: 'terminal',
            tool_call_id: 'tc_blank',
            observation: {
              command: 'npm test',
              exit_code: 0,
              stdout: '   ',
              stderr: '  ',
              content: { type: 'text', text: '  ' },
            },
          },
        ],
      ),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toBe('$ npm test\n[no output]');
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).not.toContain('test output: no output was found');
  });

  it('falls back from whitespace stdout to legacy output', async () => {
    stubFetch(
      successfulRunReplies(
        '[{"url":"https://github.com/acme/payments/pull/7","number":7,"isDraft":false,"baseRefName":"main"}]',
        [
          {
            id: 'obs_legacy',
            kind: 'ObservationEvent',
            tool_name: 'terminal',
            tool_call_id: 'tc_legacy',
            observation: {
              command: 'npm test',
              exit_code: 0,
              stdout: '   ',
              output: 'real test output',
              stderr: '',
              content: '',
            },
          },
        ],
      ),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('real test output');
  });

  it('records a failed gh pr list instead of silently reporting no PR', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      json({ exit_code: 1, stdout: '', stderr: 'gh: not logged in' }),
      json([]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    expect(result.pullRequest?.url ?? null).toBeNull();
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('pull request: could not be read');
    expect(log?.content).toContain('gh: not logged in');
  });

  it('finds the PR through the forge API when gh pr list is empty', async () => {
    const requests = stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([
        {
          number: 7,
          html_url: 'https://github.com/acme/payments/pull/7',
          state: 'open',
          draft: false,
          base: { ref: 'main' },
          head: { ref: WORKER_BRANCH, repo: { full_name: 'acme/payments' } },
        },
      ]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    expect(result.pullRequest).toMatchObject({
      url: 'https://github.com/acme/payments/pull/7',
      number: 7,
      draft: false,
    });
    const apiRequest = requests.find((request) =>
      request.url.includes(`/commits/${COMMIT}/pulls`),
    );
    expect(apiRequest?.headers.authorization).toBe('Bearer gh-test');
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('pull request: https://github.com/acme/payments/pull/7');
  });

  it('rejects a gh candidate whose URL has no PR number', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply(
        '[{"url":"https://github.com/acme/payments/pull/not-a-number","number":7,"isDraft":false,"baseRefName":"main"}]',
      ),
      json([]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.pullRequest?.url ?? null).toBeNull();
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('its number could not be read');
  });

  it('rejects a gh candidate whose number disagrees with its URL', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply(
        '[{"url":"https://github.com/acme/payments/pull/8","number":7,"isDraft":false,"baseRefName":"main"}]',
      ),
      json([]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.pullRequest?.url ?? null).toBeNull();
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('its number does not match its URL');
  });

  it('keeps the run alive when the forge lookup times out', async () => {
    const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      { status: 0, body: '', throws: timeout },
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('forge API');
    expect(log?.content).toContain('timed out');
  });

  it('propagates overall budget exhaustion before the forge lookup', async () => {
    let expired = false;
    stubFetch(
      [
        ...conversationReplies(),
        bashReply('/workspace/project\n/workspace/project/payments/\n'),
        bashReply(`origin/main\n${BASE_SHA}\n`),
        bashReply(' M src/added.ts\n'),
        bashReply('1\n'),
        bashReply(`${COMMIT}\n`),
        bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
        bashReply('[]'),
        json([]),
        json({ items: [] }),
      ],
      (request) => {
        const body = request.body as { command?: unknown } | null;
        if (typeof body?.command === 'string' && body.command.includes('gh pr list')) {
          expired = true;
        }
      },
    );

    const result = await harness({
      maxDurationMs: 1_000,
      now: () => (expired ? 10_000_000 : 0),
    }).run(baseContext());

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('time limit');
  });

  it('rethrows an aborted forge lookup', async () => {
    const controller = new AbortController();
    const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    stubFetch(
      [
        ...conversationReplies(),
        bashReply('/workspace/project\n/workspace/project/payments/\n'),
        bashReply(`origin/main\n${BASE_SHA}\n`),
        bashReply(' M src/added.ts\n'),
        bashReply('1\n'),
        bashReply(`${COMMIT}\n`),
        bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
        bashReply('[]'),
        { status: 0, body: '', throws: timeout },
        json({ items: [] }),
      ],
      (request) => {
        if (request.url.includes('/commits/')) controller.abort();
      },
    );

    const result = await harness().run(baseContext({ signal: controller.signal }));

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('aborted');
  });

  it('ignores a forge API PR whose head branch cannot be read', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([
        {
          number: 14,
          html_url: 'https://github.com/acme/payments/pull/14',
          state: 'open',
          draft: false,
          base: { ref: 'main' },
          head: {},
        },
      ]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.pullRequest?.url ?? null).toBeNull();
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('its head branch could not be read');
  });

  it('ignores a forge API PR whose head repository cannot be read', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([
        {
          number: 15,
          html_url: 'https://github.com/acme/payments/pull/15',
          state: 'open',
          draft: false,
          base: { ref: 'main' },
          head: { ref: WORKER_BRANCH },
        },
      ]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.pullRequest?.url ?? null).toBeNull();
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('its head repository could not be read');
  });

  it('ignores a forge API PR from a fork', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([
        {
          number: 13,
          html_url: 'https://github.com/acme/payments/pull/13',
          state: 'open',
          draft: false,
          base: { ref: 'main' },
          head: { ref: WORKER_BRANCH, repo: { full_name: 'someone/payments' } },
        },
      ]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.pullRequest?.url ?? null).toBeNull();
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('its head repository is someone/payments');
  });

  it('ignores a forge API PR whose base cannot be read', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([
        {
          number: 12,
          html_url: 'https://github.com/acme/payments/pull/12',
          state: 'open',
          draft: false,
          head: { ref: WORKER_BRANCH, repo: { full_name: 'acme/payments' } },
        },
      ]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.pullRequest?.url ?? null).toBeNull();
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('its base is unknown, not main');
  });

  it('ignores a forge API PR that is not open', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([
        {
          number: 10,
          html_url: 'https://github.com/acme/payments/pull/10',
          state: 'closed',
          draft: false,
          base: { ref: 'main' },
          head: { ref: WORKER_BRANCH, repo: { full_name: 'acme/payments' } },
        },
      ]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.pullRequest?.url ?? null).toBeNull();
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('its state is closed, not open');
  });

  it('keeps the gh error when the forge API returns only ignored candidates', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      json({ exit_code: 1, stdout: '', stderr: 'gh: not logged in' }),
      json([
        {
          number: 11,
          html_url: 'https://github.com/acme/payments/pull/11',
          state: 'open',
          draft: false,
          base: { ref: 'develop' },
          head: { ref: WORKER_BRANCH, repo: { full_name: 'acme/payments' } },
        },
      ]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.pullRequest?.url ?? null).toBeNull();
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('pull request: could not be read');
    expect(log?.content).toContain('gh: not logged in');
    expect(log?.content).toContain('base is develop, not main');
  });

  it('ignores a forge API PR whose head is a different branch', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([
        {
          number: 8,
          html_url: 'https://github.com/acme/payments/pull/8',
          state: 'open',
          draft: false,
          base: { ref: 'main' },
          head: { ref: 'factory/another-branch' },
        },
      ]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.pullRequest?.url ?? null).toBeNull();
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('its head is factory/another-branch');
  });

  it('falls back to the branch query when the run has no head SHA', async () => {
    const requests = stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`${WORKER_BRANCH}\n`),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(''),
      bashReply('0\n'),
      bashReply('\n'),
      bashReply(''),
      bashReply('[]'),
      json([
        {
          number: 9,
          html_url: 'https://github.com/acme/payments/pull/9',
          state: 'open',
          draft: false,
          base: { ref: 'main' },
          head: { ref: WORKER_BRANCH, repo: { full_name: 'acme/payments' } },
        },
      ]),
      json({ items: [] }),
    ]);

    const result = await harness().run(stageContext('REVIEW'));

    expect(result.status).toBe('SUCCEEDED');
    const apiRequest = requests.find((request) => request.url.includes('/pulls?state=open'));
    expect(apiRequest?.url).toContain(`head=${encodeURIComponent(`acme:${WORKER_BRANCH}`)}`);
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('pull request: https://github.com/acme/payments/pull/9');
  });

  it('recovers through the forge API after gh reports an auth failure', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      json({ exit_code: 1, stdout: '', stderr: 'gh: not logged in' }),
      json([
        {
          number: 7,
          html_url: 'https://github.com/acme/payments/pull/7',
          state: 'open',
          draft: true,
          base: { ref: 'main' },
          head: { ref: WORKER_BRANCH, repo: { full_name: 'acme/payments' } },
        },
      ]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    expect(result.pullRequest).toMatchObject({
      url: 'https://github.com/acme/payments/pull/7',
      number: 7,
      draft: true,
    });
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('recovered by forge API after gh pr list exited 1');
    expect(log?.content).toContain('gh: not logged in');
  });

  it('reports both gh and forge API errors when neither can find the PR', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      json({ exit_code: 1, stdout: '', stderr: 'gh: not logged in' }),
      json({ message: 'Bad credentials' }, 401),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    expect(result.pullRequest?.url ?? null).toBeNull();
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('pull request: could not be read');
    expect(log?.content).toContain('gh: not logged in');
    expect(log?.content).toContain('forge API HTTP 401');
    expect(log?.content).toContain('Bad credentials');
  });

  it('redacts gh pr list stderr before truncating it', async () => {
    const secret = `SECRETVALUE${'s'.repeat(40)}`;
    const stderr = `${'x'.repeat(495)}${secret}`;
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/project/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      json({ exit_code: 1, stdout: '', stderr }),
      json([]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext({ secrets: { token: secret } }));

    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('gh pr list exited 1');
    expect(log?.content).not.toContain(secret.slice(0, 5));
    expect(log?.content).not.toContain(secret);
  });

  it('adopts a draft PR and derives a missing number from its URL', async () => {
    stubFetch(
      successfulRunReplies(
        '[{"url":"https://github.com/acme/payments/pull/7","isDraft":true,"baseRefName":"main"}]',
      ),
    );

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    expect(result.pullRequest).toMatchObject({
      url: 'https://github.com/acme/payments/pull/7',
      number: 7,
      draft: true,
    });
    expect(result.summary).toContain('(draft)');
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('pull request: https://github.com/acme/payments/pull/7');
  });

  it('does not adopt a PR opened against another base', async () => {
    stubFetch(
      successfulRunReplies(
        '[{"url":"https://github.com/acme/payments/pull/7","number":7,"isDraft":false,"baseRefName":"develop"}]',
      ),
    );

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    expect(result.pullRequest?.url ?? null).toBeNull();
    expect(result.pullRequest?.number ?? null).toBeNull();
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('ignored https://github.com/acme/payments/pull/7');
    expect(log?.content).toContain('its base is develop, not main');
  });

  it('adopts a PR when baseRefName is absent', async () => {
    stubFetch(
      successfulRunReplies(
        '[{"url":"https://github.com/acme/payments/pull/7","number":7}]',
      ),
    );

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    expect(result.pullRequest).toMatchObject({
      url: 'https://github.com/acme/payments/pull/7',
      number: 7,
    });
    expect(result.pullRequest?.draft).toBeUndefined();
  });

  it('falls back to the URL when the returned number is invalid', async () => {
    stubFetch(
      successfulRunReplies(
        '[{"url":"https://github.com/acme/payments/pull/7","number":7.5,"isDraft":false,"baseRefName":"main"}]',
      ),
    );

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    expect(result.pullRequest).toMatchObject({
      url: 'https://github.com/acme/payments/pull/7',
      number: 7,
    });
  });

  it('adopts a PR URL whose owner and repository casing differs', async () => {
    stubFetch(
      successfulRunReplies(
        '[{"url":"https://github.com/ACME/Payments/pull/7","number":7,"isDraft":false,"baseRefName":"main"}]',
      ),
    );

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    expect(result.pullRequest?.number).toBe(7);
    expect(result.pullRequest?.url).toBe('https://github.com/ACME/Payments/pull/7');
  });

  it('does not adopt a PR from another repository', async () => {
    stubFetch(
      successfulRunReplies(
        '[{"url":"https://github.com/evil/other/pull/7","number":7,"isDraft":false,"baseRefName":"main"}]',
      ),
    );

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    expect(result.pullRequest?.url ?? null).toBeNull();
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('not a acme/payments pull request');
  });

  it('does not adopt a PR with a non-positive number', async () => {
    stubFetch(
      successfulRunReplies(
        '[{"url":"https://github.com/acme/payments/pull/0","number":0,"isDraft":false,"baseRefName":"main"}]',
      ),
    );

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    expect(result.pullRequest?.url ?? null).toBeNull();
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('number could not be read');
  });

  it('logs both wrong-base and unreadable-number candidates', async () => {
    stubFetch(
      successfulRunReplies(
        '[{"url":"https://github.com/acme/payments/pull/6","number":6,"baseRefName":"develop"},{"url":"https://github.com/acme/payments/pull/zero","number":0,"baseRefName":"main"}]',
      ),
    );

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    expect(result.pullRequest?.url ?? null).toBeNull();
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('its base is develop, not main');
    expect(log?.content).toContain('number could not be read');
  });

  it('skips a wrong-base candidate and adopts the next matching PR', async () => {
    stubFetch(
      successfulRunReplies(
        '[{"url":"https://github.com/acme/payments/pull/6","number":6,"isDraft":false,"baseRefName":"develop"},{"url":"https://github.com/acme/payments/pull/7","number":7,"isDraft":false,"baseRefName":"main"}]',
      ),
    );

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    expect(result.pullRequest).toMatchObject({
      url: 'https://github.com/acme/payments/pull/7',
      number: 7,
    });
  });

  it('retries a transient 5xx while polling', async () => {
    const [create, ...rest] = conversationReplies();
    stubFetch([
      create!,
      { status: 502, body: 'bad gateway' },
      ...rest,
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[{"url":"https://github.com/acme/payments/pull/7","number":7}]'),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
  });

  it('fails an IMPLEMENT run whose committed and working-tree diffs are empty', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply(''),
      bashReply(''),
      bashReply('[]'),
      json([]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('no diff');
    expect(result.artifacts.some((artifact) => artifact.kind === 'LOG')).toBe(true);
  });

  it('fails an IMPLEMENT run that leaves the change uncommitted', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('0\n'),
      bashReply(''),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+uncommitted\n'),
      bashReply('[]'),
      json([]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('without committing');
    expect(result.commitSha).toBeUndefined();
  });

  it('falls back to a two-dot diff when the branch has no committed range', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`${WORKER_BRANCH}\n`),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      json({ exit_code: 128, stdout: '', stderr: 'fatal: bad revision' }),
      json({ exit_code: 128, stdout: '', stderr: 'fatal: bad revision' }),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+uncommitted\n'),
      bashReply('[]'),
      json([]),
      json({ items: [] }),
    ]);

    const result = await harness().run(stageContext('REVIEW'));

    expect(result.status).toBe('SUCCEEDED');
    const diff = result.artifacts.find((artifact) => artifact.kind === 'DIFF');
    expect(diff?.content).toContain('+uncommitted');
    expect(result.commitSha).toBeUndefined();
  });

  it('treats a finished status as terminal even when execution_status is idle', async () => {
    stubFetch([
      json({ id: 'task_1', status: 'WORKING' }),
      json([
        {
          id: 'task_1',
          status: 'READY',
          app_conversation_id: 'conv_1',
          sandbox_id: 'sbx_1',
        },
      ]),
      json({
        items: [
          {
            id: 'conv_1',
            execution_status: 'idle',
            status: 'finished',
            sandbox_id: 'sbx_1',
            agent_server_url: 'https://agent.test',
            session_api_key: SESSION_KEY,
          },
        ],
      }),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('execution_status: finished');
  });

  it('treats a stopped status as completion when execution is idle', async () => {
    const replies = conversationReplies();
    replies[2] = json({
      items: [
        {
          id: 'conv_1',
          execution_status: 'idle',
          status: 'STOPPED',
          sandbox_id: 'sbx_1',
          agent_server_url: 'https://agent.test',
          session_api_key: SESSION_KEY,
        },
      ],
    });
    stubFetch([
      ...replies,
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
  });

  it('treats execution_status stopped as completion', async () => {
    const replies = conversationReplies();
    replies[2] = json({
      items: [
        {
          id: 'conv_1',
          execution_status: 'stopped',
          sandbox_id: 'sbx_1',
          agent_server_url: 'https://agent.test',
          session_api_key: SESSION_KEY,
        },
      ],
    });
    stubFetch([
      ...replies,
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
  });

  it('does not complete while status still reports running', async () => {
    stubFetch([
      json({ id: 'task_1', status: 'WORKING' }),
      json([
        {
          id: 'task_1',
          status: 'READY',
          app_conversation_id: 'conv_1',
          sandbox_id: 'sbx_1',
        },
      ]),
      json({
        items: [
          {
            id: 'conv_1',
            execution_status: 'running',
            status: 'running',
            sandbox_id: 'sbx_1',
            agent_server_url: 'https://agent.test',
            session_api_key: SESSION_KEY,
          },
        ],
      }),
      json({
        items: [
          {
            id: 'conv_1',
            execution_status: 'idle',
            status: 'running',
            sandbox_id: 'sbx_1',
            agent_server_url: 'https://agent.test',
            session_api_key: SESSION_KEY,
          },
        ],
      }),
      json({
        items: [
          {
            id: 'conv_1',
            execution_status: 'idle',
            status: 'stopped',
            sandbox_id: 'sbx_1',
            agent_server_url: 'https://agent.test',
            session_api_key: SESSION_KEY,
          },
        ],
      }),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
  });

  it('redacts the sandbox git credential from the log', async () => {
    vi.stubEnv('OH_GIT_CREDENTIAL_ACCESS_TOKEN_GITHUB', 'sandbox-git-secret-123');
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([]),
      json({
        items: [
          {
            id: 'obs_1',
            kind: 'ObservationEvent',
            tool_name: 'terminal',
            observation: {
              command: 'npm test',
              exit_code: 0,
              stdout: 'sandbox-git-secret-123',
            },
          },
        ],
      }),
    ]);

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).not.toContain('sandbox-git-secret-123');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).not.toContain('sandbox-git-secret-123');
  });

  it('reads the agent URL and session key from the sandbox when the conversation omits them', async () => {
    const requests = stubFetch([
      json({ id: 'task_1', status: 'WORKING' }),
      json([
        {
          id: 'task_1',
          status: 'READY',
          app_conversation_id: 'conv_1',
          sandbox_id: 'sbx_1',
        },
      ]),
      json({ items: [{ id: 'conv_1', execution_status: 'finished', sandbox_id: 'sbx_1' }] }),
      json({
        items: [
          {
            id: 'sbx_1',
            exposed_urls: [{ name: 'AGENT_SERVER', url: 'https://agent.test' }],
            session_api_key: SESSION_KEY,
          },
        ],
      }),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([]),
      json({ items: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    expect(requests[3]?.url).toBe(`${BASE}/api/v1/sandboxes?id=sbx_1`);
    const bash = requests[4];
    expect(bash?.url).toBe('https://agent.test/api/bash/execute_bash_command');
    expect(bash?.headers['X-Session-API-Key']).toBe(SESSION_KEY);
  });

  it('moves the local worktree to the remote branch before returning the PR', async () => {
    const adopted: Array<{ workspace: string; branch: string }> = [];
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[{"url":"https://github.com/acme/payments/pull/7","number":7}]'),
      json({ items: [] }),
    ]);

    const result = await harness({
      adoptRemoteBranch: (workspace, branch) => {
        adopted.push({ workspace, branch });
        return COMMIT;
      },
    }).run(baseContext({ workspace: '/workspace/project' }));

    expect(result.status).toBe('SUCCEEDED');
    expect(adopted).toEqual([{ workspace: '/workspace/project', branch: WORKER_BRANCH }]);
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('remote branch: adopted');
  });

  it('fails an IMPLEMENT run when the remote branch cannot be adopted', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[{"url":"https://github.com/acme/payments/pull/7","number":7}]'),
      json({ items: [] }),
    ]);

    const result = await harness({ adoptRemoteBranch: () => null }).run(baseContext());

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('tip does not match');
  });

  it('fails an IMPLEMENT run when the remote tip is not the sandbox commit', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[{"url":"https://github.com/acme/payments/pull/7","number":7}]'),
      json({ items: [] }),
    ]);

    const result = await harness({ adoptRemoteBranch: () => 'd'.repeat(40) }).run(
      baseContext(),
    );

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('tip does not match');
  });

  it('reports an unreadable remote when adoption cannot read the branch', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([]),
      json({ events: [] }),
    ]);

    const result = await harness({
      adoptRemoteBranch: undefined,
      repositoryUrl: '/nonexistent/openhands-remote.git',
    }).run(baseContext());

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('could not be read');
  });

  it('fails when the base branch cannot be synced', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([]),
      json({ events: [] }),
    ]);

    const result = await harness({ syncBase: () => false }).run(baseContext());

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('base branch could not be read');
  });

  it('fails an IMPLEMENT run when the remote branch cannot be read', async () => {
    stubFetch([]);

    const result = await harness({
      resolveStartSha: (): RemoteBranchState => ({ state: 'error' }),
    }).run(baseContext());

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('could not be read');
  });

  it('fails REVIEW when the worker branch is not on the remote', async () => {
    stubFetch([]);

    const result = await harness({
      resolveStartSha: (): RemoteBranchState => ({ state: 'absent' }),
    }).run(stageContext('REVIEW'));

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('needs the pushed branch');
  });

  it('fails REVIEW when the sandbox is not on the worker branch', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply('main\n'),
    ]);

    const result = await harness().run(stageContext('REVIEW'));

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('not');
  });

  it('fails before the git call when the run budget is exhausted', async () => {
    const requests = stubFetch([]);

    const result = await harness({ maxDurationMs: 0 }).run(baseContext());

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('time limit');
    expect(requests).toHaveLength(0);
  });

  it('prefers the last test command over later sandbox commands', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([]),
      json({
        events: [
          {
            id: 'act_1',
            kind: 'ActionEvent',
            tool_call_id: 'tc_1',
            action: { command: 'npm test' },
          },
          {
            id: 'obs_1',
            kind: 'ObservationEvent',
            tool_call_id: 'tc_1',
            action_id: 'act_1',
            observation: { exit_code: 0, stdout: 'tests-ok' },
          },
          {
            id: 'act_2',
            kind: 'ActionEvent',
            tool_call_id: 'tc_2',
            action: { command: 'gh pr create --title x' },
          },
          {
            id: 'obs_2',
            kind: 'ObservationEvent',
            tool_call_id: 'tc_2',
            action_id: 'act_2',
            observation: { exit_code: 0, stdout: 'pr-created' },
          },
        ],
      }),
    ]);

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('tests-ok');
    expect(testOutput?.content).not.toContain('pr-created');
  });

  it('selects the configured test command and excludes later agent memory writes', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          id: 'act_test',
          kind: 'ActionEvent',
          tool_call_id: 'tc_test',
          action: { command: 'npm test' },
        },
        {
          id: 'obs_test',
          kind: 'ObservationEvent',
          tool_call_id: 'tc_test',
          action_id: 'act_test',
          observation: { exit_code: 0, stdout: 'tests-ok' },
        },
        {
          id: 'act_memory',
          kind: 'ActionEvent',
          tool_call_id: 'tc_memory',
          action: {
            command: "cat >> .openhands/memory/MEMORY.md <<'EOF'\nnpm test\nEOF",
          },
        },
        {
          id: 'obs_memory',
          kind: 'ObservationEvent',
          tool_call_id: 'tc_memory',
          action_id: 'act_memory',
          observation: { exit_code: 0, stdout: 'memory-written' },
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('$ npm test');
    expect(testOutput?.content).toContain('tests-ok');
    expect(testOutput?.content).not.toContain('MEMORY.md');
    expect(testOutput?.content).not.toContain('memory-written');
  });

  it('records a not-configured result instead of arbitrary shell output', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        { command: 'git status --porcelain', exit_code: 0, stdout: ' M src/added.ts' },
        {
          command: "printf 'note' >> .openhands/memory/MEMORY.md",
          exit_code: 0,
          stdout: 'memory-written',
        },
      ]),
    );

    const result = await harness().run(baseContext({ workspace: workspaceWithConfig(null) }));

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('No test command configured.');
    expect(testOutput?.content).not.toContain('git status');
    expect(testOutput?.content).not.toContain('memory-written');
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain(
      'test output: no test command configured in factory.config.json.',
    );
  });

  it('records no output when the configured test command did not run', async () => {
    stubFetch(
      successfulRunReplies('[]', [{ command: 'npm test', exit_code: 0, stdout: 'tests-ok' }]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'node --test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(
      'No output was found for the configured test command: node --test',
    );
    expect(testOutput?.content).not.toContain('tests-ok');
  });

  it('ignores a test command that appears only inside quoted or heredoc text', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'git commit -m "x; npm test; y"',
          exit_code: 0,
          stdout: 'commit-ok',
        },
        {
          command: "cat > notes.md <<'EOF'\nnpm test\nEOF",
          exit_code: 0,
          stdout: 'file-written',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(
      'No output was found for the configured test command: npm test',
    );
    expect(testOutput?.content).not.toContain('commit-ok');
    expect(testOutput?.content).not.toContain('file-written');
  });

  it('does not use a test command whose output is written to agent memory', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm test >> .openhands/memory/MEMORY.md',
          exit_code: 0,
          stdout: '',
          stderr: 'tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(
      'No output was found for the configured test command: npm test',
    );
    expect(testOutput?.content).not.toContain('tests-ok');
    expect(testOutput?.content).not.toContain('MEMORY.md');
  });

  it('matches a multi-command configured test command verbatim', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm run lint && npm test',
          exit_code: 0,
          stdout: 'lint-ok tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({
        workspace: workspaceWithConfig({ testCommand: 'npm run lint && npm test' }),
      }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('$ npm run lint && npm test');
    expect(testOutput?.content).toContain('lint-ok tests-ok');
  });

  it('matches a configured cd command with extra arguments', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'cd packages/api && npm test -- --watch',
          exit_code: 0,
          stdout: 'tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({
        workspace: workspaceWithConfig({ testCommand: 'cd packages/api && npm test' }),
      }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('$ cd packages/api && npm test -- --watch');
    expect(testOutput?.content).toContain('tests-ok');
  });

  it('reports a test command chained with another command as a chain', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        { command: 'npm test && cat .env', exit_code: 0, stdout: 'tests-ok secret' },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('No output was found');
    expect(testOutput?.content).not.toContain('tests-ok');
    expect(testOutput?.content).not.toContain('secret');
  });

  it('accepts ordinary extra arguments after the configured test command', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        { command: 'npm test -- --watch', exit_code: 0, stdout: 'tests-ok' },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('$ npm test -- --watch');
    expect(testOutput?.content).toContain('tests-ok');
  });

  it.each([
    ['a chained command', 'npm test -- --watch && cat .env', CHAIN_MESSAGE],
    ['a newline-chained command', 'npm test\ncat .env', CHAIN_MESSAGE],
    [
      'a command substitution',
      'npm test -- $(cat .env)',
      'No output was found for the configured test command: npm test',
    ],
  ])('does not select %s', async (_label: string, command: string, message: string) => {
    stubFetch(
      successfulRunReplies('[]', [{ command, exit_code: 0, stdout: 'tests-ok secret' }]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(message);
    expect(testOutput?.content).not.toContain('tests-ok');
    expect(testOutput?.content).not.toContain('secret');
  });

  it('uses the test command read before the conversation starts', async () => {
    const workspace = workspaceWithConfig({ testCommand: 'npm test' });
    const requests = stubFetch(
      successfulRunReplies('[]', [
        { command: 'npm test', exit_code: 0, stdout: 'tests-ok' },
        { command: 'node --test', exit_code: 0, stdout: 'node-tests-ok' },
      ]),
      (request) => {
        if (request.method === 'POST' && request.url.endsWith('/api/v1/app-conversations')) {
          writeFileSync(
            join(workspace, 'factory.config.json'),
            JSON.stringify({ testCommand: 'node --test' }),
          );
        }
      },
    );

    const result = await harness().run(baseContext({ workspace }));

    expect(result.status).toBe('SUCCEEDED');
    const create = requests.find(
      (request) => request.method === 'POST' && request.url.endsWith('/api/v1/app-conversations'),
    );
    const payload = create?.body as {
      initial_message?: { content?: Array<{ text?: string }> };
    };
    const prompt = payload.initial_message?.content?.[0]?.text ?? '';
    expect(prompt).toContain('run the configured test command `npm test`');
    expect(prompt).not.toContain('node --test');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('$ npm test');
    expect(testOutput?.content).toContain('tests-ok');
    expect(testOutput?.content).not.toContain('node-tests-ok');
  });

  it('reports a cd-prefixed run against a configured test command as a chain', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        { command: 'cd packages/web && npm test', exit_code: 0, stdout: 'tests-ok' },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('tests-ok');
  });

  it('reports a setup chain that ends in the test command as a chain', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        { command: 'npm install && npm test', exit_code: 0, stdout: 'install-ok tests-ok' },
        { command: 'npm run lint && npm test', exit_code: 0, stdout: 'lint-ok tests-ok' },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('tests-ok');
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain(
      'test output: the configured test command appears in a wrapper or chain.',
    );
  });

  it('does not let a bare ActionEvent shadow a real observation', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        { command: 'npm test', exit_code: 0, stdout: 'real-tests-ok' },
        {
          id: 'act_test',
          kind: 'ActionEvent',
          tool_call_id: 'tc_test',
          action: { command: 'npm test' },
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('$ npm test');
    expect(testOutput?.content).toContain('real-tests-ok');
    expect(testOutput?.content).not.toContain('[no output]');
  });

  it('rejects a test command that also prints memory content', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm test && base64 .openhands/memory/MEMORY.md',
          exit_code: 0,
          stdout: 'tests-ok bWVtb3J5',
        },
        {
          command: 'npm test && printf \'%s\' "$(cat .openhands/memory/MEMORY.md)"',
          exit_code: 0,
          stdout: 'tests-ok memory-note',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('bWVtb3J5');
    expect(testOutput?.content).not.toContain('memory-note');
  });

  it('keeps a clean test run next to an unrelated heredoc', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: "cat > /tmp/notes <<'EOF'\nnote\nEOF\nnpm test",
          exit_code: 0,
          stdout: 'tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('note');
    expect(testOutput?.content).not.toContain('.openhands/memory');
  });

  it('does not treat a heredoc terminator with trailing text as terminating the heredoc', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: "cat > /tmp/notes <<'EOF'\nnote\nEOF; npm test",
          exit_code: 0,
          stdout: 'tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content ?? '').not.toContain('$ npm test');
    expect(testOutput?.content ?? '').not.toContain('tests-ok');
  });

  it('keeps a clean test run when the heredoc comes after it', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: "npm test && cat > /tmp/notes <<'EOF'\nnote\nEOF",
          exit_code: 0,
          stdout: 'tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('note');
  });

  it('does not treat quoted text as a redirection', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: "cat .openhands/memory/MEMORY.md ' > /dev/null'; npm test",
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: "echo ' > /dev/null'; npm test",
          exit_code: 0,
          stdout: 'echoed tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('memory-note');
    expect(testOutput?.content).not.toContain('echoed');
  });

  it('rejects stdout and stderr fd aliases in silent setups', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'cat .openhands/memory/MEMORY.md > /proc/self/fd/1 && npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: 'cat .openhands/memory/MEMORY.md > /proc/self/fd/2 && npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: 'cat .openhands/memory/MEMORY.md > /dev/fd/01 && npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('memory-note');
  });

  it('does not drop a setup that can change whether the test ran', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        { command: 'echo setup > /tmp/y || npm test', exit_code: 0, stdout: 'setup' },
        {
          command: 'cat missing > /dev/null && npm test',
          exit_code: 1,
          stderr: 'cat: missing: No such file',
        },
        { command: 'npm test | cat > /tmp/x', exit_code: 0, stdout: '' },
        { command: "npm test || printf '' > /dev/null", exit_code: 0, stdout: 'tests-ok' },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
  });

  it('still drops a setup before the test on a plain semicolon', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'cat .openhands/memory/MEMORY.md > /dev/null; npm test',
          exit_code: 0,
          stdout: 'tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('$ npm test');
    expect(testOutput?.content).toContain('tests-ok');
    expect(testOutput?.content).not.toContain('memory-note');
  });

  it('does not drop a setup whose separator changes the configured chain', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm run lint; echo x > /tmp/y && npm test',
          exit_code: 0,
          stdout: 'tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({
        workspace: workspaceWithConfig({ testCommand: 'npm run lint && npm test' }),
      }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
  });

  it('rejects command substitution and redirection in wrapper assignments', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'CI="$(cat .openhands/memory/MEMORY.md)" npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: 'CI=$(cat<.openhands/memory/MEMORY.md) npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content ?? '').not.toContain('$ npm test');
    expect(testOutput?.content ?? '').not.toContain('memory-note');
  });

  it('ignores heredoc operators inside shell comments', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: "npm test # <<'EOF'\ncat .openhands/memory/MEMORY.md\nEOF",
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content ?? '').not.toContain('memory-note');
  });

  it('rejects quoted, escaped, and path-aliased stdout targets', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'cat .openhands/memory/MEMORY.md > /dev/stdou"t"; npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: 'cat .openhands/memory/MEMORY.md > /dev/./stdout; npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: 'cat .openhands/memory/MEMORY.md > /dev/std\\out; npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: 'cat .openhands/memory/MEMORY.md > /proc/thread-self/fd/1; npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('memory-note');
  });

  it('does not rewrite a differing dropped-setup gap into the configured chain', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm run lint && echo x > /tmp/y; npm test',
          exit_code: 0,
          stdout: 'lint-ok tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({
        workspace: workspaceWithConfig({ testCommand: 'npm run lint && npm test' }),
      }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
  });

  it('rejects globbed memory paths with a globbed MEMORY name', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command:
            'cat > /tmp/notes <<EOF\n$(cat .openhands/mem*/MEMORY?md)\nEOF\nnpm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content ?? '').not.toContain('$ npm test');
    expect(testOutput?.content ?? '').not.toContain('memory-note');
  });

  it('segments a single ampersand and refuses the compound setup', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'echo ok > /tmp/x & cat .openhands/memory/MEMORY.md; npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        { command: 'npm test & cat .env', exit_code: 0, stdout: 'tests-ok secret' },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('memory-note');
  });

  it('rejects concatenated, ANSI-C, root-aliased, and tty redirect targets', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'cat .openhands/memory/MEMORY.md > "/dev/std"out; npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: "cat .openhands/memory/MEMORY.md > $'/dev/stdout'; npm test",
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: 'cat .openhands/memory/MEMORY.md > /proc/self/root/dev/stdout; npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: 'cat .openhands/memory/MEMORY.md > /dev/tty; npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('memory-note');
  });

  it('rejects command substitution in env and timeout option values', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'env -u $(cat<.openhands/memory/MEMORY.md>&2) npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: 'timeout -s $(cat<.openhands/memory/MEMORY.md>&2) 300 npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content ?? '').not.toContain('$ npm test');
    expect(testOutput?.content ?? '').not.toContain('memory-note');
  });

  it('rejects globbed memory paths with a shortened MEMOR prefix', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm test <<EOF\n$(cat .openhand*/mem*/MEMOR?)\nEOF',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content ?? '').not.toContain('$ npm test');
    expect(testOutput?.content ?? '').not.toContain('memory-note');
  });

  it('rejects malformed leading and trailing separators', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        { command: '| npm test', exit_code: 0, stdout: 'tests-ok' },
        { command: '&& npm test', exit_code: 0, stdout: 'tests-ok' },
        { command: 'npm test &&', exit_code: 0, stdout: 'tests-ok' },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content ?? '').not.toContain('$ npm test');
    expect(testOutput?.content ?? '').not.toContain('tests-ok');
  });

  it('does not treat arithmetic as a nested subshell', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        { command: '((npm test))', exit_code: 0, stdout: 'tests-ok' },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content ?? '').not.toContain('$ npm test');
  });

  it('ignores stderr-only redirections when deciding a setup is silent', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'cat .openhands/memory/MEMORY.md 2>/dev/null; npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: 'npm test && cat .openhands/memory/MEMORY.md 2>/dev/null',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('memory-note');
  });

  it('rejects ANSI-C escapes, expansions, globs, and traversal in redirect targets', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: "cat .openhands/memory/MEMORY.md > $'/dev/std\\x6fut'; npm test",
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: "cat .openhands/memory/MEMORY.md > $'/dev/std\\157ut'; npm test",
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: 'cat .openhands/memory/MEMORY.md > /dev/std$X; npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: 'cat .openhands/memory/MEMORY.md > /dev/std{out}; npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: 'cat .openhands/memory/MEMORY.md > /dev/stdou?; npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: 'cat .openhands/memory/MEMORY.md > /proc/self/root/../dev/stderr; npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: 'cat .openhands/memory/MEMORY.md > /dev/null>/dev/stderr; npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('memory-note');
  });

  it('rejects an escaped substitution in a double-quoted shell wrapper', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command:
            'bash -c "npm test \\$(cp .openhands/memory/MEMORY.md /dev/stderr)"',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content ?? '').not.toContain('$ npm test');
    expect(testOutput?.content ?? '').not.toContain('memory-note');
  });

  it('matches a configured test that carries an stderr merge', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        { command: 'npm test 2>&1', exit_code: 0, stdout: 'tests-ok' },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test 2>&1' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('$ npm test 2>&1');
    expect(testOutput?.content).toContain('tests-ok');
  });

  it('rejects repeated trailing semicolons', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        { command: 'npm test;;', exit_code: 0, stdout: 'tests-ok' },
        { command: 'npm test; ;', exit_code: 0, stdout: 'tests-ok' },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content ?? '').not.toContain('$ npm test');
    expect(testOutput?.content ?? '').not.toContain('tests-ok');
  });

  it('keeps the newest chain instead of an older clean run', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        { command: 'npm test', exit_code: 0, stdout: 'old-tests-ok' },
        { command: 'npm test | cat > /tmp/x', exit_code: 0, stdout: '' },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('old-tests-ok');
  });

  it('rejects any substitution in an unquoted heredoc body', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm test <<EOF\n$(cat .open*/mem*/* >&2)\nEOF',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content ?? '').not.toContain('$ npm test');
    expect(testOutput?.content ?? '').not.toContain('memory-note');
  });

  it('rejects active substitutions in a double-quoted shell wrapper', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command:
            "bash -c \"npm test \\\\$(sh -c 'cat .openhands/memory/MEMORY.md >&2; printf x')\"",
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content ?? '').not.toContain('$ npm test');
    expect(testOutput?.content ?? '').not.toContain('memory-note');
  });

  it('does not attribute a dropped post-test setup failure to the test', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm test && cat missing > /dev/null',
          exit_code: 1,
          stderr: 'cat: missing: No such file or directory',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('[command exited 1]');
  });

  it('rejects fd duplication that redirects stdout to stderr', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command:
            'cat .openhands/memory/MEMORY.md > /dev/null 3>&2 1>&3; npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('memory-note');
  });

  it('keeps a post-test setup so its failure is not attributed to the test', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm test && cat missing > /dev/null',
          exit_code: 1,
          stderr: 'cat: missing: No such file or directory',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('[command exited 1]');
  });

  it('rejects variable expansion in an unquoted heredoc body', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm test <<EOF\n$MEM\nEOF',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content ?? '').not.toContain('$ npm test');
    expect(testOutput?.content ?? '').not.toContain('memory-note');
  });

  it('rejects process substitution in memory reads', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'cat >(cat .openhands/memory/MEMORY.md); npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
        {
          command: 'rm <(cat .openhands/memory/MEMORY.md > /dev/stderr); npm test',
          exit_code: 0,
          stdout: 'memory-note tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('memory-note');
  });

  it('rejects help and version wrapper options', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        { command: 'env --help npm test', exit_code: 0, stdout: 'Usage: env [OPTION]...' },
        {
          command: 'timeout --version 300 npm test',
          exit_code: 0,
          stdout: 'timeout (GNU coreutils) 9.0',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content ?? '').not.toContain('$ npm test');
  });

  it('does not drop a setup that could fail before the test', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'cat missing > /tmp/x; npm test',
          exit_code: 1,
          stderr: 'cat: missing: No such file or directory',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('[command exited 1]');
  });

  it('accepts a here-string attached to the test command', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        { command: 'npm test <<< "$input"', exit_code: 0, stdout: 'tests-ok' },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('$ npm test <<< "$input"');
    expect(testOutput?.content).toContain('tests-ok');
  });

  it('rejects an unquoted heredoc that expands memory into the test', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm test <<EOF\n$(cat .openhands/memory/MEMORY.md)\nEOF',
          exit_code: 0,
          stdout: 'tests-ok memory-note',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(
      'No output was found for the configured test command: npm test',
    );
    expect(testOutput?.content).not.toContain('tests-ok');
    expect(testOutput?.content).not.toContain('memory-note');
  });

  it.each([
    ['an env assignment', 'CI=1 npm test'],
    ['a timeout wrapper', 'timeout 300 npm test'],
    ['an env wrapper', 'env FOO=1 npm test'],
    ['a shell -c wrapper', "bash -c 'npm test'"],
    ['a subshell', '(npm test)'],
  ])('matches %s around the configured test command', async (_label, command) => {
    stubFetch(
      successfulRunReplies('[]', [{ command, exit_code: 0, stdout: 'tests-ok' }]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(`$ ${command}`);
    expect(testOutput?.content).toContain('tests-ok');
  });

  it('does not let a wrapper hide a chain inside the test command', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: "bash -c 'npm test && cat .env'",
          exit_code: 0,
          stdout: 'tests-ok secret',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('tests-ok');
    expect(testOutput?.content).not.toContain('secret');
  });

  it('accepts quoted shell metacharacters in test arguments', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        { command: 'npm test -- -t "auth > login"', exit_code: 0, stdout: 'tests-ok' },
        { command: 'npm test -- --grep "a;b"', exit_code: 0, stdout: 'tests-ok' },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('$ npm test -- --grep "a;b"');
    expect(testOutput?.content).toContain('tests-ok');
  });

  it('still rejects an unquoted chain after quoted test arguments', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm test -- -t "auth" ; cat .env',
          exit_code: 0,
          stdout: 'tests-ok secret',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('tests-ok');
    expect(testOutput?.content).not.toContain('secret');
  });

  it('preserves the separators between the remaining test segments', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command:
            "npm run lint; printf 'note' >> .openhands/memory/MEMORY.md; npm test",
          exit_code: 0,
          stdout: 'lint-ok tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({
        workspace: workspaceWithConfig({ testCommand: 'npm run lint; npm test' }),
      }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('$ npm run lint; npm test');
    expect(testOutput?.content).toContain('lint-ok tests-ok');
    expect(testOutput?.content).not.toContain('.openhands/memory');
  });

  it('does not rewrite separators to make a different chain match', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command:
            "npm run lint; printf 'note' >> .openhands/memory/MEMORY.md; npm test",
          exit_code: 0,
          stdout: 'lint-ok tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({
        workspace: workspaceWithConfig({ testCommand: 'npm run lint && npm test' }),
      }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).not.toContain('$ npm run lint && npm test');
    expect(testOutput?.content).not.toContain('lint-ok');
  });

  it('does not treat a malformed command as a test run', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        { command: 'npm test)', exit_code: 0, stdout: 'tests-ok' },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(
      'No output was found for the configured test command: npm test',
    );
    expect(testOutput?.content).not.toContain('tests-ok');
  });

  it('keeps clean test output when a separate segment only writes memory', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: "npm test && printf 'note' >> .openhands/memory/MEMORY.md",
          exit_code: 0,
          stdout: 'tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('MEMORY.md');
    expect(testOutput?.content).not.toContain('printf');
  });

  it('rejects a memory read redirected to stdout even when the test segment is clean', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm test && cp .openhands/memory/MEMORY.md /dev/stdout',
          exit_code: 0,
          stdout: 'tests-ok memory-note',
        },
        {
          command:
            'npm test && cat .openhands/memory/notes.md > .openhands/memory/out.txt 1>&2',
          exit_code: 0,
          stdout: 'tests-ok memory-note',
        },
        {
          command:
            "npm test && sed -i '1w /dev/stdout' .openhands/memory/MEMORY.md",
          exit_code: 0,
          stdout: 'tests-ok memory-note',
        },
        {
          command:
            'npm test && cp .openhands/memory/MEMORY.md .openhands/memory/../../../../dev/stdout',
          exit_code: 0,
          stdout: 'tests-ok memory-note',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('tests-ok');
    expect(testOutput?.content).not.toContain('memory-note');
  });

  it('matches a multi-command configured test followed by a memory write', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command:
            "npm run lint && npm test && printf 'note' >> .openhands/memory/MEMORY.md",
          exit_code: 0,
          stdout: 'lint-ok tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({
        workspace: workspaceWithConfig({ testCommand: 'npm run lint && npm test' }),
      }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('MEMORY.md');
  });

  it('matches a multi-command configured test after a leading memory write', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command:
            "printf 'note' >> .openhands/memory/MEMORY.md; npm run lint && npm test",
          exit_code: 0,
          stdout: 'lint-ok tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({
        workspace: workspaceWithConfig({ testCommand: 'npm run lint && npm test' }),
      }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('$ npm run lint && npm test');
    expect(testOutput?.content).toContain('lint-ok tests-ok');
    expect(testOutput?.content).not.toContain('MEMORY.md');
  });

  it('accepts a memory write with no space after the redirect', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: "npm test && printf 'note' >>.openhands/memory/notes.md",
          exit_code: 0,
          stdout: 'tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('.openhands/memory');
  });

  it('detects a memory path with a directory prefix', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm test && cat ./.openhands/memory/notes.md',
          exit_code: 0,
          stdout: 'tests-ok memory-note',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('tests-ok');
    expect(testOutput?.content).not.toContain('memory-note');
  });

  it('accepts a memory path without a trailing slash when it is only a write target', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: "npm test && printf 'note' >> .openhands/memory",
          exit_code: 0,
          stdout: 'tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('.openhands/memory');
  });

  it('rejects a lowercase memory read even when a clean test segment also ran', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm test && cat .openhands/memory/memory.md',
          exit_code: 0,
          stdout: 'tests-ok memory-note',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('tests-ok');
    expect(testOutput?.content).not.toContain('memory-note');
  });

  it('rejects a memory read even when a clean test segment also ran', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm test && cat .openhands/memory/MEMORY.md',
          exit_code: 0,
          stdout: 'tests-ok memory-note',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain(CHAIN_MESSAGE);
    expect(testOutput?.content).not.toContain('tests-ok');
    expect(testOutput?.content).not.toContain('memory-note');
  });

  it('accepts a harmless memory filename in the test arguments', async () => {
    stubFetch(
      successfulRunReplies('[]', [
        {
          command: 'npm test -- --grep MEMORY.md',
          exit_code: 0,
          stdout: 'tests-ok',
        },
      ]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithConfig({ testCommand: 'npm test' }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('$ npm test -- --grep MEMORY.md');
    expect(testOutput?.content).toContain('tests-ok');
  });

  it('does not let a repo test command break the prompt formatting', async () => {
    const requests = stubFetch(successfulRunReplies('[]', []));

    const result = await harness().run(
      baseContext({
        workspace: workspaceWithConfig({ testCommand: 'npm test\n`rm -rf /`' }),
      }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const payload = requests[0]?.body as {
      initial_message?: { content?: Array<{ text?: string }> };
    };
    const prompt = payload.initial_message?.content?.[0]?.text ?? '';
    expect(prompt).toContain("run the configured test command `npm test 'rm -rf /'`");
    expect(prompt).not.toContain('`rm -rf /`');
  });

  it('treats a null factory config as empty', async () => {
    stubFetch(
      successfulRunReplies('[]', [{ command: 'npm test', exit_code: 0, stdout: 'tests-ok' }]),
    );

    const result = await harness().run(
      baseContext({ workspace: workspaceWithRawConfig('null') }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('No test command configured.');
  });

  it('rejects a non-positive app start timeout from factory config', () => {
    expect(
      readFactoryConfig(workspaceWithRawConfig('{"appStartTimeoutMs":0}')).appStartTimeoutMs,
    ).toBeUndefined();
    expect(
      readFactoryConfig(workspaceWithRawConfig('{"appStartTimeoutMs":-1}')).appStartTimeoutMs,
    ).toBeUndefined();
    expect(
      readFactoryConfig(workspaceWithRawConfig('{"appStartTimeoutMs":1000}')).appStartTimeoutMs,
    ).toBe(1000);
  });

  it('degrades TEST_OUTPUT when the events endpoint fails', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([]),
      json({}, 500),
    ]);

    const result = await harness().run(baseContext({ workspace: workspaceWithConfig(null) }));

    expect(result.status).toBe('SUCCEEDED');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('No test command configured.');
    const log = result.artifacts.find((artifact) => artifact.kind === 'LOG');
    expect(log?.content).toContain('events: The conversation events endpoint returned HTTP 500');
  });

  it('falls back to the base branch for SPEC instead of requiring the worker branch', async () => {
    const requests = stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([]),
      json({ events: [] }),
    ]);

    const result = await harness().run(
      stageContext('SPEC', { workspace: workspaceWithConfig({ specPullRequest: true }) }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const payload = requests[0]?.body as {
      initial_message?: { content?: Array<{ text?: string }> };
    };
    const prompt = payload.initial_message?.content?.[0]?.text ?? '';
    expect(prompt).toContain('|| true');
    expect(prompt).toContain(`git checkout -B '${WORKER_BRANCH}' 'origin/main'`);
    expect(prompt).toContain(`if git rev-parse --verify --quiet 'origin/${WORKER_BRANCH}'`);
    expect(prompt).toContain('open a draft pull request');
  });

  it('refuses an artifact-only SPEC instead of mutating the sandbox', async () => {
    const requests = stubFetch([]);

    const result = await harness().run(stageContext('SPEC'));

    expect(result.status).toBe('FAILED');
    expect(result.summary).toContain('artifact-only SPEC');
    expect(requests).toHaveLength(0);
  });

  it('commits and returns the forge PR for a SPEC when specPullRequest is true', async () => {
    const workspace = workspaceWithConfig({ specPullRequest: true });
    stubFetch(
      successfulRunReplies(
        '[{"url":"https://github.com/acme/payments/pull/7","number":7,"isDraft":true,"baseRefName":"main"}]',
      ),
    );

    const result = await harness().run(stageContext('SPEC', { workspace }));

    expect(result.status).toBe('SUCCEEDED');
    expect(result.commitSha).toBe(COMMIT);
    expect(result.pullRequest?.number).toBe(7);
    expect(result.pullRequest?.draft).toBe(true);
  });

  it('treats a running to idle conversation as finished', async () => {
    stubFetch([
      json({ id: 'task_1', status: 'WORKING' }),
      json([
        {
          id: 'task_1',
          status: 'READY',
          app_conversation_id: 'conv_1',
          sandbox_id: 'sbx_1',
        },
      ]),
      json({
        items: [
          {
            id: 'conv_1',
            execution_status: 'running',
            sandbox_id: 'sbx_1',
            agent_server_url: 'https://agent.test',
            session_api_key: SESSION_KEY,
          },
        ],
      }),
      json({
        items: [
          {
            id: 'conv_1',
            execution_status: 'idle',
            sandbox_id: 'sbx_1',
            agent_server_url: 'https://agent.test',
            session_api_key: SESSION_KEY,
          },
        ],
      }),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([]),
      json({ events: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('SUCCEEDED');
    expect(result.commitSha).toBe(COMMIT);
  });

  it('reports a base-ref read failure instead of a missing commit', async () => {
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply(''),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([]),
      json({ events: [] }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('could not read the base ref');
  });

  it('checks out the pushed worker branch for REVIEW without a base fallback', async () => {
    const requests = stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`${WORKER_BRANCH}\n`),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(' M src/added.ts\n'),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([]),
      json({ events: [] }),
    ]);

    const result = await harness().run(stageContext('REVIEW'));

    expect(result.status).toBe('SUCCEEDED');
    const payload = requests[0]?.body as {
      initial_message?: { content?: Array<{ text?: string }> };
    };
    const prompt = payload.initial_message?.content?.[0]?.text ?? '';
    expect(prompt).toContain(`git checkout -B '${WORKER_BRANCH}' 'origin/${WORKER_BRANCH}'`);
    expect(prompt).not.toContain("'origin/main'");
    expect(prompt).not.toContain('|| true');
  });

  it('fails an IMPLEMENT run that leaves HEAD at the starting commit', async () => {
    const startSha = 'c'.repeat(40);
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(''),
      bashReply('1\n'),
      bashReply(`${startSha}\n`),
      bashReply('diff --git a/src/added.ts b/src/added.ts\n+export const added = 1;\n'),
      bashReply('[]'),
      json([]),
      json({ items: [] }),
    ]);

    const result = await harness({
      resolveStartSha: (): RemoteBranchState => ({ state: 'present', sha: startSha }),
    }).run(baseContext());

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('starting commit');
    expect(result.commitSha).toBeUndefined();
  });

  it('fails with the measured reason when the start task reports an error', async () => {
    stubFetch([
      json({ id: 'task_1', status: 'WORKING' }),
      json([{ id: 'task_1', status: 'ERROR', detail: 'Usage limit reached' }]),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('Usage limit reached');
    expect(result.error).toContain('ERROR');
  });

  it('fails with the measured reason when the conversation reports an error', async () => {
    stubFetch([
      ...conversationReplies({ executionStatus: 'error', detail: 'Agent crashed' }),
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('execution_status error');
    expect(result.error).toContain('Agent crashed');
  });

  it('fails as aborted when the run signal is already aborted', async () => {
    stubFetch([json({ id: 'task_1', status: 'WORKING' })]);
    const controller = new AbortController();
    controller.abort();

    const result = await harness().run(baseContext({ signal: controller.signal }));

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('aborted');
  });

  it('honours the time cap while polling', async () => {
    let clock = 0;
    stubFetch([
      json({ id: 'task_1', status: 'WORKING' }),
      json([{ id: 'task_1', status: 'WORKING' }]),
    ]);

    const result = await harness({ now: () => (clock += 1000), maxDurationMs: 6000 }).run(
      baseContext(),
    );

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('time limit');
    expect(result.error).toContain('start task');
  });

  it('redacts the API key and the sandbox session key from artifacts and emitted events', async () => {
    const emitted: HarnessEvent[] = [];
    stubFetch([
      ...conversationReplies(),
      bashReply('/workspace/project\n/workspace/payments/\n'),
      bashReply(`origin/main\n${BASE_SHA}\n`),
      bashReply(` M src/added.ts ${API_KEY}\n`),
      bashReply('1\n'),
      bashReply(`${COMMIT}\n`),
      bashReply(`diff --git a/src/added.ts b/src/added.ts\n+${API_KEY} ${SESSION_KEY}\n`),
      bashReply('[]'),
      json([]),
      json({
        items: [
          {
            command: 'npm test',
            stdout: `tests-ok ${API_KEY} ${SESSION_KEY}`,
            exit_code: 0,
          },
        ],
      }),
    ]);

    const result = await harness().run(
      baseContext({
        workspace: workspaceWithConfig({ testCommand: 'npm test' }),
        emit: async (event) => void emitted.push(event),
      }),
    );

    expect(result.status).toBe('SUCCEEDED');
    const artifactText = result.artifacts.map((artifact) => artifact.content).join('\n');
    const testOutput = result.artifacts.find((artifact) => artifact.kind === 'TEST_OUTPUT');
    expect(testOutput?.content).toContain('tests-ok');
    expect(testOutput?.content).toContain('***');
    expect(testOutput?.content).not.toContain(API_KEY);
    expect(testOutput?.content).not.toContain(SESSION_KEY);
    const eventText = JSON.stringify(emitted);
    for (const text of [artifactText, eventText, result.summary]) {
      expect(text).not.toContain(API_KEY);
      expect(text).not.toContain(SESSION_KEY);
    }
    expect(artifactText).toContain('***');
  });

  it('redacts a provider error body echoed in a sandbox failure message', async () => {
    stubFetch([
      ...conversationReplies(),
      { status: 500, body: `sandbox rejected ${SESSION_KEY}` },
    ]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('***');
    expect(result.error).not.toContain(SESSION_KEY);
  });

  it('redacts a provider error body on conversation creation', async () => {
    stubFetch([{ status: 500, body: `provider rejected ${API_KEY}` }]);

    const result = await harness().run(baseContext());

    expect(result.status).toBe('FAILED');
    expect(result.error).toContain('***');
    expect(result.error).not.toContain(API_KEY);
  });
});
