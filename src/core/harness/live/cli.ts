import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import type { Config } from '../../../shared/config';
import { loadConfig, secretValues } from '../../../shared/config';
import { diffAgainstBase } from '../../git';
import { redact } from '../../live/http';
import { binaryOnPath, probeHarness } from '../../live/probe';
import { branchNameFor, primaryRepository } from '../../workspaces';
import type {
  ArtifactInput,
  Harness,
  HarnessContext,
  HarnessEvent,
  HarnessResult,
} from '../types';
import { buildChildEnv, MAX_TOOL_DURATION_MS } from './tools';

const MAX_ERROR_STDERR_LINES = 40;
const MAX_STDOUT_CHARS = 200_000;
const MAX_STDERR_CHARS = 100_000;

export type CliHarnessId = 'claude-code' | 'codex';

export type CliConfig = Pick<Config, 'liveMode' | 'openaiApiKey' | 'anthropicApiKey'>;

export interface CliHarnessOptions {
  config?: CliConfig;
  /** Test seam; production uses the shared 15-minute live-run limit. */
  maxDurationMs?: number;
}

interface CliSpec {
  id: CliHarnessId;
  label: string;
  binary: string;
  args(prompt: string): string[];
}

const SPECS: Record<CliHarnessId, CliSpec> = {
  'claude-code': {
    id: 'claude-code',
    label: 'Claude Code',
    binary: 'claude',
    args: (prompt) => ['-p', prompt, '--output-format', 'stream-json'],
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    binary: 'codex',
    args: (prompt) => ['exec', prompt],
  },
};

interface CliRunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  aborted: boolean;
  timedOut: boolean;
  spawnError: Error | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failed(summary: string, artifacts: ArtifactInput[] = []): HarnessResult {
  return { summary, artifacts, status: 'FAILED', error: summary };
}

function tail(current: string, chunk: string, limit: number): string {
  const next = current + chunk;
  return next.length > limit ? next.slice(-limit) : next;
}

/** Keeps the last 40 non-trailing-empty stderr lines, as the failure contract requires. */
function stderrTail(stderr: string): string {
  const lines = stderr.replace(/\r\n/g, '\n').split('\n');
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.slice(-MAX_ERROR_STDERR_LINES).join('\n');
}

function lastMeaningfulLine(output: string): string {
  const lines = output
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  return lines.length > 0 ? (lines[lines.length - 1] ?? '') : '';
}

/**
 * Claude Code emits one JSON object per line in `stream-json` mode. The final
 * `result` event carries the human-readable answer; fall back to the last line
 * so a CLI that changes its shape still yields something usable.
 */
function extractFinalText(stdout: string, id: CliHarnessId): string {
  if (id === 'claude-code') {
    let result = '';
    for (const line of stdout.replace(/\r\n/g, '\n').split('\n')) {
      if (line.trim() === '') continue;
      try {
        const event = JSON.parse(line) as { type?: unknown; result?: unknown };
        if (event.type === 'result' && typeof event.result === 'string' && event.result.trim() !== '') {
          result = event.result.trim();
        }
      } catch {
        // Not every line is a JSON event; the last-line fallback covers that.
      }
    }
    if (result !== '') return result;
  }
  return lastMeaningfulLine(stdout);
}

function buildPrompt(ctx: HarnessContext): string {
  const guidance = !ctx.allowCommands
    ? 'Commands are disabled: this is a read-only run. Inspect the repository and finish with a clear summary; do not modify files.'
    : ctx.run.stage === 'IMPLEMENT'
      ? 'This is an IMPLEMENT run: make the change, run the tests, and commit the result. A commit and a non-empty diff against the base branch are required.'
      : `This is a ${ctx.run.stage} run: inspect the repository and produce the stage output. A commit is not required.`;
  return [
    ctx.instructions,
    `Work item: ${ctx.workItem.title}`,
    ctx.workItem.prompt,
    guidance,
    `Workspace: ${ctx.workspace}. Stay inside it.`,
  ]
    .filter((part) => part.trim() !== '')
    .join('\n\n');
}

function gitValue(workspace: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd: workspace,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return null;
  }
}

function headSha(workspace: string): string | null {
  return gitValue(workspace, ['rev-parse', 'HEAD']);
}

