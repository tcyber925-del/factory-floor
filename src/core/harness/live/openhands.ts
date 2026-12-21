import { posix } from 'node:path';
import type { Config } from '../../../shared/config';
import { loadConfig, secretValues } from '../../../shared/config';
import {
  canonicalGithubRemote,
  currentSha,
  fetchRemoteBranch,
  remoteBranchState,
  syncBaseBranch,
  worktreeIsDirty,
  type RemoteBranchState,
  type RemoteGitOptions,
} from '../../git';
import { liveRequest, readJson, redact } from '../../live/http';
import { probeHarness } from '../../live/probe';
import { branchNameFor, primaryRepository } from '../../workspaces';
import { readFactoryConfig } from '../factory-config';
import type {
  ArtifactInput,
  Harness,
  HarnessContext,
  HarnessEvent,
  HarnessResult,
  PullRequestInput,
} from '../types';

const DEFAULT_BASE_URL = 'https://app.all-hands.dev';
/** Shared live-run cap (§10.3); the start task and conversation polls share it. */
const MAX_DURATION_MS = 15 * 60_000;
const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_BASH_TIMEOUT_MS = 120_000;
const MAX_TRANSIENT_POLL_RETRIES = 3;
const MAX_ERROR_BODY_CHARS = 500;
const MAX_LOG_CHARS = 100_000;
const MAX_EVENT_CHARS = 20_000;

const START_FAILURE_STATES = new Set(['ERROR', 'FAILED', 'CANCELLED']);
const START_READY_STATES = new Set(['READY', 'COMPLETED', 'FINISHED']);
const CONVERSATION_FAILURE_STATES = new Set(['error', 'failed', 'cancelled']);
const CONVERSATION_TERMINAL_STATES = new Set(['finished', 'completed', 'stopped']);

type JsonRecord = Record<string, unknown>;

export type OpenHandsConfig = Pick<
  Config,
  'liveMode' | 'openhandsApiKey' | 'openhandsBaseUrl' | 'githubToken'
>;

export interface OpenHandsHarnessOptions {
  config?: OpenHandsConfig;
  /** Test seam; production uses `OPENHANDS_BASE_URL` or the Cloud default. */
  baseUrl?: string;
  /** Test seam; production uses the shared 15-minute live-run cap. */
  maxDurationMs?: number;
  /** Test seam for the poll interval. */
  pollIntervalMs?: number;
  /** Test seam for the wall clock. */
  now?: () => number;
  /** Test seam so a test does not wait between polls. */
  sleep?: (ms: number) => Promise<void>;
  /** Test seam for the sandbox bash timeout. */
  bashTimeoutMs?: number;
  /** Test seam; production uses `https://github.com/<owner>/<name>.git`. */
  repositoryUrl?: string;
  /** Test seam for moving the local worktree to a remote branch; returns its tip. */
  adoptRemoteBranch?: (
    workspace: string,
    branch: string,
    options: RemoteGitOptions,
  ) => Promise<string | null> | string | null;
  /** Test seam for the worker branch tip before the conversation starts. */
  resolveStartSha?: (
    workspace: string,
    branch: string,
    options: RemoteGitOptions,
  ) => Promise<RemoteBranchState> | RemoteBranchState;
  /** Test seam for fetching the remote base before the orchestrator diffs. */
  syncBase?: (
    workspace: string,
    base: string,
    options: RemoteGitOptions,
  ) => Promise<boolean> | boolean;
}

