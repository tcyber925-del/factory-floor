import type {
  FailureGroupDto,
  ScorerDto,
  ScorerMetricsDto,
  ScorerResultDto,
  SelfImprovementProposalDto,
} from '../../shared/types';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface ErrorEnvelope {
  error?: { code?: string; message?: string; details?: unknown };
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');

  const response = await fetch(path, { ...init, credentials: 'include', headers });
  const body = (await response.json().catch(() => null)) as ErrorEnvelope | T | null;

  if (!response.ok) {
    const error = (body as ErrorEnvelope | null)?.error;
    throw new ApiError(
      response.status,
      error?.code ?? 'internal_error',
      error?.message ?? `Request failed: ${response.status}`,
      error?.details ?? {},
    );
  }
  return body as T;
}

/** True when the failure is an authentication failure (HTTP 401). */
export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export function roleLabel(role: string): string {
  const labels: Record<string, string> = {
    ADMIN: 'Admin',
    EDITOR: 'Editor',
    FACTORY_USER: 'Factory user',
    VIEWER: 'Viewer',
  };
  return labels[role] ?? role;
}

export interface User {
  id: string;
  name: string;
  email: string;
  isAgent: boolean;
  actorType: 'USER' | 'AGENT';
  isSynthetic: boolean;
  roles: string[];
}

export interface GateCapabilities {
  approveSpec: boolean;
  merge: boolean;
  answer: boolean;
  cancel: boolean;
}

export interface Factory {
  id: string;
  uid: string;
  teamId: string;
  name: string;
  alias: string;
  description: string;
  avatar: string;
  definitionMode: string;
}

export interface FactoryWithRole extends Factory {
  role: string;
}

/**
 * Measurement client. The SPA never computes a metric: every number below is
 * the value the endpoint returned, so the API and the UI cannot disagree.
 */
export type Scorer = ScorerDto;
export type ScorerResult = ScorerResultDto;
export type ScorerMetrics = ScorerMetricsDto;
export type Proposal = SelfImprovementProposalDto;
export type FailureGroup = FailureGroupDto;

/** Mirrors `FactoryMetrics` in `src/core/metrics.ts`. */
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
  /** `null` — never 0 — when nothing merged in range. */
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
  status: 'OPEN' | 'MERGED' | 'CLOSED';
  summary: string;
  createdAt: string;
  pullRequest: { uid: string; number: number; url: string | null; status: string } | null;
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

/** Mirrors `DailyMetricsValues` in `src/core/metrics-cache.ts` plus its source. */
export interface DailyMetricsPoint {
  date: string;
  runs: number;
  runBreakdown: MetricsRunBreakdown;
  prsOpened: number;
  prsMerged: number;
  autonomyMerged: number;
  autonomyTotal: number;
  medianCycleMinutes: number | null;
  medianCostCents: number | null;
  updatedAt: string | null;
  source: 'cache' | 'computed';
}

export interface MetricsResponse {
  factoryUid: string;
  range: { from: string; to: string };
  metrics: FactoryMetrics;
  daily: DailyMetricsPoint[];
  seriesSource: 'cache' | 'computed' | 'mixed';
}

/** Mirrors the DTOs in `src/core/benchmarks.ts`. */
export interface BenchmarkConfiguration {
  harness: string;
  model: string | null;
  runner: string | null;
  label: string;
}

export interface BenchmarkTask {
  id: string;
  benchmarkId: string;
  name: string;
  prompt: string;
  correctnessCriteria: string;
  sourceRunId: string | null;
}

export interface BenchmarkSummary {
  id: string;
  uid: string;
  factoryId: string;
  name: string;
  description: string;
  agentId: string | null;
  sourcePath: string | null;
  tasks?: BenchmarkTask[];
}

