import { AppError } from '../../shared/errors';
import { isGithubHttpsRemote } from '../git';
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
 * the repository carries an https GitHub clone URL. A repository with only a
 * local path has no remote to push to, so it keeps the local-only path (spec
 * §10.4). Any other host is rejected: the push would otherwise send the
 * server-wide token to a URL an editor can choose.
 */
export function forgePrEnabled(input: ForgeGateInput): boolean {
  return (
    input.liveMode === true &&
    typeof input.token === 'string' &&
    input.token.trim() !== '' &&
    typeof input.cloneUrl === 'string' &&
    input.cloneUrl.trim() !== '' &&
    input.codeForge === 'GITHUB' &&
    isGithubHttpsRemote(input.cloneUrl)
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
  /** Requested draft state on create, or provider draft state from a 422 lookup. */
  draft?: boolean | null;
  /** True when the 422 fallback adopted an existing PR. */
  adopted?: boolean;
}

interface PullRequestResponse {
  number?: unknown;
  html_url?: unknown;
  state?: unknown;
  base?: { ref?: unknown };
  draft?: unknown;
  node_id?: unknown;
}

interface GithubErrorResponse {
  message?: unknown;
  errors?: unknown;
}

function githubHeaders(token: string, json = false): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    ...(json ? { 'content-type': 'application/json' } : {}),
    'x-github-api-version': '2022-11-28',
    'user-agent': 'factory-floor',
  };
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
      headers: githubHeaders(input.token, true),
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
    // A crash between the provider creating the PR and the local commit leaves
    // url=null; every retry then gets 422 "already exists". Adopt that PR
    // instead of recording a permanent failure.
    if (response.status === 422 && isAlreadyExists(response.body)) {
      try {
        const existing = await findExistingForgePr(input, baseUrl);
        if (existing) return existing;
      } catch {
        // Fall through to the provider's 422 so the row records the real error.
      }
    }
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
  return { number, url, draft: input.draft };
}

const ALREADY_EXISTS = 'a pull request already exists';

function isAlreadyExists(body: string): boolean {
  try {
    const parsed = JSON.parse(body) as GithubErrorResponse;
    if (
      typeof parsed.message === 'string' &&
      parsed.message.toLowerCase().includes(ALREADY_EXISTS)
    ) {
      return true;
    }
    // GitHub puts the real reason under errors[] for a 422: the top-level
    // message is only "Validation Failed".
    return (
      Array.isArray(parsed.errors) &&
      parsed.errors.some((entry) => {
        if (typeof entry !== 'object' || entry === null) return false;
        const message = (entry as { message?: unknown }).message;
        return typeof message === 'string' && message.toLowerCase().includes(ALREADY_EXISTS);
      })
    );
  } catch {
    return false;
  }
}

async function findExistingForgePr(
  input: OpenForgePrInput,
  baseUrl: string,
): Promise<ForgePr | null> {
  const query = new URLSearchParams({
    head: `${input.owner}:${input.branch}`,
    state: 'all',
  });
  const response = await liveRequest({
    url: `${baseUrl}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls?${query.toString()}`,
    method: 'GET',
    headers: githubHeaders(input.token),
  });
  if (response.status < 200 || response.status >= 300) return null;
  const payload = readJson<unknown>(response.body);
  if (!Array.isArray(payload)) return null;
  // Only an open PR can be the one that caused "already exists"; a closed
  // same-head PR is not a recovery target, even though the error can mention it.
  const chosen = payload
    .map(toForgePr)
    .filter((pr): pr is ForgePrCandidate => pr !== null)
    .find(
      (pr) => pr.state === 'open' && pr.baseRef === input.baseBranch,
    );
  if (!chosen) return null;
  return {
    number: chosen.number,
    url: chosen.url,
    ...(chosen.draft === null ? {} : { draft: chosen.draft }),
    adopted: true,
  };
}

interface ForgePrCandidate extends ForgePr {
  state: string | null;
  baseRef: string | null;
  draft: boolean | null;
  nodeId: string | null;
}