interface BashOutcome {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

type PollStep =
  | { kind: 'pending' }
  | { kind: 'ready'; row: JsonRecord }
  | { kind: 'error'; message: string };

type PollOutcome = { row: JsonRecord } | { error: string };

interface PollInput {
  url: string;
  label: string;
  headers: Record<string, string>;
  signal: AbortSignal;
  startedAt: number;
  maxDurationMs: number;
  intervalMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  secrets: Array<string | undefined>;
  step: (row: JsonRecord, seen: Set<string>) => PollStep;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failed(summary: string, artifacts: ArtifactInput[] = []): HarnessResult {
  return { summary, artifacts, status: 'FAILED', error: summary };
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textField(record: JsonRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function numberField(record: JsonRecord, key: string): number | null {
  const value = record[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Cloud endpoints disagree about list envelopes: a start task is a bare array,
 * a conversation list is `items`, an event search may be `events`. Accept every
 * observed shape and treat a single row object as a one-row list.
 */
function rowsOf(value: unknown): JsonRecord[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (!isRecord(value)) return [];
  for (const key of ['items', 'data', 'events']) {
    const list = value[key];
    if (Array.isArray(list)) return list.filter(isRecord);
  }
  return [value];
}

function boundLog(content: string): string {
  return content.length > MAX_LOG_CHARS
    ? `[earlier log truncated]\n${content.slice(-MAX_LOG_CHARS)}`
    : content;
}

function slugFor(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * The repository lives under `/workspace/<repo>` in the Cloud sandbox, but the
 * brief decides the exact checkout. Prefer a git root whose directory name is
 * the repository name, then any git root, then the working directory.
 */
function chooseRepoPath(stdout: string, repoName: string): string {
  const lines = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const cwd = lines[0] ?? '';
  const candidates = lines.slice(1).map((line) => line.replace(/\/+$/, ''));
  const match = candidates.find((candidate) => candidate.split('/').pop() === repoName);
  return match ?? candidates[0] ?? (cwd !== '' ? cwd : '/workspace');
}

function eventCommand(event: JsonRecord): string | null {
  const direct = textField(event, 'command');
  if (direct) return direct;
  for (const key of ['action', 'args', 'arguments', 'tool_input', 'input']) {
    const nested = event[key];
    if (isRecord(nested)) {
      const command = textField(nested, 'command');
      if (command) return command;
    }
  }
  return null;
}

function textContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (isRecord(value)) return textField(value, 'text') ?? '';
  if (!Array.isArray(value)) return '';
  return value
    .map((part) => (isRecord(part) ? textField(part, 'text') : typeof part === 'string' ? part : null))
    .filter((text): text is string => text !== null && text !== '')
    .join('\n');
}

function pullRequestNumber(url: string): number | null {
  const match = /\/pull\/(\d+)(?:$|[/?#])/.exec(url);
  if (!match) return null;
  const [, digits] = match;
  return digits ? Number.parseInt(digits, 10) : null;
}

interface ForgePrMatch {
  pr?: { url: string; number: number; draft?: boolean };
  ignored?: string;
}

interface ForgePrCandidate {
  url?: string;
  number: number | null;
  baseRef?: string;
  state?: string;
  headRef?: string;
  headRepo?: string;
  draft?: boolean;
}

function matchForgePr(
  candidate: ForgePrCandidate,
  repository: string,
  baseBranch: string,
  options: { branch?: string; requireScope?: boolean } = {},
): ForgePrMatch {
  const url = candidate.url;
  if (!url) return {};
  const expectedUrlPrefix = `https://github.com/${repository}/pull/`.toLowerCase();
  if (!url.toLowerCase().startsWith(expectedUrlPrefix)) {
    return { ignored: `ignored ${url} because it is not a ${repository} pull request` };
  }
  if (options.requireScope) {
    if (candidate.state !== 'open') {
      return {
        ignored: `ignored ${url} because its state is ${candidate.state ?? 'unknown'}, not open`,
      };
    }
    if (candidate.headRef === undefined) {
      return { ignored: `ignored ${url} because its head branch could not be read` };
    }
    if (candidate.headRef !== options.branch) {
      return {
        ignored: `ignored ${url} because its head is ${candidate.headRef}, not ${options.branch}`,
      };
    }
    if (candidate.headRepo === undefined) {
      return { ignored: `ignored ${url} because its head repository could not be read` };
    }
    if (candidate.headRepo.toLowerCase() !== repository.toLowerCase()) {
      return {
        ignored: `ignored ${url} because its head repository is ${candidate.headRepo}, not ${repository}`,
      };
    }
  }
  const fieldNumber = candidate.number;
  const urlNumber = pullRequestNumber(url);
  if (urlNumber === null || !Number.isInteger(urlNumber) || urlNumber <= 0) {
    return { ignored: `ignored ${url} because its number could not be read` };
  }
  const hasFieldNumber =
    fieldNumber !== null && Number.isInteger(fieldNumber) && fieldNumber > 0;
  if (hasFieldNumber && fieldNumber !== urlNumber) {
    return { ignored: `ignored ${url} because its number does not match its URL` };
  }
  const number = hasFieldNumber ? fieldNumber : urlNumber;
  if (candidate.baseRef !== baseBranch && (candidate.baseRef !== undefined || options.requireScope)) {
    return {
      ignored: `ignored ${url} because its base is ${candidate.baseRef ?? 'unknown'}, not ${baseBranch}`,
    };
  }
  return {
    pr: {
      url,
      number,
      ...(candidate.draft === undefined ? {} : { draft: candidate.draft }),
    },
  };
}

/** The `gh pr list` JSON shape, shared with tests so stub alignment cannot drift. */
export function parseGhPrCandidate(
  value: unknown,
  repository: string,
  baseBranch: string,
): ForgePrMatch {
  if (!isRecord(value)) return {};
  return matchForgePr(
    {
      url: textField(value, 'url'),
      number: numberField(value, 'number'),
      baseRef: textField(value, 'baseRefName'),
      draft: typeof value.isDraft === 'boolean' ? value.isDraft : undefined,
    },
    repository,
    baseBranch,
  );
}

function parseGitHubApiPr(
  value: unknown,
  repository: string,
  baseBranch: string,
  branch: string,
): ForgePrMatch {
  if (!isRecord(value)) return {};
  const base = isRecord(value.base) ? value.base : {};
  const head = isRecord(value.head) ? value.head : {};
  const headRepo = isRecord(head.repo) ? head.repo : {};
  return matchForgePr(
    {
      url: textField(value, 'html_url') ?? textField(value, 'url'),
      number: numberField(value, 'number'),
      baseRef: textField(base, 'ref'),
      state: textField(value, 'state'),
      headRef: textField(head, 'ref'),
      headRepo: textField(headRepo, 'full_name'),
      draft: typeof value.draft === 'boolean' ? value.draft : undefined,
    },
    repository,
    baseBranch,
    { branch, requireScope: true },
  );
}

const NOT_CONFIGURED_TEST_OUTPUT = 'No test command configured.\n';

function configuredTestCommand(ctx: HarnessContext): string {
  const configured = readFactoryConfig(ctx.workspace).testCommand;
  return typeof configured === 'string' ? configured.trim() : '';
}

function specPullRequestEnabled(ctx: HarnessContext): boolean {
  return readFactoryConfig(ctx.workspace).specPullRequest === true;
}

/** Keeps a repo-provided command from breaking the prompt's inline code span. */
function promptCommand(command: string): string {
  return command.replace(/`/g, "'").replace(/\s+/g, ' ').trim();
}

function normalizeCommand(command: string): string {
  return command.replace(/\s+/g, ' ').trim();
}

/** Rejects unquoted shell syntax in the extra arguments of a test command. */
function hasUnsafeRemainder(text: string): boolean {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote === "'") {
      if (char === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (char === '"') {
        quote = null;
        continue;
      }
      if (char === '`') return true;
      if (char === '$' && text[index + 1] === '(') return true;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '`') return true;
    if (char === '$' && text[index + 1] === '(') return true;
    if (char === ';' || char === '&' || char === '|' || char === '>') return true;
    if (char === '<') {
      // A here-string (`<<<`) feeds stdin; it neither prints nor chains.
      if (text[index + 1] === '<' && text[index + 2] === '<') {
        index += 2;
        continue;
      }
      return true;
    }
  }
  // An unterminated quote hides the rest of the line from a naive scan.
  return quote !== null;
}

function matchesConfiguredTestCommand(command: string, configured: string): boolean {
  if (/[\r\n]/.test(command)) return false;
  const target = normalizeCommand(configured);
  if (target === '') return false;
  const candidate = normalizeCommand(command);
  if (candidate === target) return true;
  if (!candidate.startsWith(`${target} `)) return false;
  return !hasUnsafeRemainder(candidate.slice(target.length).trimStart());
}

function referencesMemory(command: string): boolean {
  return (
    /(?:^|[\/\s"'=<>(])\.openhand/i.test(command) ||
    /\bMEMOR/i.test(command)
  );
}

interface HeredocSpec {
  delimiter: string;
  stripTabs: boolean;
  quoted: boolean;
}

/** Removes `<<DELIM` operators from one line and reports the heredocs they open. */
function extractHeredocs(line: string): { cleaned: string; specs: HeredocSpec[] } {
  let cleaned = '';
  const specs: HeredocSpec[] = [];
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (escaped) {
      cleaned += char;
      escaped = false;
      continue;
    }
    if (char === '\\' && quote !== "'") {
      cleaned += char;
      escaped = true;
      continue;
    }
    if (quote !== null) {
      cleaned += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      cleaned += char;
      quote = char;
      continue;
    }
    if (char === '#' && (index === 0 || /[\s;&|()]/.test(line[index - 1]!))) {
      break;
    }
    if (
      char === '<' &&
      line[index + 1] === '<' &&
      line[index + 2] !== '<' &&
      line[index - 1] !== '<'
    ) {
      let cursor = index + 2;
      const stripTabs = line[cursor] === '-';
      if (stripTabs) cursor += 1;
      while (line[cursor] === ' ' || line[cursor] === '\t') cursor += 1;
      let delimiter = '';
      let delimiterQuote: '"' | "'" | null = null;
      let quoted = false;
      while (cursor < line.length) {
        const part = line[cursor]!;
        if (delimiterQuote !== null) {
          if (part === delimiterQuote) {
            delimiterQuote = null;
            cursor += 1;
            continue;
          }
          if (part === '\\' && delimiterQuote === '"' && cursor + 1 < line.length) {
            delimiter += line[cursor + 1]!;
            cursor += 2;
            continue;
          }
          delimiter += part;
          cursor += 1;
          continue;
        }
        if (part === '"' || part === "'") {
          quoted = true;
          delimiterQuote = part;
          cursor += 1;
          continue;
        }
        if (part === '\\' && cursor + 1 < line.length) {
          quoted = true;
          delimiter += line[cursor + 1]!;
          cursor += 2;
          continue;
        }
        if (/[\s;&|<>]/.test(part)) break;
        delimiter += part;
        cursor += 1;
      }
      if (delimiter === '') return { cleaned: line, specs };
      specs.push({ delimiter, stripTabs, quoted });
      index = cursor - 1;
      continue;
    }
    cleaned += char;
  }
  return { cleaned, specs };
}

/**
 * Removes heredoc bodies so a heredoc cannot hide or fake a test run. Returns
 * `null` for an unterminated heredoc, or for an unquoted body that references
 * agent memory, where shell expansion could feed memory to the command.
 */
function stripHeredocs(command: string): string | null {
  const lines = command.split('\n');
  const output: string[] = [];
  const pending: HeredocSpec[] = [];
  for (const line of lines) {
    const spec = pending[0];
    if (spec) {
      const candidate = spec.stripTabs ? line.replace(/^\t+/, '') : line;
      if (
        !spec.quoted &&
        (referencesMemory(line) || line.includes('$(') || line.includes('`'))
      ) {
        return null;
      }
      if (candidate === spec.delimiter) {
        pending.shift();
      }
      continue;
    }
    const { cleaned, specs } = extractHeredocs(line);
    output.push(cleaned);
    pending.push(...specs);
  }
  return pending.length === 0 ? output.join('\n') : null;
}

interface CommandSegment {
  text: string;
  separator: string;
}

/**
 * Splits a command on unquoted `;`, `&&`, `||`, and `|`, keeping the separator
 * that preceded each segment so a rendered command keeps its real chaining.
 */
function splitCommandSegments(command: string): CommandSegment[] {
  const segments: CommandSegment[] = [];
  let current = '';
  let separator = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  const push = (next: string): void => {
    const text = normalizeCommand(current);
    if (text !== '') segments.push({ text, separator });
    separator = next;
    current = '';
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === '\\' && quote !== "'") {
      current += char;
      escaped = true;
      continue;
    }
    if (quote !== null) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      current += char;
      quote = char;
      continue;
    }
    if (char === ';' || char === '\n') {
      push(';');
      continue;
    }
    if (char === '&') {
      const previous = command[index - 1];
      const next = command[index + 1];
      if (previous === '>' || previous === '<' || next === '>' || previous === '|') {
        current += char;
        continue;
      }
      if (next === '&') {
        push('&&');
        index += 1;
      } else {
        push('&');
      }
      continue;
    }
    if (char === '|') {
      if (command[index - 1] === '>') {
        current += char;
        continue;
      }
      if (command[index + 1] === '|') {
        push('||');
        index += 1;
      } else {
        push('|');
      }
      continue;
    }
    current += char;
  }
  push('');
  return segments;
}

function joinSegments(segments: CommandSegment[], kept: number[]): string {
  return kept
    .map((index, position) => {
      const text = segments[index]!.text;
      if (position === 0) return text;
      const previous = kept[position - 1]!;
      const separator = segments[previous + 1]?.separator ?? '';
      return separator === ';' ? `; ${text}` : ` ${separator} ${text}`;
    })
    .join('');
}

/**
 * A memory segment is safe only when it writes the memory file and produces no
 * stdout. Reads, `tee`, command substitution, and arbitrary commands can mix
 * memory content into the observation output.
 */
function unquote(value: string): string {
  return value.replace(/^["']|["']$/g, '');
}

function readShellWord(text: string, start: number): { value: string; end: number } {
  let value = '';
  let cursor = start;
  while (cursor < text.length) {
    const char = text[cursor]!;
    if (char === '$' && (text[cursor + 1] === "'" || text[cursor + 1] === '"')) {
      value += '$';
      const quote = text[cursor + 1]!;
      cursor += 2;
      while (cursor < text.length && text[cursor] !== quote) {
        if (text[cursor] === '\\' && cursor + 1 < text.length) {
          value += text[cursor + 1]!;
          cursor += 2;
          continue;
        }
        value += text[cursor];
        cursor += 1;
      }
      cursor += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      const quote = char;
      cursor += 1;
      while (cursor < text.length && text[cursor] !== quote) {
        if (text[cursor] === '\\' && quote === '"' && cursor + 1 < text.length) {
          value += text[cursor + 1]!;
          cursor += 2;
          continue;
        }
        value += text[cursor];
        cursor += 1;
      }
      cursor += 1;
      continue;
    }
    if (char === '\\' && cursor + 1 < text.length) {
      value += text[cursor + 1]!;
      cursor += 2;
      continue;
    }
    if (/[\s;&|<>]/.test(char)) break;
    value += char;
    cursor += 1;
  }
  return { value, end: cursor };
}

function writeTargets(segment: string): string[] {
  const targets: string[] = [];
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment[index]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote !== null) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char !== '>') continue;
    if (segment[index - 1] === '<') continue;
    let fd = '';
    let back = index - 1;
    while (back >= 0 && /[0-9]/.test(segment[back]!)) {
      fd = segment[back]! + fd;
      back -= 1;
    }
    if (back >= 0 && segment[back] === '&' && !/[0-9]/.test(segment[back - 1] ?? '')) {
      fd = '&';
    }
    if (fd !== '' && fd !== '1' && fd !== '&') continue;
    let cursor = index + 1;
    if (segment[cursor] === '>') cursor += 1;
    while (segment[cursor] === ' ' || segment[cursor] === '\t') cursor += 1;
    const { value: target, end } = readShellWord(segment, cursor);
    if (target !== '') targets.push(target);
    index = end - 1;
  }
  return targets;
}

function isFdAlias(value: string): boolean {
  const normalized = posix.normalize(value.replace(/\\(.)/g, '$1').replace(/["']/g, ''));
  const rooted = normalized.replace(/^\/proc\/(?:self|thread-self)\/root/, '');
  if (/^\/dev\/(?:stdout|stderr|tty|console)$/.test(rooted)) return true;
  if (/^\/dev\/fd\/\d+$/.test(rooted)) return true;
  if (/^\/proc\/(?:self|thread-self)\/fd\/\d+$/.test(rooted)) return true;
  return /\/fd\/\d+(?:\/|$)/.test(rooted);
}

function isSafeMemoryTarget(target: string): boolean {
  const value = unquote(target);
  if (value === '/dev/null') return true;
  if (value.includes('..') || /[$`*?{}\[\]~]/.test(value)) return false;
  if (isFdAlias(value)) return false;
  return referencesMemory(value);
}

function isSafeOutputTarget(target: string): boolean {
  const value = unquote(target);
  if (value === '/dev/null') return true;
  if (value === '-' || /^&\d$/.test(value)) return false;
  if (value.includes('..') || /[$`*?{}\[\]~]/.test(value)) return false;
  if (isFdAlias(value)) return false;
  return !value.includes('(');
}

function isPureMemoryWrite(segment: string): boolean {
  if (!referencesMemory(segment)) return false;
  if (segment.includes('`') || segment.includes('$(')) return false;
  if (/\btee\b/i.test(segment)) return false;
  if (/(?:^|\s)(?:1?>&2)\b/.test(segment)) return false;
  if (/(?:^|\s)(?:-v|--verbose)\b/i.test(segment)) return false;
  if (/^(?:printf|echo)\b/i.test(segment)) {
    const targets = writeTargets(segment);
    return targets.length > 0 && targets.every(isSafeMemoryTarget);
  }
  if (/^(?:cp|mv)\b/i.test(segment)) {
    const tokens = segment.split(/\s+/);
    const destination = tokens[tokens.length - 1] ?? '';
    return isSafeMemoryTarget(destination);
  }
  if (/^cat\b/i.test(segment)) {
    const targets = writeTargets(segment);
    return targets.length > 0 && targets.every(isSafeMemoryTarget);
  }
  return /^rm\b/i.test(segment);
}

/**
 * A setup segment is safe to drop only when it provably writes to a file and
 * prints nothing, so its output cannot carry memory content into TEST_OUTPUT.
 */
function isSilentSetup(segment: string): boolean {
  if (isPureMemoryWrite(segment)) return true;
  if (!/^(?:cat|printf|echo)\b/i.test(segment)) return false;
  if (segment.includes('`') || segment.includes('$(')) return false;
  if (/\btee\b/i.test(segment)) return false;
  if (/(?:^|\s)&\s*>/.test(segment)) return false;
  if (/(?:^|\s)\d?>&\s*\d/.test(segment)) return false;
  if (/(?:^|\s)(?:-v|--verbose)\b/i.test(segment)) return false;
  const targets = writeTargets(segment);
  return targets.length > 0 && targets.every(isSafeOutputTarget);
}

function isBalancedSubshell(command: string): boolean {
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote !== null) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '(') depth += 1;
    if (char === ')') {
      depth -= 1;
      if (depth < 0) return false;
      if (depth === 0 && index !== command.length - 1) return false;
    }
  }
  return depth === 0;
}

/** Strips one common wrapper around a whole command, or returns `null`. */
function unwrapWrapper(command: string): string | null {
  const trimmed = command.trim();
  if (trimmed === '') return null;
  if (
    trimmed.startsWith('(') &&
    !trimmed.startsWith('((') &&
    trimmed.endsWith(')') &&
    isBalancedSubshell(trimmed)
  ) {
    const inner = trimmed.slice(1, -1).trim();
    if (inner !== '') return inner;
  }
  const shell = trimmed.match(
    /^(?:bash|sh|zsh|dash|ksh)\s+-[A-Za-z]*c[A-Za-z]*\s+(['"])([\s\S]*)\1$/,
  );
  if (shell) {
    const raw = (shell[2] ?? '').trim();
    if (raw === '') return null;
    if (shell[1] !== '"') return raw;
    const dequoted = raw.replace(/\\([\\$`"])/g, '$1');
    if (hasUnsafeRemainder(raw) || hasUnsafeRemainder(dequoted)) return null;
    return dequoted;
  }
  const env = trimmed.match(
    /^env\s+(?:-[su]\s+[^\s$`<>]+\s+|--?[A-Za-z][\w-]*(?:=[^\s$`<>]+)?\s+)*/,
  );
  if (env) {
    const rest = trimmed
      .slice(env[0].length)
      .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"$`<>]*"|'[^'$`<>]*'|[^\s;&|$`<>]+)\s+)+/, '')
      .trim();
    if (rest !== '' && rest !== trimmed) return rest;
  }
  const timeout = trimmed.match(
    /^timeout\s+(?:-[su]\s+[^\s$`<>]+\s+|--?[A-Za-z][\w-]*(?:=[^\s$`<>]+)?\s+)*[0-9]+(?:\.[0-9]+)?[smhd]?\s+/,
  );
  if (timeout) {
    const rest = trimmed.slice(timeout[0].length).trim();
    if (rest !== '') return rest;
  }
  const assignments = trimmed.match(
    /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"$`<>]*"|'[^'$`<>]*'|[^\s;&|$`<>]+)\s+)+/,
  );
  if (assignments) {
    const rest = trimmed.slice(assignments[0].length).trim();
    if (rest !== '') return rest;
  }
  const prefix = trimmed.match(/^(?:nohup|command|exec|nice(?:\s+-n\s+\d+)?)\s+/);
  if (prefix) {
    const rest = trimmed.slice(prefix[0].length).trim();
    if (rest !== '') return rest;
  }
  return null;
}

type TestCommandMatch =
  | { kind: 'matched'; command: string; postSetup?: boolean }
  | { kind: 'chain' }
  | { kind: 'none' };

function isConfiguredTestSegment(
  segment: string,
  configured: string,
  depth: number,
): boolean {
  const configuredSegments = splitCommandSegments(configured);
  const lastConfigured = configuredSegments[configuredSegments.length - 1]?.text ?? configured;
  if (matchesConfiguredTestCommand(segment, lastConfigured)) return true;
  const inner = unwrapWrapper(segment);
  return inner !== null && matchShellCommand(inner, configured, depth + 1).kind === 'matched';
}

/**
 * Drops a silent setup only when its separators cannot change whether or where
 * the test ran and cannot mask its exit status: before the test on `;`, or
 * after it on `&&`.
 */
function dropSafeSilentSetups(
  segments: CommandSegment[],
  configured: string,
  depth: number,
): { kept: number[]; droppedAfter: boolean } {
  const testIndex = segments.findIndex((segment) =>
    isConfiguredTestSegment(segment.text, configured, depth),
  );
  const kept: number[] = [];
  let droppedAfter = false;
  segments.forEach((segment, index) => {
    if (testIndex < 0 || index === testIndex || !isSilentSetup(segment.text)) {
      kept.push(index);
      return;
    }
    if (index < testIndex) {
      if (segments[index + 1]?.separator !== ';') kept.push(index);
      return;
    }
    if (segment.separator === '&&') {
      droppedAfter = true;
    } else {
      kept.push(index);
    }
  });
  return { kept, droppedAfter };
}

function matchShellCommand(
  command: string,
  configured: string,
  depth: number,
): TestCommandMatch {
  if (depth > 8) return { kind: 'none' };
  const trimmedCommand = command.trim();
  if (
    /^(?:\||&|;)/.test(trimmedCommand) ||
    /(?:&&|\|\||[|&])$/.test(trimmedCommand) ||
    /;;/.test(trimmedCommand) ||
    /;\s*;/.test(trimmedCommand)
  ) {
    return { kind: 'none' };
  }
  const segments = splitCommandSegments(command);
  const { kept, droppedAfter } = dropSafeSilentSetups(segments, configured, depth);
  if (kept.length === 0) return { kind: 'none' };
  if (kept.length === 1) {
    const segment = segments[kept[0]!]!;
    if (matchesConfiguredTestCommand(segment.text, configured)) {
      return { kind: 'matched', command: segment.text, postSetup: droppedAfter };
    }
    const inner = unwrapWrapper(segment.text);
    if (inner === null) return { kind: 'none' };
    const nested = matchShellCommand(inner, configured, depth + 1);
    if (nested.kind === 'matched') {
      return { kind: 'matched', command: segment.text, postSetup: nested.postSetup };
    }
    if (nested.kind === 'chain') return { kind: 'chain' };
    return { kind: 'none' };
  }
  const gapsDiffer = kept.some((index, position) => {
    if (position === 0) return false;
    const previous = kept[position - 1]!;
    if (index - previous <= 1) return false;
    return segments[index]!.separator !== segments[previous + 1]!.separator;
  });
  if (gapsDiffer) return { kind: 'chain' };
  const candidate = joinSegments(segments, kept);
  if (matchesConfiguredTestCommand(candidate, configured)) {
    return { kind: 'matched', command: candidate, postSetup: droppedAfter };
  }
  for (const index of kept) {
    if (isConfiguredTestSegment(segments[index]!.text, configured, depth)) {
      return { kind: 'chain' };
    }
  }
  return { kind: 'none' };
}

/**
 * Classifies one observation command. A clean test run, optionally wrapped in an
 * env/timeout/subshell wrapper or chained only with silent setup and memory
 * writes, is matched. A test that ran inside an arbitrary wrapper or chain is
 * reported as a chain so the artifact can say it ran but was not captured.
 */
function matchTestCommand(command: string, configured: string): TestCommandMatch {
  const stripped = stripHeredocs(command);
  if (stripped === null) return { kind: 'none' };
  return matchShellCommand(stripped, configured, 0);
}


const OBSERVATION_FIELDS = ['exit_code', 'stdout', 'stderr', 'output', 'content'] as const;

function isObservationBearing(event: JsonRecord): boolean {
  if (isRecord(event.observation)) return true;
  return OBSERVATION_FIELDS.some((field) => field in event);
}

interface TestEvidence {
  output: string | null;
  sawChain: boolean;
}

/**
 * Selects the most recent observation whose command is the repository's
 * configured `testCommand`. Cloud event search returns `ActionEvent` rows
 * carrying `action.command` and `ObservationEvent` rows carrying
 * `observation.content` text blocks (or `stdout`/`stderr` in older shapes);
 * older shapes flatten the command and output onto one row. It never falls back
 * to arbitrary shell output, so memory writes and setup commands cannot be
 * labelled as test evidence. `sawChain` records that the configured command ran
 * inside a wrapper or chain that could not be rendered as clean evidence.
 */
function configuredTestOutput(events: JsonRecord[], configured: string): TestEvidence {
  const actionsById = new Map<string, JsonRecord>();
  const actionsByToolCall = new Map<string, JsonRecord>();
  for (const event of events) {
    if (eventCommand(event) === null) continue;
    const id = textField(event, 'id');
    const toolCallId = textField(event, 'tool_call_id');
    if (id) actionsById.set(id, event);
    if (toolCallId) actionsByToolCall.set(toolCallId, event);
  }

  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event) continue;
    if (!isObservationBearing(event)) continue;
    const observation = isRecord(event.observation) ? event.observation : event;
    const contentText = textContent(observation.content);
    const legacyStdout = textContent(observation.stdout);
    const legacyOutput =
      legacyStdout.trim() === '' ? textContent(observation.output) : legacyStdout;
    const stderr = textContent(observation.stderr);
    const output = contentText.trim() === '' ? legacyOutput : contentText;
    const actionId = textField(event, 'action_id');
    const toolCallId = textField(event, 'tool_call_id');
    const action =
      (actionId ? actionsById.get(actionId) : undefined) ??
      (toolCallId ? actionsByToolCall.get(toolCallId) : undefined) ??
      event;
    const command =
      eventCommand(action) ?? eventCommand(event) ?? textField(observation, 'command');
    if (command === undefined) continue;
    const match = matchTestCommand(command, configured);
    if (match.kind === 'none') continue;
    if (match.kind === 'chain') {
      return { output: null, sawChain: true };
    }
    const exitCode = numberField(observation, 'exit_code') ?? numberField(event, 'exit_code');
    const exitNote =
      !match.postSetup && exitCode !== null && exitCode !== 0
        ? `\n[command exited ${exitCode}]`
        : '';
    const body =
      output.trim() === '' && stderr.trim() === ''
        ? '[no output]'
        : `${output}${stderr === '' ? '' : `\n${stderr}`}`;
    return { output: `$ ${match.command}\n${body}${exitNote}`, sawChain: false };
  }
  return { output: null, sawChain: false };
}

function startTaskStep(row: JsonRecord): PollStep {
  const status = (textField(row, 'status') ?? '').toUpperCase();
  if (START_FAILURE_STATES.has(status)) {
    const detail = textField(row, 'detail');
    return {
      kind: 'error',
      message: `The OpenHands start task failed with status ${status}${detail ? `: ${detail}` : ''}.`,
    };
  }
  if (textField(row, 'app_conversation_id')) return { kind: 'ready', row };
  if (START_READY_STATES.has(status)) {
    return {
      kind: 'error',
      message: `The OpenHands start task reported ${status} without an app conversation id.`,
    };
  }
  return { kind: 'pending' };
}

function conversationStep(row: JsonRecord, seen: Set<string>): PollStep {
  const execution = (textField(row, 'execution_status') ?? '').toLowerCase();
  const status = (textField(row, 'status') ?? '').toLowerCase();
  const states = [execution, status].filter((state) => state !== '');
  if (states.length === 0) return { kind: 'pending' };

  const executionFailure = CONVERSATION_FAILURE_STATES.has(execution) ? execution : '';
  const statusFailure =
    status === 'error' || status === 'failed' || status === 'cancelled' ? status : '';
  const failure = executionFailure || statusFailure;
  if (failure) {
    const detail = textField(row, 'detail');
    const label = executionFailure ? 'execution_status' : 'status';
    return {
      kind: 'error',
      message: `The OpenHands conversation ended with ${label} ${failure}${detail ? `: ${detail}` : ''}.`,
    };
  }
  // A normal Cloud conversation can settle on `stopped` in either field; that
  // is a completion signal, not a failure. Only error/failed/cancelled fail.
  if (status === 'stopped' || states.some((state) => CONVERSATION_TERMINAL_STATES.has(state))) {
    return { kind: 'ready', row };
  }
  // Cloud reports `idle` for a finished app conversation. Only accept it after
  // a poll observed `running` and no field still reports `running`, so a queued
  // conversation or a transient idle between turns is not harvested.
  if (states.includes('idle') && seen.has('running') && !states.includes('running')) {
    return { kind: 'ready', row };
  }
  if (states.includes('running')) seen.add('running');
  return { kind: 'pending' };
}

async function pollForRow(input: PollInput): Promise<PollOutcome> {
  const seen = new Set<string>();
  let transientFailures = 0;
  for (;;) {
    if (input.signal.aborted) return { error: 'The run was aborted.' };
    if (input.now() - input.startedAt >= input.maxDurationMs) {
      return {
        error: `The OpenHands ${input.label} exceeded its ${Math.round(input.maxDurationMs / 60_000)}-minute time limit.`,
      };
    }
    let response;
    try {
      response = await liveRequest({
        url: input.url,
        method: 'GET',
        headers: input.headers,
        timeoutMs: Math.max(
          1,
          Math.min(DEFAULT_REQUEST_TIMEOUT_MS, input.maxDurationMs - (input.now() - input.startedAt)),
        ),
        signal: input.signal,
      });
    } catch (error) {
      if (input.signal.aborted) return { error: 'The run was aborted.' };
      transientFailures += 1;
      if (transientFailures > MAX_TRANSIENT_POLL_RETRIES) {
        return {
          error: redact(`OpenHands polling failed: ${errorMessage(error)}`, input.secrets),
        };
      }
      await input.sleep(input.intervalMs);
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      if (
        (response.status === 404 || response.status === 429 || response.status >= 500) &&
        transientFailures < MAX_TRANSIENT_POLL_RETRIES
      ) {
        transientFailures += 1;
        await input.sleep(input.intervalMs);
        continue;
      }
      const detail = redact(response.body, input.secrets).slice(0, MAX_ERROR_BODY_CHARS).trim();
      return {
        error: `OpenHands returned HTTP ${response.status}${detail === '' ? '' : `: ${detail}`} while polling the ${input.label}.`,
      };
    }
    transientFailures = 0;
    const row = rowsOf(readJson<unknown>(response.body))[0];
    if (row) {
      const step = input.step(row, seen);
      if (step.kind === 'ready') return { row: step.row };
      if (step.kind === 'error') return { error: redact(step.message, input.secrets) };
    }
    await input.sleep(input.intervalMs);
  }
}

function exposedAgentServerUrl(sandbox: JsonRecord): string | undefined {
  const urls = sandbox.exposed_urls;
  if (!Array.isArray(urls)) return undefined;
  for (const entry of urls) {
    if (!isRecord(entry)) continue;
    if (textField(entry, 'name') !== 'AGENT_SERVER') continue;
    const url = textField(entry, 'url');
    if (url) return url;
  }
  return undefined;
}

function conversationPrompt(
  ctx: HarnessContext,
  repository: string,
  repositoryUrl: string,
  branch: string,
  baseBranch: string,
  requireCommit: boolean,
  requireWorkerBranch: boolean,
  testCommand: string,
): string {
  const guidance = requireCommit
    ? ctx.run.stage === 'SPEC'
      ? 'Write the spec into the repository, commit on this branch, and open a draft pull request against the base branch.'
      : `Make the change, ${
          testCommand === ''
            ? 'run the relevant tests'
            : `run the configured test command \`${promptCommand(testCommand)}\``
        }, commit on this branch, and open a pull request against the base branch. Open it ready for review, not as a draft.`
    : 'Inspect the repository on the worker branch and produce the stage output. Do not commit or open a pull request.';
  const fetchWorker = `  git fetch ${shellQuote(repositoryUrl)} ${shellQuote(`+refs/heads/${branch}:refs/remotes/origin/${branch}`)}`;
  const optionalFetch = `${fetchWorker} || true`;
  const checkoutWorkerOrBase = [
    `  if git rev-parse --verify --quiet ${shellQuote(`origin/${branch}`)} >/dev/null; then`,
    `    git checkout -B ${shellQuote(branch)} ${shellQuote(`origin/${branch}`)}`,
    '  else',
    `    git checkout -B ${shellQuote(branch)} ${shellQuote(`origin/${baseBranch}`)}`,
    '  fi',
    `  test "$(git rev-parse --abbrev-ref HEAD)" = ${shellQuote(branch)}`,
  ];
  const branchSetup = requireWorkerBranch
    ? [
        'Set up the worker branch before doing anything else:',
        fetchWorker,
        `  git checkout -B ${shellQuote(branch)} ${shellQuote(`origin/${branch}`)}`,
        `  test "$(git rev-parse --abbrev-ref HEAD)" = ${shellQuote(branch)}`,
      ].join('\n')
    : [
        'Set up the worker branch before doing anything else:',
        optionalFetch,
        ...checkoutWorkerOrBase,
      ].join('\n');
  return [
    `Work item: ${ctx.workItem.title}`,
    ctx.workItem.prompt,
    ctx.instructions,
    `Repository: ${repository} (${repositoryUrl}). Branch: ${branch}. Base branch: ${baseBranch}.`,
    branchSetup,
    guidance,
    `Do not merge or approve the pull request. Do not push to ${baseBranch}. Do not force-push.`,
    'Work only in this repository and leave the branch pushed when the pull request is open.',
  ]
    .filter((part) => part.trim() !== '')
    .join('\n\n');
}

/**
 * The OpenHands Cloud harness (wave 7): one app conversation does the work in
 * its own sandbox, and the harness reads the resulting diff, commit, tests, and
 * pull request back out. It never falls back to demo (design D2).
 */
export class OpenHandsHarness implements Harness {
  readonly id = 'openhands' as const;
  readonly label = 'OpenHands Cloud';

  constructor(private readonly options: OpenHandsHarnessOptions = {}) {}

  private config(): OpenHandsConfig {
    return this.options.config ?? loadConfig();
  }

  async isAvailable(): Promise<{ available: boolean; reason?: string }> {
    let config: OpenHandsConfig;
    try {
      config = this.config();
    } catch (error) {
      return { available: false, reason: errorMessage(error) };
    }
    return probeHarness('openhands', { config, isOnPath: () => false });
  }

  async run(ctx: HarnessContext): Promise<HarnessResult> {
    let config: OpenHandsConfig;
    try {
      config = this.config();
    } catch (error) {
      return failed(errorMessage(error));
    }
    const secrets: Array<string | undefined> = [...Object.values(ctx.secrets), ...secretValues(config)];
    const sandboxGitCredential = process.env.OH_GIT_CREDENTIAL_ACCESS_TOKEN_GITHUB;
    if (sandboxGitCredential) secrets.push(sandboxGitCredential);
    try {
      return await this.execute(ctx, config, secrets);
    } catch (error) {
      if (ctx.signal.aborted) return failed('The run was aborted.');
      return failed(redact(errorMessage(error), secrets));
    }
  }

  private async execute(
    ctx: HarnessContext,
    config: OpenHandsConfig,
    secrets: Array<string | undefined>,
  ): Promise<HarnessResult> {
    if (!config.liveMode) {
      return failed('Live mode is off; set LIVE_MODE=true to run the OpenHands harness.');
    }
    if (!config.openhandsApiKey) {
      return failed('OPENHANDS_API_KEY is not set; configure it to run the OpenHands harness.');
    }
    if (!ctx.allowCommands) {
      return failed(
        'The OpenHands harness is not run when ALLOW_AGENT_COMMANDS is false: the delegated conversation cannot be held to a read-only run.',
      );
    }
    const specPullRequest = specPullRequestEnabled(ctx);
    if (ctx.run.stage === 'SPEC' && !specPullRequest) {
      return failed(
        'The OpenHands harness is not run for an artifact-only SPEC: the delegated conversation cannot be held read-only. Set specPullRequest to true in factory.config.json to commit the spec and open a pull request.',
      );
    }

    const primary = primaryRepository(ctx.repositories);
    if (!primary) {
      return failed('No primary repository is configured; the OpenHands harness needs one to select the conversation repository.');
    }

    const baseUrl = (this.options.baseUrl ?? config.openhandsBaseUrl ?? DEFAULT_BASE_URL).replace(
      /\/+$/,
      '',
    );
    // The app server accepts both credentials; send both so the harness works
    // with the V1 Bearer contract and the fleet's X-Session-API-Key reference.
    // The sandbox agent server below uses only its per-sandbox session key.
    const auth = {
      authorization: `Bearer ${config.openhandsApiKey}`,
      'X-Session-API-Key': config.openhandsApiKey,
    };
    const maxDurationMs = this.options.maxDurationMs ?? MAX_DURATION_MS;
    const pollIntervalMs = this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const bashTimeoutMs = this.options.bashTimeoutMs ?? DEFAULT_BASH_TIMEOUT_MS;
    const now = this.options.now ?? Date.now;
    const sleep =
      this.options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const startedAt = now();
    const repository = `${primary.owner}/${primary.name}`;
    const remoteUrl =
      this.options.repositoryUrl ??
      (primary.codeForge === 'GITHUB'
        ? (primary.cloneUrl
            ? canonicalGithubRemote(primary.cloneUrl, primary.owner, primary.name)
            : null) ?? `https://github.com/${repository}.git`
        : null);
    const baseBranch = ctx.run.baseBranch || primary.defaultBranch || 'main';
    const branch = ctx.run.branch || branchNameFor(ctx.workItem.uid, slugFor(ctx.workItem.title));
    const requireCommit = ctx.run.stage === 'IMPLEMENT' || (ctx.run.stage === 'SPEC' && specPullRequest);
    const requireWorkerBranch = ctx.run.stage === 'REVIEW' || ctx.run.stage === 'VERIFY';
    const testCommand = configuredTestCommand(ctx);
    let startSha: string | null = null;

    const emit = async (event: HarnessEvent) => {
      await ctx.emit({ ...event, payload: { ...event.payload, harness: 'openhands' } });
    };

    if (!remoteUrl) {
      const message = `The OpenHands harness requires a canonical GitHub remote for ${repository}; the configured ${primary.codeForge} clone URL is not usable.`;
      await emit({ type: 'error', title: 'OpenHands failed', detail: message });
      return failed(message);
    }

    const deadline = startedAt + maxDurationMs;
    const ensureBudget = (): number => {
      if (ctx.signal.aborted) throw new Error('The run was aborted.');
      const remaining = deadline - now();
      if (remaining <= 0) {
        throw new Error(
          `The OpenHands run exceeded its ${Math.round(maxDurationMs / 60_000)}-minute time limit.`,
        );
      }
      return remaining;
    };
    const remoteOptions = (): RemoteGitOptions => ({
      url: remoteUrl,
      token: config.githubToken,
      timeoutMs: Math.min(ensureBudget(), 120_000),
      signal: ctx.signal,
    });

    if (requireCommit || requireWorkerBranch) {
      const resolveStartSha =
        this.options.resolveStartSha ??
        ((workspace: string, worker: string, options: RemoteGitOptions) =>
          remoteBranchState(workspace, worker, options));
      try {
        const start = await resolveStartSha(ctx.workspace, branch, remoteOptions());
        ensureBudget();
        if (start.state === 'error') {
          const message =
            'The remote worker branch could not be read before the run; refusing to trust a reused branch.';
          await emit({ type: 'error', title: 'OpenHands failed', detail: message });
          return failed(message);
        }
        if (requireWorkerBranch && start.state === 'absent') {
          const message = `The worker branch ${branch} is not on the remote; REVIEW/VERIFY needs the pushed branch.`;
          await emit({ type: 'error', title: 'OpenHands failed', detail: message });
          return failed(message);
        }
        startSha = start.state === 'present' ? start.sha : currentSha(ctx.workspace);
      } catch (error) {
        if (ctx.signal.aborted || !(error instanceof Error) || error.message.includes('time limit')) {
          throw error;
        }
        // A missing local worktree still gets the sandbox base check.
      }
    }

    await emit({ type: 'message', title: 'OpenHands conversation requested' });

    const create = await liveRequest({
      url: `${baseUrl}/api/v1/app-conversations`,
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      timeoutMs: ensureBudget(),
      body: JSON.stringify({
        initial_message: {
          role: 'user',
          content: [
            {
              type: 'text',
              text: conversationPrompt(
                ctx,
                repository,
                remoteUrl,
                branch,
                baseBranch,
                requireCommit,
                requireWorkerBranch,
                testCommand,
              ),
            },
          ],
          run: true,
        },
        selected_repository: repository,
        selected_branch: baseBranch,
        title: ctx.workItem.title,
        trigger: 'openhands_api',
      }),
      signal: ctx.signal,
    });
    if (create.status < 200 || create.status >= 300) {
      const detail = redact(create.body, secrets).slice(0, MAX_ERROR_BODY_CHARS).trim();
      const message = `OpenHands returned HTTP ${create.status}${detail === '' ? '' : `: ${detail}`} when creating the conversation.`;
      await emit({ type: 'error', title: 'OpenHands failed', detail: message });
      return failed(message);
    }
    const created = rowsOf(readJson<unknown>(create.body))[0] ?? {};
    const startTaskId = textField(created, 'id');
    if (!startTaskId) return failed('OpenHands returned no start task id.');

    const startPoll = await pollForRow({
      url: `${baseUrl}/api/v1/app-conversations/start-tasks?ids=${encodeURIComponent(startTaskId)}`,
      label: 'start task',
      headers: auth,
      signal: ctx.signal,
      startedAt,
      maxDurationMs,
      intervalMs: pollIntervalMs,
      now,
      sleep,
      secrets,
      step: startTaskStep,
    });
    if ('error' in startPoll) {
      await emit({ type: 'error', title: 'OpenHands failed', detail: startPoll.error });
      return failed(startPoll.error);
    }
    const conversationId = textField(startPoll.row, 'app_conversation_id');
    if (!conversationId) return failed('The OpenHands start task produced no app conversation id.');

    const conversationPoll = await pollForRow({
      url: `${baseUrl}/api/v1/app-conversations?ids=${encodeURIComponent(conversationId)}`,
      label: 'conversation',
      headers: auth,
      signal: ctx.signal,
      startedAt,
      maxDurationMs,
      intervalMs: pollIntervalMs,
      now,
      sleep,
      secrets,
      step: conversationStep,
    });
    if ('error' in conversationPoll) {
      await emit({ type: 'error', title: 'OpenHands failed', detail: conversationPoll.error });
      return failed(conversationPoll.error);
    }

    const conversation = conversationPoll.row;
    const reportedStatuses = [
      textField(conversation, 'execution_status'),
      textField(conversation, 'status'),
    ]
      .filter((state): state is string => state !== undefined)
      .map((state) => state.toLowerCase());
    const executionStatus =
      reportedStatuses.find((state) => CONVERSATION_TERMINAL_STATES.has(state)) ??
      reportedStatuses[0] ??
      '';
    let sandboxId = textField(conversation, 'sandbox_id') ?? textField(startPoll.row, 'sandbox_id');
    let agentUrl =
      textField(conversation, 'agent_server_url') ??
      textField(startPoll.row, 'agent_server_url');
    let sessionKey = textField(conversation, 'session_api_key');

    if (!agentUrl || !sessionKey) {
      if (!sandboxId) {
        return failed('The OpenHands conversation has no sandbox id, so its evidence cannot be read.');
      }
      const sandboxResponse = await liveRequest({
        url: `${baseUrl}/api/v1/sandboxes?id=${encodeURIComponent(sandboxId)}`,
        method: 'GET',
        headers: auth,
        timeoutMs: ensureBudget(),
        signal: ctx.signal,
      });
      if (sandboxResponse.status < 200 || sandboxResponse.status >= 300) {
        const detail = redact(sandboxResponse.body, secrets)
          .slice(0, MAX_ERROR_BODY_CHARS)
          .trim();
        return failed(
          `OpenHands returned HTTP ${sandboxResponse.status}${detail === '' ? '' : `: ${detail}`} when reading the sandbox.`,
        );
      }
      const sandbox = rowsOf(readJson<unknown>(sandboxResponse.body))[0] ?? {};
      sandboxId = textField(sandbox, 'id') ?? sandboxId;
      agentUrl = agentUrl ?? exposedAgentServerUrl(sandbox);
      sessionKey = sessionKey ?? textField(sandbox, 'session_api_key');
    }
    if (!agentUrl || !sessionKey) {
      return failed(
        'The OpenHands sandbox is not reachable: it exposes no agent-server URL or session key.',
      );
    }
    secrets.push(sessionKey);
    const sessionApiKey = sessionKey;
    const agentBase = agentUrl.replace(/\/+$/, '');

    const bash = async (command: string): Promise<BashOutcome> => {
      const remaining = ensureBudget();
      const response = await liveRequest({
        url: `${agentBase}/api/bash/execute_bash_command`,
        method: 'POST',
        headers: {
          'X-Session-API-Key': sessionApiKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ command, timeout: Math.ceil(bashTimeoutMs / 1000) }),
        timeoutMs: Math.min(bashTimeoutMs + 30_000, remaining),
        signal: ctx.signal,
      });
      if (response.status < 200 || response.status >= 300) {
        const detail = redact(response.body, secrets).slice(0, MAX_ERROR_BODY_CHARS).trim();
        throw new Error(
          `The OpenHands sandbox bash endpoint returned HTTP ${response.status}${detail === '' ? '' : `: ${detail}`}`,
        );
      }
      const payload = rowsOf(readJson<unknown>(response.body))[0] ?? {};
      return {
        exitCode: numberField(payload, 'exit_code') ?? numberField(payload, 'exitCode'),
        stdout: textField(payload, 'stdout') ?? textField(payload, 'output') ?? '',
        stderr: textField(payload, 'stderr') ?? '',
      };
    };

