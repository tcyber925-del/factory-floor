import { AppError } from '../../shared/errors';
import { liveRequest, readJson, redact } from './http';

const DEFAULT_BASE_URL = 'https://api.github.com';
const MAX_ERROR_BODY_CHARS = 500;

export interface ForgeGateInput {
  liveMode: boolean;
  token?: string;
  cloneUrl: string | null;
  codeForge: string;
}

/**
 * The live forge runs only when the operator opted in, a credential exists, and
 * the repository carries a clone URL. A repository with only a local path has no
 * remote to push to, so it keeps the local-only path (spec §10.4).
 */
export function forgePrEnabled(input: ForgeGateInput): boolean {
  return (
    input.liveMode === true &&
    typeof input.token === 'string' &&
    input.token.trim() !== '' &&
    typeof input.cloneUrl === 'string' &&
    input.cloneUrl.trim() !== '' &&
    input.codeForge === 'GITHUB'
  );
}

export interface OpenForgePrInput {
  owner: string;
  repo: string;
  branch: string;
  baseBranch: string;
  title: string;
  body: string;
  /** Draft matches the local `DRAFT` status; a non-draft row opens a ready PR. */
  draft: boolean;
  token: string;
  /** Test seam: override the GitHub API origin. */
  baseUrl?: string;
}

export interface ForgePr {
  number: number;
  url: string;
}

interface PullRequestResponse {
  number?: unknown;
  html_url?: unknown;
}

interface GithubErrorResponse {
  message?: unknown;
  errors?: unknown;
}

/**
 * Creates a pull request through the GitHub API. The caller pushes the branch
 * first, so a 422 here is a real provider rejection rather than a missing ref.
 */
export async function openForgePr(input: OpenForgePrInput): Promise<ForgePr> {
  const baseUrl = (input.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  let response;
  try {
    response = await liveRequest({
      url: `${baseUrl}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls`,
      method: 'POST',
      headers: {
        authorization: `Bearer ${input.token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'factory-floor',
      },
      body: JSON.stringify({
        title: input.title,
        body: input.body,
        head: input.branch,
        base: input.baseBranch,
        draft: input.draft,
      }),
    });
  } catch (error) {
    throw redactedFailure(error, input.token);
  }

  if (response.status < 200 || response.status >= 300) {
    throw redactedFailure(
      new Error(
        `GitHub rejected the pull request with status ${response.status}${describeGithubError(response.body)}`,
      ),
      input.token,
    );
  }

  const payload = readJson<unknown>(response.body);
  if (typeof payload !== 'object' || payload === null) {
    throw new AppError(
      'resource_unavailable',
      'GitHub returned an unexpected pull request payload',
      502,
    );
  }
  const { number, html_url: url } = payload as Partial<PullRequestResponse>;
  if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) {
    throw new AppError('resource_unavailable', 'GitHub returned no pull request number', 502);
  }
  if (typeof url !== 'string' || url === '') {
    throw new AppError('resource_unavailable', 'GitHub returned no pull request URL', 502);
  }
  return { number, url };
}

/** The provider's own `message`, when the error body carries one. */
function describeGithubError(body: string): string {
  try {
    const parsed = JSON.parse(body) as GithubErrorResponse;
    if (typeof parsed.message !== 'string' || parsed.message === '') return '';
    const details = Array.isArray(parsed.errors)
      ? parsed.errors
          .map((entry) =>
            typeof entry === 'object' && entry !== null && 'message' in entry
              ? String((entry as { message: unknown }).message)
              : '',
          )
          .filter((entry) => entry !== '')
      : [];
    const suffix = details.length > 0 ? ` (${details.join('; ')})` : '';
    return `: ${parsed.message}${suffix}`;
  } catch {
    const trimmed = body.trim();
    return trimmed === '' ? '' : `: ${trimmed.slice(0, MAX_ERROR_BODY_CHARS)}`;
  }
}

function redactedFailure(caught: unknown, token: string): AppError {
  const message = redact(caught instanceof Error ? caught.message : String(caught), [token]);
  if (caught instanceof AppError) {
    return new AppError(caught.code, message, caught.statusCode);
  }
  return new AppError('resource_unavailable', message, 502);
}