function toForgePr(value: unknown): ForgePrCandidate | null {
  if (typeof value !== 'object' || value === null) return null;
  const { number, html_url: url, state, base, draft, node_id: nodeId } =
    value as Partial<PullRequestResponse>;
  if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) return null;
  if (typeof url !== 'string' || url === '') return null;
  return {
    number,
    url,
    state: typeof state === 'string' ? state : null,
    baseRef: typeof base?.ref === 'string' && base.ref !== '' ? base.ref : null,
    draft: typeof draft === 'boolean' ? draft : null,
    nodeId: typeof nodeId === 'string' && nodeId !== '' ? nodeId : null,
  };
}

export interface FetchForgePrInput {
  owner: string;
  repo: string;
  number: number;
  token: string;
  /** Test seam: override the GitHub API origin. */
  baseUrl?: string;
}

export interface MarkForgePrReadyInput {
  number: number;
  nodeId: string;
  token: string;
  baseUrl?: string;
}

/**
 * GitHub Enterprise serves REST from `<root>/api/v3` but GraphQL from
 * `<root>/api/graphql`; github.com uses `<root>/graphql`.
 */
export function graphqlEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  if (/\/api\/v3$/i.test(trimmed)) {
    return `${trimmed.slice(0, -'/v3'.length)}/graphql`;
  }
  return `${trimmed}/graphql`;
}

interface MarkReadyPayload {
  errors?: unknown;
  data?: {
    markPullRequestReadyForReview?: {
      pullRequest?: { isDraft?: unknown };
    };
  };
}