    // OpenHands mounts repositories under /workspace/project/<repo>, so search
    // one level below the workspace as well as directly under /workspace.
    const discovery = await bash(
      'pwd\nfor d in /workspace/*/ /workspace/*/*/; do if [ -d "$d/.git" ]; then echo "$d"; fi; done',
    );
    const repoPath = chooseRepoPath(discovery.stdout, primary.name);
    const repo = shellQuote(repoPath);
    if (requireWorkerBranch) {
      const branchCheck = await bash(`git -C ${repo} rev-parse --abbrev-ref HEAD`);
      const actualBranch = branchCheck.stdout.trim();
      if (actualBranch !== branch) {
        const message = `The OpenHands ${ctx.run.stage} sandbox is on ${actualBranch === '' ? 'an unknown branch' : actualBranch}, not ${branch}; refusing to review unchanged code.`;
        await emit({ type: 'error', title: 'OpenHands failed', detail: message });
        return failed(message);
      }
    }
    const baseInfo = await bash(
      `if git -C ${repo} rev-parse --verify --quiet ${shellQuote(`origin/${baseBranch}`)} >/dev/null; then echo ${shellQuote(`origin/${baseBranch}`)}; git -C ${repo} rev-parse ${shellQuote(`origin/${baseBranch}`)}; else echo ${shellQuote(baseBranch)}; git -C ${repo} rev-parse ${shellQuote(baseBranch)}; fi`,
    );
    const [rawDiffBase = baseBranch, baseSha = ''] = baseInfo.stdout.trim().split('\n');
    const diffBase = rawDiffBase === '' ? baseBranch : rawDiffBase;
    const status = await bash(`git -C ${repo} status --porcelain`);
    const ahead = await bash(
      `git -C ${repo} rev-list --count ${shellQuote(diffBase)}..HEAD 2>/dev/null || true`,
    );
    const commitsAhead = Number.parseInt(ahead.stdout.trim(), 10);
    const baseRefError = !Number.isFinite(commitsAhead);
    const head = await bash(`git -C ${repo} rev-parse HEAD 2>/dev/null || true`);
    const headSha = head.stdout.trim().split('\n')[0] ?? '';
    const hasNewCommit =
      Number.isFinite(commitsAhead) &&
      commitsAhead > 0 &&
      headSha !== '' &&
      headSha !== baseSha;
    const commitSha = hasNewCommit ? headSha : '';
    const changedSinceStart = startSha === null || commitSha !== startSha;