function currentBranch(workspace: string): string | null {
  const branch = gitValue(workspace, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return branch === null || branch === '' || branch === 'HEAD' ? null : branch;
}

/**
 * Kills the CLI and anything it spawned. The child is a process-group leader
 * (`detached: true`), so killing `-pid` also stops a grandchild such as a
 * `sleep` that would otherwise keep the stdout pipe open and delay `close`.
 */
function killChild(child: ChildProcess): void {
  const pid = child.pid;
  if (pid !== undefined) {
    try {
      process.kill(-pid, 'SIGKILL');
      return;
    } catch {
      // Not a process-group leader on this platform; fall back to the child.
    }
  }
  child.kill('SIGKILL');
}

function runCli(
  spec: CliSpec,
  args: string[],
  ctx: HarnessContext,
  env: NodeJS.ProcessEnv,
  maxDurationMs: number,
): Promise<CliRunResult> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(spec.binary, args, {
        cwd: ctx.workspace,
        env,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({
        code: null,
        signal: null,
        stdout: '',
        stderr: '',
        aborted: false,
        timedOut: false,
        spawnError: error instanceof Error ? error : new Error(String(error)),
      });
      return;
    }

    let stdout = '';
    let stderr = '';
    let aborted = false;
    let timedOut = false;
    let spawnError: Error | null = null;

    const timer = setTimeout(() => {
      timedOut = true;
      killChild(child);
    }, maxDurationMs);
    const onAbort = () => {
      aborted = true;
      killChild(child);
    };
    if (ctx.signal.aborted) onAbort();
    else ctx.signal.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdout = tail(stdout, chunk.toString(), MAX_STDOUT_CHARS);
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr = tail(stderr, chunk.toString(), MAX_STDERR_CHARS);
    });
    child.on('error', (error) => {
      spawnError = error;
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      ctx.signal.removeEventListener('abort', onAbort);
      resolve({ code, signal, stdout, stderr, aborted, timedOut, spawnError });
    });
  });
}

/**
 * A CLI harness (spec §10.3) that spawns `claude -p … --output-format
 * stream-json` or `codex exec …` in the run workspace. The credential is the
 * decrypted `ctx.secrets` value; the child receives the same allowlisted
 * environment as the HTTP harnesses' `run_command`, never `process.env`.
 */
export class CliHarness implements Harness {
  readonly id: CliHarnessId;
  readonly label: string;

  constructor(
    private readonly spec: CliSpec,
    private readonly options: CliHarnessOptions = {},
  ) {
    this.id = spec.id;
    this.label = spec.label;
  }

  private config(): CliConfig {
    return this.options.config ?? loadConfig();
  }

  async isAvailable(): Promise<{ available: boolean; reason?: string }> {
    let config: CliConfig;
    try {
      config = this.config();
    } catch (error) {
      return { available: false, reason: errorMessage(error) };
    }
    return probeHarness(this.id, {
      config,
      isOnPath: (binary) => binaryOnPath(binary, process.env.PATH),
    });
  }

  async run(ctx: HarnessContext): Promise<HarnessResult> {
    let config: CliConfig;
    try {
      config = this.config();
    } catch (error) {
      return failed(errorMessage(error));
    }
    const secrets = [...Object.values(ctx.secrets), ...secretValues(config)];
    const probe = await this.isAvailable();
    if (!probe.available) {
      return failed(probe.reason ?? `${this.label} is not available.`);
    }
    try {
      return await this.execute(ctx, secrets);
    } catch (error) {
      return failed(redact(errorMessage(error), secrets));
    }
  }

