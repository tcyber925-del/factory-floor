import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  binaryOnPath,
  probeHarness,
  probeJudge,
  type ProbeConfig,
  type ProbeDeps,
} from '../../src/core/live/probe';

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const baseConfig: ProbeConfig = {
  liveMode: true,
  openaiApiKey: undefined,
  anthropicApiKey: undefined,
  openhandsApiKey: undefined,
  githubToken: undefined,
};

function deps(
  overrides: Partial<ProbeConfig> = {},
  isOnPath: (binary: string) => boolean = () => false,
): ProbeDeps {
  return { config: { ...baseConfig, ...overrides }, isOnPath };
}

/** Creates a temp directory holding executable stubs for `binaries`. */
function binDir(...binaries: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'wf-probe-'));
  dirs.push(dir);
  for (const binary of binaries) {
    const file = join(dir, binary);
    writeFileSync(file, '#!/bin/sh\nexit 0\n');
    chmodSync(file, 0o755);
  }
  return dir;
}

describe('probeHarness', () => {
  it('reports the OpenAI-compatible harness available when its key is configured', async () => {
    await expect(probeHarness('openai', deps({ openaiApiKey: 'sk-test' }))).resolves.toEqual({
      available: true,
    });
  });

  it('names OPENAI_API_KEY when the OpenAI key is absent', async () => {
    const result = await probeHarness('openai', deps());
    expect(result.available).toBe(false);
    expect(result.reason).toContain('OPENAI_API_KEY');
  });

  it('reports the Anthropic harness available when its key is configured', async () => {
    await expect(
      probeHarness('anthropic', deps({ anthropicApiKey: 'sk-ant-test' })),
    ).resolves.toEqual({ available: true });
  });

  it('names ANTHROPIC_API_KEY when the Anthropic key is absent', async () => {
    const result = await probeHarness('anthropic', deps());
    expect(result.available).toBe(false);
    expect(result.reason).toContain('ANTHROPIC_API_KEY');
  });

  it('reports the OpenHands harness available when both credentials are configured', async () => {
    await expect(
      probeHarness('openhands', deps({ openhandsApiKey: 'oh-test', githubToken: 'gh-test' })),
    ).resolves.toEqual({ available: true });
  });

  it('names GITHUB_TOKEN when the OpenHands key is present but the token is absent', async () => {
    const result = await probeHarness('openhands', deps({ openhandsApiKey: 'oh-test' }));
    expect(result.available).toBe(false);
    expect(result.reason).toContain('GITHUB_TOKEN');
  });

  it('names OPENHANDS_API_KEY when the OpenHands key is absent', async () => {
    const result = await probeHarness('openhands', deps());
    expect(result.available).toBe(false);
    expect(result.reason).toContain('OPENHANDS_API_KEY');
  });

  it('finds a CLI harness on the injected PATH', async () => {
    const dir = binDir('claude', 'codex');
    const injected = deps({}, (binary) => binaryOnPath(binary, dir));

    await expect(probeHarness('claude-code', injected)).resolves.toEqual({ available: true });
    await expect(probeHarness('codex', injected)).resolves.toEqual({ available: true });
  });

  it('reports a missing CLI with the binary name and a remediation sentence', async () => {
    const empty = binDir();
    const injected = deps({}, (binary) => binaryOnPath(binary, empty));

    const claude = await probeHarness('claude-code', injected);
    expect(claude.available).toBe(false);
    expect(claude.reason).toContain('claude');
    expect(claude.reason).toMatch(/install/i);
    expect(claude.reason).toMatch(/PATH/);

    const codex = await probeHarness('codex', injected);
    expect(codex.available).toBe(false);
    expect(codex.reason).toContain('codex');
    expect(codex.reason).toMatch(/install/i);
  });

  it('makes every live id unavailable while LIVE_MODE is off, even with credentials and CLIs', async () => {
    const dir = binDir('claude', 'codex');
    const off = deps(
      { liveMode: false, openaiApiKey: 'sk-test', anthropicApiKey: 'sk-ant-test' },
      (binary) => binaryOnPath(binary, dir),
    );

    for (const id of ['openai', 'anthropic', 'openhands', 'claude-code', 'codex']) {
      const result = await probeHarness(id, off);
      expect(result.available).toBe(false);
      expect(result.reason).toMatch(/live mode is off/i);
    }
  });

  it('reports demo available regardless of live mode or credentials', async () => {
    await expect(probeHarness('demo', deps({ liveMode: false }))).resolves.toEqual({
      available: true,
    });
  });

  it('reports an unknown id as unavailable with a reason naming it', async () => {
    const result = await probeHarness('gemini', deps());
    expect(result.available).toBe(false);
    expect(result.reason).toContain('gemini');
  });
});

describe('probeJudge', () => {
  it('is unavailable while LIVE_MODE is off', async () => {
    const result = await probeJudge(deps({ liveMode: false, openaiApiKey: 'sk-test' }));
    expect(result.available).toBe(false);
    expect(result.reason).toMatch(/live mode is off/i);
  });

  it('is available when the OpenAI key is configured', async () => {
    await expect(probeJudge(deps({ openaiApiKey: 'sk-test' }))).resolves.toEqual({
      available: true,
    });
  });

  it('names OPENAI_API_KEY when it is absent', async () => {
    const result = await probeJudge(deps());
    expect(result.available).toBe(false);
    expect(result.reason).toContain('OPENAI_API_KEY');
  });
});

describe('no network', () => {
  const source = readFileSync(
    fileURLToPath(new URL('../../src/core/live/probe.ts', import.meta.url)),
    'utf8',
  );

  it('does not import the HTTP module', () => {
    expect(source).not.toMatch(/from\s+['"]\.\/http['"]/);
  });

  it('does not reference fetch or node:http', () => {
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toMatch(/node:http/);
  });
});