    let diffText = '';
    const committedDiff = await bash(`git -C ${repo} diff ${shellQuote(diffBase)}...HEAD`);
    if (committedDiff.exitCode === 0) {
      diffText = committedDiff.stdout;
    }
    if (diffText.trim() === '' && (committedDiff.exitCode !== 0 || status.stdout.trim() !== '')) {
      const worktreeDiff = await bash(`git -C ${repo} diff ${shellQuote(diffBase)}`);
      if (worktreeDiff.exitCode === 0) diffText = worktreeDiff.stdout;
    }

    let forgePr: { url: string; number: number; draft?: boolean } | null = null;
    let forgePrNote = '';
    let ghDiscoveryError = '';
    const ghIgnored: string[] = [];
    try {
      const prList = await bash(
        `gh pr list --repo ${shellQuote(repository)} --head ${shellQuote(branch)} --json url,number,isDraft,baseRefName`,
      );
      if (prList.exitCode !== 0) {
        const stderr = redact(prList.stderr.trim(), secrets).slice(0, MAX_ERROR_BODY_CHARS);
        ghDiscoveryError = `gh pr list exited ${prList.exitCode ?? 'unknown'}${stderr === '' ? '' : `: ${stderr}`}`;
      } else {
        const parsed: unknown = JSON.parse(prList.stdout.trim() === '' ? '[]' : prList.stdout);
        const candidates = Array.isArray(parsed) ? parsed : [];
        for (const candidate of candidates) {
          const match = parseGhPrCandidate(candidate, repository, baseBranch);
          if (match.pr) {
            forgePr = match.pr;
            break;
          }
          if (match.ignored) ghIgnored.push(match.ignored);
        }
      }
    } catch (error) {
      ghDiscoveryError = redact(errorMessage(error), secrets).slice(0, MAX_ERROR_BODY_CHARS);
    }

