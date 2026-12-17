/**
 * A dependency-free TypeScript client for the Factory Floor v1 HTTP API.
 *
 * This module is a thin wrapper over HTTP: it imports nothing from `src/core`
 * or `src/db`, so it can be copied into another package as-is. Every request
 * goes through one private `request()` that sets the auth header, parses JSON,
 * and converts failures into `FactoryApiError`. There are no retries and no
 * caching.
 *
 * The returned payloads are the route bodies unchanged, with one exception:
 * list envelopes are re-shaped from `{ data, next_cursor }` to
 * `{ data, nextCursor }`, and `factories.list` / `scorers.list` return the
 * `data` array directly.
 */

export type Role = 'ADMIN' | 'EDITOR' | 'FACTORY_USER' | 'VIEWER';

export type RunStatus =
  | 'QUEUED'
  | 'INPROGRESS'
  | 'SUCCEEDED'
  | 'BLOCKED'
  | 'FAILED'
  | 'CANCELLED'
  | 'INTERRUPTED';

export type RunSource = 'MANUAL' | 'FOREMAN' | 'FOLLOWUP' | 'RETRY' | 'VERIFY';

export type WorkItemStage = 'TRIAGE' | 'SPEC' | 'IMPLEMENT' | 'REVIEW' | 'COMPLETE' | 'CANCELLED';

export type WorkItemStatus =
  | 'ACTIVE'
  | 'WAITING_ON_HUMAN'
  | 'BLOCKED'
  | 'FAILED'
  | 'COMPLETE'
  | 'CANCELLED';

export type Priority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

export interface FactorySummary {
  id: string;
  uid: string;
  teamId: string;
  name: string;
  alias: string;
  description: string;
  avatar: string;
  definitionMode: string;
  /** The caller's role on this factory. */
  role: Role;
}