export interface BenchmarkRun {
  id: string;
  uid: string;
  benchmarkId: string;
  status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
  configurations: BenchmarkConfiguration[];
  scorerIds: string[];
  repetitions: number;
  concurrency: number;
  totalCostCents: number;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface BenchmarkTrial {
  id: string;
  benchmarkRunId: string;
  taskId: string;
  taskName: string | null;
  configuration: BenchmarkConfiguration;
  runId: string | null;
  runUid: string | null;
  status: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
  score: number | null;
  costCents: number;
  error: string | null;
}

/** Mirrors `ConfigurationSummary` in `src/core/benchmark-results.ts`. */
export interface ConfigurationSummary {
  label: string;
  configuration: BenchmarkConfiguration;
  trials: number;
  completed: number;
  passing: number;
  failed: number;
  coverage: number;
  meanScore: number | null;
  effectiveScore: number | null;
  passRate: number | null;
  totalCostCents: number;
  scorePerCent: number | null;
}

export interface TaskConfigurationGrid {
  taskId: string;
  taskName: string;
  configurations: { label: string; meanScore: number | null; trials: number; completed: number }[];
}

/** Mirrors `BenchmarkResults` in `src/core/benchmark-results.ts`. */
export interface BenchmarkResults {
  benchmarkRunId: string;
  benchmarkUid: string;
  status: BenchmarkRun['status'];
  recommendation: ConfigurationSummary | null;
  mostEfficient: ConfigurationSummary | null;
  lowestCost: ConfigurationSummary | null;
  configurations: ConfigurationSummary[];
  tasks: TaskConfigurationGrid[];
  trials: BenchmarkTrial[];
  totals: { trials: number; completed: number; passing: number; totalCostCents: number };
}

export interface SelfImprovementResponse {
  proposals: Proposal[];
  groups: FailureGroup[];
  threshold: number;
}

export interface ScorerInput {
  name: string;
  description?: string;
  agentNames?: string[];
  labels: { value: string; description?: string; score: number }[];
  passingScore: number;
  samplingRate?: number;
  model?: string | null;
  selfImprovement?: boolean;
  instructions?: string;
  enabled?: boolean;
}

function queryString(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : '';
}

export function getMetrics(uid: string, range: { from?: string; to?: string } = {}) {
  return api<MetricsResponse>(`/api/app/factories/${uid}/metrics${queryString(range)}`);
}

export function getScorers(uid: string) {
  return api<{ scorers: Scorer[] }>(`/api/app/factories/${uid}/scorers`);
}

export function getScorer(uid: string, scorerUid: string) {
  return api<{ scorer: Scorer }>(`/api/app/factories/${uid}/scorers/${scorerUid}`);
}

export function getScorerResults(uid: string, scorerUid: string, limit = 50, offset = 0) {
  return api<{ results: ScorerResult[]; total: number; limit: number; offset: number }>(
    `/api/app/factories/${uid}/scorers/${scorerUid}/results?limit=${limit}&offset=${offset}`,
  );
}

export function getScorerMetrics(uid: string, scorerUid: string) {
  return api<{ metrics: ScorerMetrics }>(
    `/api/app/factories/${uid}/scorers/${scorerUid}/metrics`,
  );
}

export function createScorer(uid: string, input: ScorerInput) {
  return api<{ scorer: Scorer }>(`/api/app/factories/${uid}/scorers`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateScorer(uid: string, scorerUid: string, input: Partial<ScorerInput>) {
  return api<{ scorer: Scorer }>(`/api/app/factories/${uid}/scorers/${scorerUid}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function deleteScorer(uid: string, scorerUid: string) {
  return api<null>(`/api/app/factories/${uid}/scorers/${scorerUid}`, { method: 'DELETE' });
}

export function dispatchScorerOnRun(uid: string, runUid: string, scorerUid: string) {
  return api<{ result: ScorerResult }>(
    `/api/app/factories/${uid}/runs/${runUid}/scorer_dispatch`,
    { method: 'POST', body: JSON.stringify({ scorerUid }) },
  );
}

export function getBenchmarks(uid: string) {
  return api<{ benchmarks: BenchmarkSummary[] }>(`/api/app/factories/${uid}/benchmarks`);
}

export function getBenchmark(uid: string, benchmarkUid: string) {
  return api<{
    benchmark: BenchmarkSummary;
    tasks: BenchmarkTask[];
    runs: BenchmarkRun[];
    capabilities?: { cancelRun: boolean };
  }>(`/api/app/factories/${uid}/benchmarks/${benchmarkUid}`);
}

export function getBenchmarkResults(uid: string, benchmarkUid: string, runUid: string) {
  return api<{ results: BenchmarkResults }>(
    `/api/app/factories/${uid}/benchmarks/${benchmarkUid}/runs/${runUid}/results`,
  );
}

export interface LaunchBenchmarkInput {
  configurations: BenchmarkConfiguration[];
  /** Scorer row ids (`Scorer.id`), not uids. */
  scorerIds: string[];
  repetitions?: number;
  concurrency?: number;
}

export function launchBenchmark(uid: string, benchmarkUid: string, input: LaunchBenchmarkInput) {
  return api<{ run: BenchmarkRun; trials: BenchmarkTrial[] }>(
    `/api/app/factories/${uid}/benchmarks/${benchmarkUid}/runs`,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export function cancelBenchmarkRun(uid: string, benchmarkUid: string, runUid: string) {
  return api<{ run: BenchmarkRun }>(
    `/api/app/factories/${uid}/benchmarks/${benchmarkUid}/runs/${runUid}/cancel`,
    { method: 'POST' },
  );
}

export function getSelfImprovement(uid: string, status?: string) {
  return api<SelfImprovementResponse>(
    `/api/app/factories/${uid}/self-improvement${queryString({ status })}`,
  );
}

export function createProposal(uid: string, groupKey: string) {
  return api<{ proposal: Proposal }>(`/api/app/factories/${uid}/self-improvement/proposals`, {
    method: 'POST',
    body: JSON.stringify({ groupKey }),
  });
}