    // The agent may open the PR after the run's last observable action, or `gh`
    // may be unauthenticated. Retry through the forge API using the head SHA.
    if (!forgePr) {
      let apiError = '';
      const remaining = ensureBudget();
      const apiPath =
        commitSha !== ''
          ? `/commits/${encodeURIComponent(commitSha)}/pulls?per_page=10`
          : `/pulls?state=open&head=${encodeURIComponent(`${primary.owner}:${branch}`)}&per_page=10`;
      const apiRepository = repository.split('/').map(encodeURIComponent).join('/');
      const apiUrl = `https://api.github.com/repos/${apiRepository}${apiPath}`;
      try {
        const response = await liveRequest({
          url: apiUrl,
          method: 'GET',
          headers: {
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
            'user-agent': 'factory-floor',
            ...(config.githubToken ? { authorization: `Bearer ${config.githubToken}` } : {}),
          },
          timeoutMs: Math.min(remaining, DEFAULT_REQUEST_TIMEOUT_MS),
          signal: ctx.signal,
        });
        if (response.status < 200 || response.status >= 300) {
          const detail = redact(response.body, secrets).slice(0, MAX_ERROR_BODY_CHARS).trim();
          apiError = `HTTP ${response.status}${detail === '' ? '' : `: ${detail}`}`;
        } else {
          for (const candidate of rowsOf(readJson<unknown>(response.body))) {
            const parsed = parseGitHubApiPr(candidate, repository, baseBranch, branch);
            if (parsed.pr) {
              forgePr = parsed.pr;
              break;
            }
            if (parsed.ignored) ghIgnored.push(parsed.ignored);
          }
        }
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        apiError = redact(errorMessage(error), secrets).slice(0, MAX_ERROR_BODY_CHARS);
      }
      if (ghDiscoveryError) {
        forgePrNote = forgePr
          ? `pull request: recovered by forge API after ${ghDiscoveryError}`
          : `pull request: could not be read (${ghDiscoveryError}${apiError === '' ? '' : `; forge API ${apiError}`})`;
      } else if (apiError !== '' && !forgePr) {
        forgePrNote = `pull request: could not be read (forge API ${apiError})`;
      }
    }
    if (!forgePr && ghIgnored.length > 0) {
      const ignoredNote = `pull request: ${ghIgnored.join('; ')}`;
      forgePrNote = forgePrNote === '' ? ignoredNote : `${forgePrNote}; ${ghIgnored.join('; ')}`;
    }

