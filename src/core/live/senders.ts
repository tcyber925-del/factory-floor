import { AppError } from '../../shared/errors';
import { liveRequest, readJson, redact } from './http';

export interface SenderCall {
  provider: string;
  body: string;
  token: string;
}

export type Sender = (call: SenderCall) => Promise<void>;

export interface SenderSelection {
  provider: string;
  token?: string;
  send?: Sender;
  /**
   * Why live mode cannot send. `target` means the provider's reference did not
   * parse; `sender` means this process has no sender for the provider at all.
   */
  missing?: 'sender' | 'target';
}

export interface SenderConfig {
  githubToken?: string;
  slackBotToken?: string;
}

const SLACK_BASE_URL = 'https://slack.com/api';
const GITHUB_BASE_URL = 'https://api.github.com';

/**
 * Posts to Slack. Slack answers HTTP 200 with `{"ok": false}` on failure, so the
 * body decides success, not the status.
 */
export function slackSender(options: {
  channel: string;
  threadTs?: string;
  baseUrl?: string;
}): Sender {
  const baseUrl = options.baseUrl ?? SLACK_BASE_URL;
  return async ({ body, token }) => {
    try {
      const response = await liveRequest({
        url: `${baseUrl}/chat.postMessage`,
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          channel: options.channel,
          text: body,
          ...(options.threadTs ? { thread_ts: options.threadTs } : {}),
        }),
      });
      const parsed = readJson<{ ok?: boolean; error?: string }>(response.body);
      if (parsed.ok !== true) {
        throw new Error(`Slack rejected the message: ${parsed.error ?? 'unknown error'}`);
      }
    } catch (caught) {
      throw redactedFailure(caught, token);
    }
  };
}

/** The provider's own `message`, when the error body carries one. */
function describeGithubError(body: string): string {
  try {
    const parsed = JSON.parse(body) as { message?: unknown };
    return typeof parsed.message === 'string' && parsed.message !== ''
      ? `: ${parsed.message}`
      : '';
  } catch {
    return '';
  }
}

/** Posts a comment on a GitHub issue or pull request. */
export function githubCommentSender(options: {
  repo: string;
  number: number;
  baseUrl?: string;
}): Sender {
  const baseUrl = options.baseUrl ?? GITHUB_BASE_URL;
  return async ({ body, token }) => {
    try {
      const response = await liveRequest({
        url: `${baseUrl}/repos/${options.repo}/issues/${options.number}/comments`,
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ body }),
      });
      if (response.status < 200 || response.status >= 300) {
        throw new Error(
          `GitHub rejected the comment with status ${response.status}${describeGithubError(response.body)}`,
        );
      }
    } catch (caught) {
      throw redactedFailure(caught, token);
    }
  };
}

/**
 * Picks the sender for a work item's origin. Returns undefined when the item has
 * no external target, so a manual item never produces an outbox row. While live
 * mode is off the selection carries no credential and no sender, which records a
 * `SIMULATED` row rather than sending (design D8).
 */
export function selectSender(input: {
  sourceRef: Record<string, unknown>;
  config: SenderConfig;
  liveMode: boolean;
}): SenderSelection | undefined {
  const provider = input.sourceRef.provider;
  const hasTarget =
    typeof input.sourceRef.link === 'string' || typeof input.sourceRef.thread === 'string';

  if (provider === 'github') {
    const target = parseGithubLink(input.sourceRef.link);
    if (target) {
      return input.liveMode
        ? { provider: 'github', token: input.config.githubToken, send: githubCommentSender(target) }
        : { provider: 'github' };
    }
    if (hasTarget) return { provider, missing: 'target' };
  }

  if (provider === 'slack') {
    const target = parseSlackThread(input.sourceRef.thread);
    if (target) {
      return input.liveMode
        ? { provider: 'slack', token: input.config.slackBotToken, send: slackSender(target) }
        : { provider: 'slack' };
    }
    if (hasTarget) return { provider, missing: 'target' };
  }

  // A provider we can name but cannot target (a repo-only GitHub link, a Slack
  // thread key that does not parse, Linear, GitLab) still has an external
  // origin. Live mode must say the send could not happen — a reply that
  // silently goes nowhere is the failure D8 exists to prevent — while demo mode
  // records it as simulated. Only an item with no external target at all is
  // skipped, which is what keeps manual items out of the outbox.
  if (typeof provider === 'string' && provider !== '' && hasTarget) {
    return { provider, missing: 'sender' };
  }

  return undefined;
}

export function parseGithubLink(link: unknown): { repo: string; number: number } | undefined {
  if (typeof link !== 'string') return undefined;
  const match = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)/.exec(link);
  const repo = match?.[1];
  const number = match?.[2];
  if (!repo || !number) return undefined;
  return { repo, number: Number(number) };
}

/**
 * Slack channel IDs are `C…`, `G…` or `D…` and a thread timestamp is
 * `<seconds>.<microseconds>`. Intake falls back to `slack:channel:<id>` for
 * events with no `ts`, and without this check that fallback parses as channel
 * `channel` and posts to Slack for real.
 */
const SLACK_CHANNEL = /^[CGD][A-Z0-9]{6,}$/;
const SLACK_THREAD_TS = /^\d+\.\d+$/;

export function parseSlackThread(thread: unknown): { channel: string; threadTs: string } | undefined {
  if (typeof thread !== 'string') return undefined;
  const match = /^slack:([^:]+):(.+)$/.exec(thread);
  const channel = match?.[1];
  const threadTs = match?.[2];
  if (!channel || !threadTs) return undefined;
  if (!SLACK_CHANNEL.test(channel) || !SLACK_THREAD_TS.test(threadTs)) return undefined;
  return { channel, threadTs };
}

function redactedFailure(caught: unknown, token: string): AppError {
  const message = redact(caught instanceof Error ? caught.message : String(caught), [token]);
  return new AppError('resource_unavailable', message, 502);
}