export interface Task {
  id: string;
  uid: string;
  factoryId: string;
  factoryUid: string;
  factoryName: string;
  title: string;
  prompt: string;
  stage: WorkItemStage;
  status: WorkItemStatus;
  checkpoint: string;
  priority: Priority;
  requesterUserId: string | null;
  labels: string[];
  revisionCount: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface Run {
  id: string;
  uid: string;
  factoryId: string;
  workItemId: string;
  parentRunId: string | null;
  agentId: string;
  title: string;
  prompt: string;
  stage: string;
  status: RunStatus;
  source: RunSource;
  createdByUserId: string | null;
  harness: string;
  model: string | null;
  workerHost: string | null;
  branch: string | null;
  baseBranch: string | null;
  commitSha: string | null;
  pullRequestId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costCents: number | null;
  error: string | null;
  queuedAt: string;
  cancelRequested: boolean;
  timeoutAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/** A run from `runs.list`: the same fields minus `prompt`, plus its task's ids and title. */
export interface RunSummary {
  id: string;
  uid: string;
  factoryId: string;
  workItemId: string;
  workItemUid: string;
  workItemTitle: string;
  title: string;
  stage: string;
  status: RunStatus;
  source: RunSource;
  harness: string;
  inputTokens: number | null;
  outputTokens: number | null;
  costCents: number | null;
  createdAt: string;
  updatedAt: string;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface ScorerLabel {
  value: string;
  description: string;
  score: number;
}

export interface Scorer {
  id: string;
  uid: string;
  factoryId: string;
  name: string;
  description: string;
  agentNames: string[];
  labels: ScorerLabel[];
  passingScore: number;
  samplingRate: number;
  model: string | null;
  selfImprovement: boolean;
  instructions: string;
  enabled: boolean;
  sourcePath: string | null;
}

export interface MetricsRunBreakdown {
  byAgentType: Record<string, number>;
  byStatus: Record<string, number>;
  bySource: Record<string, number>;
  byModel: Record<string, number>;
  byHarness: Record<string, number>;
}

export interface MetricsCycleTime {
  kickoffToPr: number | null;
  prToFirstReview: number | null;
  firstReviewToMerge: number | null;
  kickoffToMerge: number | null;
}

export interface MetricsAutonomy {
  merged: number;
  autonomous: number;
  ratio: number | null;
}

export interface MetricsPrCost {
  uid: string;
  number: number;
  title: string;
  costCents: number;
}

export interface MetricsScorerCard {
  scorerUid: string;
  name: string;
  classifications: Record<string, number>;
  total: number;
  passing: number;
  medianScore: number | null;
  latestAt: string | null;
}

export interface MetricsProposal {
  uid: string;
  status: string;
  summary: string;
  createdAt: string;
  pullRequest: {
    uid: string;
    number: number;
    url: string | null;
    status: string;
  } | null;
}

export interface FactoryMetrics {
  factoryId: string;
  from: string;
  to: string;
  totalRuns: number;
  runBreakdown: MetricsRunBreakdown;
  prsOpened: number;
  prsMerged: number;
  autonomy: MetricsAutonomy;
  cycleTime: MetricsCycleTime;
  costPerPr: number | null;
  mostExpensivePrs: MetricsPrCost[];
  scorerCards: MetricsScorerCard[];
  selfImprovementPrs: MetricsProposal[];
}

export interface SchemaCatalog {
  versions: Array<{ version: string; documents: string[] }>;
}

export interface ListPage<T> {
  data: T[];
  nextCursor: string | null;
}

export interface PageQuery {
  limit?: number;
  cursor?: string | null;
}

export type TaskListQuery = PageQuery;

export interface RunListQuery extends PageQuery {
  state?: RunStatus;
  source?: RunSource;
  harness?: string;
  from?: string;
  to?: string;
}

export interface MetricsRange {
  from?: string;
  to?: string;
}

export interface CreateTaskInput {
  title: string;
  prompt: string;
  priority?: Priority;
  labels?: string[];
}

export interface CreateRunInput {
  factory_uid: string;
  prompt: string;
  title?: string;
  agent_uid?: string;
}

export interface FactoryClientOptions {
  /** Origin of the API, for example `http://localhost:3001`. A trailing slash is ignored. */
  baseUrl: string;
  /** Sent as `Authorization: Bearer <apiKey>`. */
  apiKey?: string;
  /** Defaults to the global `fetch`; inject one to test without a server. */
  fetchImpl?: typeof fetch;
}

export interface FactoryClient {
  factories: {
    list(): Promise<FactorySummary[]>;
    get(uid: string): Promise<{ factory: FactorySummary }>;
  };
  tasks: {
    list(factoryUid: string, query?: TaskListQuery): Promise<ListPage<Task>>;
    create(factoryUid: string, input: CreateTaskInput): Promise<{ task: Task; run: Run | null }>;
    get(factoryUid: string, taskUid: string): Promise<{ task: Task; runs: Run[] }>;
  };
  runs: {
    list(query?: RunListQuery): Promise<ListPage<RunSummary>>;
    create(input: CreateRunInput): Promise<{ run: Run; work_item_uid: string }>;
    get(runId: string): Promise<{ run: Run; work_item_uid: string | null }>;
    followUp(runId: string, message: string): Promise<{ run: Run }>;
    retry(runId: string): Promise<{ run: Run }>;
  };
  scorers: {
    list(factoryUid: string): Promise<Scorer[]>;
  };
  schemas: {
    catalog(): Promise<SchemaCatalog>;
  };
  metrics: {
    get(factoryUid: string, range?: MetricsRange): Promise<FactoryMetrics>;
  };
}

/**
 * Every failure is this class. `code` mirrors the server's error-code
 * vocabulary (`resource_not_found`, `invalid_request`, ...) except for two
 * client-side values: `network_error` when the request never completed
 * (`status` is `0`) and `internal_error` when the response was not JSON.
 */
export class FactoryApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly details: unknown = null,
  ) {
    super(message);
    this.name = 'FactoryApiError';
  }
}

type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';
type QueryValue = string | number | null | undefined;
type Query = Record<string, QueryValue>;

interface RawList<T> {
  data: T[];
  next_cursor: string | null;
}

interface ErrorEnvelope {
  code: string;
  message: string;
  details: unknown;
}

function encode(value: string): string {
  return encodeURIComponent(value);
}

function toPage<T>(raw: RawList<T>): ListPage<T> {
  return { data: raw.data, nextCursor: raw.next_cursor };
}

function describeCause(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function errorEnvelopeOf(payload: unknown): ErrorEnvelope | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const error = (payload as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null) return null;
  const { code, message, details } = error as {
    code?: unknown;
    message?: unknown;
    details?: unknown;
  };
  if (typeof code !== 'string' || typeof message !== 'string') return null;
  return { code, message, details: details ?? null };
}

function pageQuery(query: PageQuery | undefined): Query {
  return { limit: query?.limit, cursor: query?.cursor };
}

class HttpFactoryClient implements FactoryClient {
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly fetchImpl: typeof fetch;