    const commitFailure =
      requireCommit && (baseRefError || !hasNewCommit || commitSha === '' || !changedSinceStart);
    const diffFailure = requireCommit && !commitFailure && diffText.trim() === '';

    let adoptedRemote = false;
    let adoptionFailure: 'unreadable' | 'absent' | 'stale' | 'dirty' | null = null;
    let orchestratorDiffBase: string | undefined;
    if (requireCommit && !commitFailure && !diffFailure) {
      if (this.options.adoptRemoteBranch) {
        const adoptedSha = await this.options.adoptRemoteBranch(
          ctx.workspace,
          branch,
          remoteOptions(),
        );
        adoptedRemote = adoptedSha !== null && adoptedSha === commitSha;
        if (!adoptedRemote) adoptionFailure = 'stale';
      } else {
        const state = await remoteBranchState(ctx.workspace, branch, remoteOptions());
        if (state.state === 'error') {
          adoptionFailure = 'unreadable';
        } else if (state.state === 'absent') {
          adoptionFailure = 'absent';
        } else if (state.sha !== commitSha) {
          adoptionFailure = 'stale';
        } else {
          adoptedRemote =
            (await fetchRemoteBranch(ctx.workspace, branch, remoteOptions())) &&
            currentSha(ctx.workspace) === commitSha;
          if (!adoptedRemote) {
            let dirty = false;
            try {
              dirty = worktreeIsDirty(ctx.workspace);
            } catch {
              dirty = false;
            }
            adoptionFailure = dirty ? 'dirty' : 'unreadable';
          }
        }
      }
      ensureBudget();
      if (adoptedRemote) {
        const sync = this.options.syncBase ?? syncBaseBranch;
        if (!(await sync(ctx.workspace, baseBranch, remoteOptions()))) {
          const message =
            'The remote base branch could not be read, so the run diff cannot be trusted.';
          await emit({ type: 'error', title: 'OpenHands failed', detail: message });
          return failed(message);
        }
        ensureBudget();
        orchestratorDiffBase = `origin/${baseBranch}`;
      }
    }