/** Marks a draft pull request ready through GitHub's GraphQL mutation. */
export async function markForgePrReady(input: MarkForgePrReadyInput): Promise<void> {
  const baseUrl = (input.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const response = await liveRequest({
    url: graphqlEndpoint(baseUrl),
    method: 'POST',
    headers: githubHeaders(input.token, true),
    body: JSON.stringify({
      query:
        'mutation MarkReady($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { pullRequest { isDraft } } }',
      variables: { id: input.nodeId },
    }),
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(
      `GitHub rejected marking pull request #${input.number} ready with status ${response.status}${describeGithubError(response.body)}`,
    );
  }
  const payload = readJson<unknown>(response.body);
  if (typeof payload !== 'object' || payload === null) {
    throw new Error(
      `GitHub returned an unexpected payload while marking pull request #${input.number} ready`,
    );
  }
  const { errors, data } = payload as MarkReadyPayload;
  if (Array.isArray(errors) && errors.length > 0) {
    throw new Error(`GitHub rejected marking pull request #${input.number} ready`);
  }
  if (data?.markPullRequestReadyForReview?.pullRequest?.isDraft !== false) {
    throw new Error(
      `GitHub did not confirm pull request #${input.number} as ready (isDraft was not false)`,
    );
  }
}

export interface ForgePrState {
  number: number;
  url: string;
  state: string | null;
  baseRef: string | null;
  draft: boolean | null;
  nodeId: string | null;
}

/**
 * Reads one pull request so a caller can tell whether a stored URL still points
 * at an open PR. A missing PR is `null`; a provider or payload failure is a
 * redacted 502, never a fabricated "closed" state.
 */
export async function fetchForgePr(input: FetchForgePrInput): Promise<ForgePrState | null> {
  const baseUrl = (input.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  try {
    const response = await liveRequest({
      url: `${baseUrl}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls/${input.number}`,
      method: 'GET',
      headers: githubHeaders(input.token),
    });
    if (response.status === 404) {
      // GitHub also returns 404 when the token can no longer see a private
      // repository. Only treat the PR as gone when the repository itself is
      // readable; otherwise the caller keeps the stored link and records a
      // lookup failure instead of erasing a live URL.
      const repository = await liveRequest({
        url: `${baseUrl}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}`,
        method: 'GET',
        headers: githubHeaders(input.token),
      });
      if (repository.status === 404) {
        throw new AppError(
          'resource_unavailable',
          'GitHub repository is not accessible; refusing to clear the stored pull request link',
          502,
        );
      }
      if (repository.status < 200 || repository.status >= 300) {
        throw new Error(
          `GitHub rejected the repository lookup with status ${repository.status}${describeGithubError(repository.body)}`,
        );
      }
      return null;
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(
        `GitHub rejected the pull request lookup with status ${response.status}${describeGithubError(response.body)}`,
      );
    }
    const candidate = toForgePr(readJson<unknown>(response.body));
    if (!candidate) {
      throw new AppError(
        'resource_unavailable',
        'GitHub returned an unexpected pull request payload',
        502,
      );
    }
    if (candidate.state !== 'open' && candidate.state !== 'closed') {
      throw new AppError(
        'resource_unavailable',
        'GitHub returned an unexpected pull request state',
        502,
      );
    }
    if (candidate.state === 'open' && candidate.baseRef === null) {
      throw new AppError(
        'resource_unavailable',
        'GitHub returned an open pull request without a base branch',
        502,
      );
    }
    return {
      number: candidate.number,
      url: candidate.url,
      state: candidate.state,
      baseRef: candidate.baseRef,
      draft: candidate.draft,
      nodeId: candidate.nodeId,
    };
  } catch (error) {
    throw redactedFailure(error, input.token);
  }
}

/** A GitHub check run normalized to the stored `checks` entry shape. */
export interface ForgeCheck {
  /** Prefixed so a refresh can replace provider entries without touching local ones. */
  name: string;
  status: string | null;
  conclusion: string | null;
  detailsUrl: string | null;
}

export interface FetchForgeChecksInput {
  owner: string;
  repo: string;
  number: number;
  token: string;
  /** Test seam: override the GitHub API origin. */
  baseUrl?: string;
}

/**
 * Resolves a pull request's head SHA and reads that commit's check runs. A
 * non-2xx response or a payload without the fields the lookup needs fails with
 * a redacted 502 rather than returning a partial list.
 */
export async function fetchForgeChecks(input: FetchForgeChecksInput): Promise<ForgeCheck[]> {
  const baseUrl = (input.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const repoPath = `${baseUrl}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}`;
  const headSha = await fetchHeadSha(repoPath, input);
  return fetchCheckRuns(repoPath, headSha, input);
}

async function fetchHeadSha(repoPath: string, input: FetchForgeChecksInput): Promise<string> {
  try {
    const response = await liveRequest({
      url: `${repoPath}/pulls/${input.number}`,
      method: 'GET',
      headers: githubHeaders(input.token),
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(
        `GitHub rejected the pull request lookup with status ${response.status}${describeGithubError(response.body)}`,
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
    const sha = (payload as { head?: { sha?: unknown } }).head?.sha;
    if (typeof sha !== 'string' || sha === '') {
      throw new AppError(
        'resource_unavailable',
        'GitHub returned no pull request head SHA',
        502,
      );
    }
    return sha;
  } catch (error) {
    throw redactedFailure(error, input.token);
  }
}

async function fetchCheckRuns(
  repoPath: string,
  headSha: string,
  input: FetchForgeChecksInput,
): Promise<ForgeCheck[]> {
  try {
    const response = await liveRequest({
      url: `${repoPath}/commits/${encodeURIComponent(headSha)}/check-runs?per_page=100`,
      method: 'GET',
      headers: githubHeaders(input.token),
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(
        `GitHub rejected the check runs lookup with status ${response.status}${describeGithubError(response.body)}`,
      );
    }
    const payload = readJson<unknown>(response.body);
    if (
      typeof payload !== 'object' ||
      payload === null ||
      !Array.isArray((payload as { check_runs?: unknown }).check_runs)
    ) {
      throw new AppError(
        'resource_unavailable',
        'GitHub returned an unexpected check runs payload',
        502,
      );
    }
    return (payload as { check_runs: unknown[] }).check_runs.map(toForgeCheck);
  } catch (error) {
    throw redactedFailure(error, input.token);
  }
}

function toForgeCheck(value: unknown): ForgeCheck {
  if (typeof value !== 'object' || value === null) {
    throw new AppError('resource_unavailable', 'GitHub returned a malformed check run', 502);
  }
  const {
    name,
    status,
    conclusion,
    details_url: detailsUrl,
  } = value as {
    name?: unknown;
    status?: unknown;
    conclusion?: unknown;
    details_url?: unknown;
  };
  // A check run without a name cannot be stored as a named entry; inventing one
  // would make a provider defect look like a real check.
  if (typeof name !== 'string' || name === '') {
    throw new AppError('resource_unavailable', 'GitHub returned a check run without a name', 502);
  }
  return {
    name: `github:${name}`,
    status: typeof status === 'string' ? status : null,
    conclusion: typeof conclusion === 'string' ? conclusion : null,
    detailsUrl: typeof detailsUrl === 'string' && detailsUrl !== '' ? detailsUrl : null,
  };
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