  private async execute(ctx: HarnessContext, secrets: string[]): Promise<HarnessResult> {
    const emit = async (event: HarnessEvent) => {
      await ctx.emit({ ...event, payload: { ...event.payload, harness: this.id } });
    };
    const primary = primaryRepository(ctx.repositories);
    const baseBranch = ctx.run.baseBranch ?? primary?.defaultBranch ?? 'main';
    const slug = ctx.workItem.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
    const fallbackBranch = ctx.run.branch ?? branchNameFor(ctx.workItem.uid, slug || 'work');
    const beforeSha = headSha(ctx.workspace);
    const env = buildChildEnv(process.env, ctx.secrets);
    const maxDurationMs = this.options.maxDurationMs ?? MAX_TOOL_DURATION_MS;

    await emit({ type: 'message', title: `${this.label} started` });

    const result = await runCli(
      this.spec,
      this.spec.args(buildPrompt(ctx)),
      ctx,
      env,
      maxDurationMs,
    );

    const sections: string[] = [];
    if (result.stdout.trim() !== '') sections.push(`stdout:\n${result.stdout}`);
    if (result.stderr.trim() !== '') sections.push(`stderr:\n${result.stderr}`);
    const logArtifact: ArtifactInput = {
      kind: 'LOG',
      name: 'agent.log',
      content: redact(sections.join('\n\n') || '(no output)', secrets),
      mime: 'text/plain',
    };

    if (result.aborted) {
      return { ...failed('The run was aborted.'), artifacts: [logArtifact] };
    }
    if (result.timedOut) {
      const minutes = Math.round(maxDurationMs / 60_000);
      return {
        ...failed(`The ${this.label} CLI exceeded its ${minutes}-minute time limit.`),
        artifacts: [logArtifact],
      };
    }
    if (result.spawnError) {
      const message = redact(
        `The ${this.label} CLI could not be started: ${errorMessage(result.spawnError)}`,
        secrets,
      );
      await emit({ type: 'error', title: `${this.label} failed`, detail: message });
      return { ...failed(message), artifacts: [logArtifact] };
    }
    if (result.code !== 0) {
      const detail = redact(stderrTail(result.stderr), secrets) || '(no stderr)';
      const exit = result.code === null ? 'unknown' : String(result.code);
      const message = redact(
        `The ${this.label} CLI exited with code ${exit}${result.signal ? ` (${result.signal})` : ''}.\n${detail}`,
        secrets,
      );
      await emit({ type: 'error', title: `${this.label} failed`, detail: message });
      return { ...failed(message), artifacts: [logArtifact] };
    }

    const finalText = redact(extractFinalText(result.stdout, this.id), secrets);
    const afterSha = headSha(ctx.workspace);
    const commitSha = beforeSha !== null && afterSha !== null && beforeSha !== afterSha ? afterSha : null;
    const branch = currentBranch(ctx.workspace) ?? fallbackBranch;
    const requireCommit = ctx.allowCommands && ctx.run.stage === 'IMPLEMENT';

    if (requireCommit && commitSha === null) {
      return {
        ...failed(
          'This IMPLEMENT run finished without committing; a commit and a non-empty DIFF are required.',
        ),
        artifacts: [logArtifact],
      };
    }

    let diff: ReturnType<typeof diffAgainstBase> | null = null;
    if (commitSha !== null) {
      try {
        diff = diffAgainstBase(ctx.workspace, baseBranch);
      } catch (error) {
        if (requireCommit) {
          return {
            ...failed(`Could not compute the run diff: ${redact(errorMessage(error), secrets)}`),
            artifacts: [logArtifact],
          };
        }
      }
    }
    if (requireCommit && (diff === null || diff.filesChanged === 0)) {
      return {
        ...failed('The committed IMPLEMENT run produced no diff against the base branch.'),
        artifacts: [logArtifact],
      };
    }

    const artifacts: ArtifactInput[] = [];
    if (diff !== null && diff.filesChanged > 0) {
      artifacts.push({
        kind: 'DIFF',
        name: 'diff.patch',
        content: redact(diff.diff, secrets),
        mime: 'text/x-patch',
      });
    }
    artifacts.push({
      kind: 'TEST_OUTPUT',
      name: 'test-output.txt',
      content: 'No test command was captured from the CLI run.\n',
      mime: 'text/plain',
    });
    artifacts.push(logArtifact);

    const summary = finalText === '' ? '(no output)' : finalText;
    const pullRequest =
      commitSha !== null && diff !== null && diff.filesChanged > 0
        ? {
            title: redact(ctx.workItem.title, secrets),
            body: redact(`${finalText}\n\n\`\`\`\n${diff.stat.trim()}\n\`\`\``, secrets),
            branch,
            baseBranch,
          }
        : undefined;

    await emit({ type: 'message', title: summary.slice(0, 200) });

    return {
      summary,
      artifacts,
      branch,
      baseBranch,
      ...(commitSha !== null ? { commitSha } : {}),
      ...(pullRequest !== undefined ? { pullRequest } : {}),
      status: 'SUCCEEDED',
    };
  }
}

export function createCliHarness(
  id: CliHarnessId,
  options: CliHarnessOptions = {},
): CliHarness {
  return new CliHarness(SPECS[id], options);
}