    const events: JsonRecord[] = [];
    let eventsError: string | null = null;
    const eventsTimeoutMs = ensureBudget();
    try {
      const eventsResponse = await liveRequest({
        url: `${baseUrl}/api/v1/conversation/${encodeURIComponent(conversationId)}/events/search`,
        method: 'GET',
        headers: auth,
        timeoutMs: eventsTimeoutMs,
        signal: ctx.signal,
      });
      if (eventsResponse.status < 200 || eventsResponse.status >= 300) {
        eventsError = `The conversation events endpoint returned HTTP ${eventsResponse.status}.`;
      } else {
        events.push(...rowsOf(readJson<unknown>(eventsResponse.body)));
      }
    } catch (error) {
      if (
        ctx.signal.aborted ||
        (typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 'infrastructure_timeout')
      ) {
        throw error;
      }
      eventsError = `The conversation events could not be read: ${redact(errorMessage(error), secrets)}`;
    }

    const testEvidence = testCommand === '' ? null : configuredTestOutput(events, testCommand);
    const testOutputText =
      testEvidence?.output ??
      (testCommand === ''
        ? NOT_CONFIGURED_TEST_OUTPUT
        : testEvidence?.sawChain
          ? `The configured test command ran in a wrapper or chain; no clean output was recorded: ${testCommand}\n`
          : `No output was found for the configured test command: ${testCommand}\n`);
    const notes = [
      `conversation: ${conversationId}`,
      `sandbox: ${sandboxId ?? 'unknown'}`,
      `repository: ${repository}`,
      `branch: ${branch}`,
      `base: ${baseBranch}`,
      `execution_status: ${executionStatus === '' ? 'unknown' : executionStatus}`,
      `commit: ${commitSha === '' ? 'none' : commitSha}`,
      `pull request: ${forgePr?.url ?? 'none'}`,
      ...(forgePrNote ? [forgePrNote] : []),
      ...(requireCommit
        ? [`remote branch: ${adoptedRemote ? 'adopted' : 'not adopted'}`]
        : []),
      ...(eventsError ? [`events: ${eventsError}`] : []),
      ...(testEvidence?.output
        ? []
        : [
            testCommand === ''
              ? 'test output: no test command configured in factory.config.json.'
              : testEvidence?.sawChain
                ? 'test output: the configured test command ran in a wrapper or chain.'
                : 'test output: no output was found for the configured test command.',
          ]),
    ];
    const eventsJson =
      events.length > 0
        ? redact(JSON.stringify(events), secrets).slice(0, MAX_EVENT_CHARS)
        : '(no conversation events were returned)';
    const logArtifact: ArtifactInput = {
      kind: 'LOG',
      name: 'agent.log',
      content: boundLog(redact(`${notes.join('\n')}\n---\n${eventsJson}`, secrets)),
      mime: 'text/plain',
    };