  readonly factories: FactoryClient['factories'];
  readonly tasks: FactoryClient['tasks'];
  readonly runs: FactoryClient['runs'];
  readonly scorers: FactoryClient['scorers'];
  readonly schemas: FactoryClient['schemas'];
  readonly metrics: FactoryClient['metrics'];

  constructor(options: FactoryClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;

    this.factories = {
      list: async () =>
        (await this.request<RawList<FactorySummary>>('GET', '/api/v1/factory')).data,
      get: (uid) =>
        this.request<{ factory: FactorySummary }>('GET', `/api/v1/factory/${encode(uid)}`),
    };

    this.tasks = {
      list: async (factoryUid, query) =>
        toPage(
          await this.request<RawList<Task>>(
            'GET',
            `/api/v1/factory/${encode(factoryUid)}/tasks`,
            { query: pageQuery(query) },
          ),
        ),
      create: (factoryUid, input) =>
        this.request<{ task: Task; run: Run | null }>(
          'POST',
          `/api/v1/factory/${encode(factoryUid)}/tasks`,
          { body: input },
        ),
      get: (factoryUid, taskUid) =>
        this.request<{ task: Task; runs: Run[] }>(
          'GET',
          `/api/v1/factory/${encode(factoryUid)}/tasks/${encode(taskUid)}`,
        ),
    };

    this.runs = {
      list: async (query) =>
        toPage(
          await this.request<RawList<RunSummary>>('GET', '/api/v1/agent/runs', {
            query: {
              ...pageQuery(query),
              state: query?.state,
              source: query?.source,
              harness: query?.harness,
              from: query?.from,
              to: query?.to,
            },
          }),
        ),
      create: (input) =>
        this.request<{ run: Run; work_item_uid: string }>('POST', '/api/v1/agent/runs', {
          body: input,
        }),
      get: (runId) =>
        this.request<{ run: Run; work_item_uid: string | null }>(
          'GET',
          `/api/v1/agent/runs/${encode(runId)}`,
        ),
      followUp: (runId, message) =>
        this.request<{ run: Run }>(
          'POST',
          `/api/v1/agent/runs/${encode(runId)}/followups`,
          { body: { prompt: message } },
        ),
      retry: (runId) =>
        this.request<{ run: Run }>('POST', `/api/v1/agent/runs/${encode(runId)}/retry`),
    };

    this.scorers = {
      list: async (factoryUid) =>
        (
          await this.request<RawList<Scorer>>(
            'GET',
            `/api/v1/factory/${encode(factoryUid)}/scorers`,
          )
        ).data,
    };

    this.schemas = {
      catalog: () => this.request<SchemaCatalog>('GET', '/api/v1/factory-files/schemas'),
    };

    this.metrics = {
      get: (factoryUid, range) =>
        this.request<FactoryMetrics>('GET', `/api/v1/factory/${encode(factoryUid)}/metrics`, {
          query: { from: range?.from, to: range?.to },
        }),
    };
  }

  private async request<T>(
    method: HttpMethod,
    path: string,
    options: { query?: Query; body?: unknown } = {},
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }

    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.apiKey !== undefined) headers.authorization = `Bearer ${this.apiKey}`;
    if (options.body !== undefined) headers['content-type'] = 'application/json';

    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    } catch (cause) {
      throw new FactoryApiError(
        'network_error',
        `Could not reach ${url.origin}`,
        0,
        describeCause(cause),
      );
    }

    let text: string;
    try {
      text = await response.text();
    } catch (cause) {
      throw new FactoryApiError(
        'network_error',
        `Could not read the response from ${url.pathname}`,
        0,
        describeCause(cause),
      );
    }

    let payload: unknown;
    try {
      payload = text === '' ? null : JSON.parse(text);
    } catch {
      throw new FactoryApiError(
        'internal_error',
        `Response from ${url.pathname} was not JSON`,
        response.status,
      );
    }

    if (!response.ok) {
      const envelope = errorEnvelopeOf(payload);
      if (envelope) {
        throw new FactoryApiError(
          envelope.code,
          envelope.message,
          response.status,
          envelope.details,
        );
      }
      throw new FactoryApiError(
        'internal_error',
        `Request to ${url.pathname} failed with status ${response.status}`,
        response.status,
      );
    }

    return payload as T;
  }
}

export function createFactoryClient(options: FactoryClientOptions): FactoryClient {
  return new HttpFactoryClient(options);
}