    const commitStage = ctx.run.stage === 'IMPLEMENT' ? 'IMPLEMENT' : 'SPEC';
    if (commitFailure) {
      const message = baseRefError
        ? `The sandbox could not read the base ref ${diffBase}; the run cannot be evaluated.`
        : changedSinceStart
          ? `The OpenHands ${commitStage} run finished without committing; a commit and a non-empty DIFF are required.`
          : `The OpenHands ${commitStage} run left HEAD at its starting commit; a new commit is required.`;
      await emit({ type: 'error', title: 'OpenHands failed', detail: message });
      return { ...failed(message), artifacts: [logArtifact] };
    }

    if (diffFailure) {
      const message = `The OpenHands ${commitStage} run produced no diff against the base branch.`;
      await emit({ type: 'error', title: 'OpenHands failed', detail: message });
      return { ...failed(message), artifacts: [logArtifact] };
    }

    if (requireCommit && !adoptedRemote) {
      const message =
        adoptionFailure === 'dirty'
          ? 'The local worktree has uncommitted changes; refusing to adopt the remote worker branch.'
          : adoptionFailure === 'unreadable'
            ? 'The remote worker branch could not be read, so the run cannot be published.'
            : adoptionFailure === 'absent'
              ? `The worker branch ${branch} is not on the remote; the run did not push it.`
              : 'The remote worker branch tip does not match the sandbox commit; the run did not push its commit.';
      await emit({ type: 'error', title: 'OpenHands failed', detail: message });
      return { ...failed(message), artifacts: [logArtifact] };
    }

    const artifacts: ArtifactInput[] = [];
    if (diffText.trim() !== '') {
      artifacts.push({
        kind: 'DIFF',
        name: 'diff.patch',
        content: redact(diffText, secrets),
        mime: 'text/x-patch',
      });
    }
    artifacts.push({
      kind: 'TEST_OUTPUT',
      name: 'test-output.txt',
      content: redact(testOutputText, secrets),
      mime: 'text/plain',
    });
    artifacts.push(logArtifact);

    const pullRequest: PullRequestInput | undefined = requireCommit
      ? {
          title: ctx.workItem.title,
          body: redact(
            [
              `OpenHands conversation: ${conversationId}`,
              forgePr
                ? `Pull request opened in the sandbox: ${forgePr.url}${forgePr.draft ? ' (draft)' : ''}`
                : '',
            ]
              .filter((line) => line !== '')
              .join('\n'),
            secrets,
          ),
          branch,
          baseBranch,
          url: forgePr?.url ?? null,
          number: forgePr?.number ?? null,
          draft: forgePr?.draft,
        }
      : undefined;

    const summary = redact(
      `OpenHands conversation ${conversationId} finished${
        forgePr ? ` and opened ${forgePr.url}${forgePr.draft ? ' (draft)' : ''}` : ''
      }.`,
      secrets,
    );
    await emit({ type: 'message', title: 'OpenHands conversation finished' });

    return {
      summary,
      artifacts,
      branch,
      baseBranch,
      ...(orchestratorDiffBase ? { diffBase: orchestratorDiffBase } : {}),
      ...(commitSha === '' ? {} : { commitSha }),
      ...(pullRequest ? { pullRequest } : {}),
      status: 'SUCCEEDED',
    };
  }
}

export function createOpenHandsHarness(options: OpenHandsHarnessOptions = {}): OpenHandsHarness {
  return new OpenHandsHarness(options);
}
