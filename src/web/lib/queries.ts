import { useQuery, type QueryClient } from '@tanstack/react-query';
import {
  api,
  getBenchmark,
  getBenchmarkResults,
  getBenchmarks,
  getMetrics,
  getScorer,
  getScorerMetrics,
  getScorerResults,
  getScorers,
  getSelfImprovement,
  type FactoryWithRole,
} from './api';
import type {
  AccessMember,
  AutomationScheduleSummary,
  AutomationSummary,
  FactoryDetail,
  WebhookDeliverySummary,
  WebhookEndpointSummary,
} from './types';

export const qk = {
  me: ['me'] as const,
  factories: ['factories'] as const,
  factory: (uid: string) => ['factory', uid] as const,
  resource: (uid: string, resource: string) => ['factory', uid, resource] as const,
  workItems: (factory?: string) => ['work-items', factory ?? 'all'] as const,
  workItem: (uid: string) => ['work-item', uid] as const,
  messages: (uid: string) => ['work-item', uid, 'messages'] as const,
  run: (uid: string) => ['run', uid] as const,
  attention: (status?: string) => ['attention', status ?? 'all'] as const,
  automations: (uid: string) => ['factory', uid, 'automations'] as const,
  automation: (uid: string, automationUid: string) =>
    ['factory', uid, 'automations', automationUid] as const,
  webhooks: (uid: string) => ['factory', uid, 'webhooks'] as const,
  webhook: (uid: string, webhookUid: string) => ['factory', uid, 'webhooks', webhookUid] as const,
  deliveries: (uid: string, webhookUid: string) =>
    ['factory', uid, 'webhooks', webhookUid, 'deliveries'] as const,
  metrics: (uid: string, from?: string, to?: string) =>
    ['factory', uid, 'metrics', from ?? 'default', to ?? 'default'] as const,
  scorers: (uid: string) => ['factory', uid, 'scorers'] as const,
  scorer: (uid: string, scorerUid: string) => ['factory', uid, 'scorers', scorerUid] as const,
  scorerResults: (uid: string, scorerUid: string) =>
    ['factory', uid, 'scorers', scorerUid, 'results'] as const,
  scorerMetrics: (uid: string, scorerUid: string) =>
    ['factory', uid, 'scorers', scorerUid, 'metrics'] as const,
  benchmarks: (uid: string) => ['factory', uid, 'benchmarks'] as const,
  benchmark: (uid: string, benchmarkUid: string) =>
    ['factory', uid, 'benchmarks', benchmarkUid] as const,
  benchmarkResults: (uid: string, benchmarkUid: string, runUid: string) =>
    ['factory', uid, 'benchmarks', benchmarkUid, 'runs', runUid, 'results'] as const,
  selfImprovement: (uid: string) => ['factory', uid, 'self-improvement'] as const,
  runScorerResults: (uid: string, runId: string) =>
    ['factory', uid, 'runs', runId, 'scorer-results'] as const,
};

export function useFactories() {
  return useQuery({
    queryKey: qk.factories,
    queryFn: () => api<{ factories: FactoryWithRole[] }>('/api/app/factories'),
  });
}

export function useFactory(uid: string | undefined) {
  return useQuery({
    queryKey: qk.factory(uid ?? ''),
    queryFn: () => api<{ factory: FactoryDetail; role: string }>(`/api/app/factories/${uid}`),
    enabled: Boolean(uid),
  });
}

/**
 * One hook for every factory-scoped list. The response envelope is
 * `{ [resource]: T[] }`; the caller names it exactly once.
 */
export function useFactoryResource<T>(uid: string | undefined, resource: string) {
  return useQuery({
    queryKey: qk.resource(uid ?? '', resource),
    queryFn: () => api<Record<string, T[]>>(`/api/app/factories/${uid}/${resource}`),
    enabled: Boolean(uid),
  });
}

/**
 * The effective access list. It shares the `resource` key shape so a mutation
 * can invalidate it with `qk.resource(uid, 'access')` like any other list.
 */
export function useFactoryAccess(uid: string | undefined) {
  return useQuery({
    queryKey: qk.resource(uid ?? '', 'access'),
    queryFn: () => api<{ members: AccessMember[] }>(`/api/app/factories/${uid}/access`),
    enabled: Boolean(uid),
  });
}

/** Refresh every projection of one factory after a configuration mutation. */
export function invalidateFactory(queryClient: QueryClient, uid: string): void {
  void queryClient.invalidateQueries({ queryKey: qk.factory(uid) });
  void queryClient.invalidateQueries({ queryKey: ['factories'] });
  void queryClient.invalidateQueries({ queryKey: ['work-items'] });
}

/** Intake lists use their own envelope keys, so they do not fit `useFactoryResource`. */
export function useAutomations(uid: string | undefined) {
  return useQuery({
    queryKey: qk.automations(uid ?? ''),
    queryFn: () => api<{ automations: AutomationSummary[] }>(`/api/app/factories/${uid}/automations`),
    enabled: Boolean(uid),
  });
}

export function useAutomation(uid: string | undefined, automationUid: string | undefined) {
  return useQuery({
    queryKey: qk.automation(uid ?? '', automationUid ?? ''),
    queryFn: () =>
      api<{ automation: AutomationSummary; schedule: AutomationScheduleSummary | null }>(
        `/api/app/factories/${uid}/automations/${automationUid}`,
      ),
    enabled: Boolean(uid && automationUid),
  });
}

export function useWebhooks(uid: string | undefined) {
  return useQuery({
    queryKey: qk.webhooks(uid ?? ''),
    queryFn: () => api<{ endpoints: WebhookEndpointSummary[] }>(`/api/app/factories/${uid}/webhooks`),
    enabled: Boolean(uid),
  });
}

export function useWebhook(uid: string | undefined, webhookUid: string | undefined) {
  return useQuery({
    queryKey: qk.webhook(uid ?? '', webhookUid ?? ''),
    queryFn: () =>
      api<{ endpoint: WebhookEndpointSummary }>(
        `/api/app/factories/${uid}/webhooks/${webhookUid}`,
      ),
    enabled: Boolean(uid && webhookUid),
  });
}

export function useDeliveries(uid: string | undefined, webhookUid: string | undefined) {
  return useQuery({
    queryKey: qk.deliveries(uid ?? '', webhookUid ?? ''),
    queryFn: () =>
      api<{ deliveries: WebhookDeliverySummary[] }>(
        `/api/app/factories/${uid}/webhooks/${webhookUid}/deliveries`,
      ),
    enabled: Boolean(uid && webhookUid),
  });
}

/** Refresh the intake projections of one factory after a mutation. */
export function invalidateIntake(queryClient: QueryClient, uid: string): void {
  void queryClient.invalidateQueries({ queryKey: ['factory', uid, 'automations'] });
  void queryClient.invalidateQueries({ queryKey: ['factory', uid, 'webhooks'] });
}

/** Refresh the measurement projections after a scorer, benchmark, or proposal mutation. */
export function invalidateMeasurement(queryClient: QueryClient, uid: string): void {
  // Prefix keys so every cached date range and detail view refreshes too.
  void queryClient.invalidateQueries({ queryKey: ['factory', uid, 'metrics'] });
  void queryClient.invalidateQueries({ queryKey: ['factory', uid, 'scorers'] });
  void queryClient.invalidateQueries({ queryKey: ['factory', uid, 'benchmarks'] });
  void queryClient.invalidateQueries({ queryKey: ['factory', uid, 'self-improvement'] });
}

export function useMetrics(
  uid: string | undefined,
  range: { from?: string; to?: string } = {},
) {
  return useQuery({
    queryKey: qk.metrics(uid ?? '', range.from, range.to),
    queryFn: () => getMetrics(uid ?? '', range),
    enabled: Boolean(uid),
  });
}

export function useScorers(uid: string | undefined) {
  return useQuery({
    queryKey: qk.scorers(uid ?? ''),
    queryFn: () => getScorers(uid ?? ''),
    enabled: Boolean(uid),
  });
}

export function useScorer(uid: string | undefined, scorerUid: string | undefined) {
  return useQuery({
    queryKey: qk.scorer(uid ?? '', scorerUid ?? ''),
    queryFn: () => getScorer(uid ?? '', scorerUid ?? ''),
    enabled: Boolean(uid && scorerUid),
  });
}

export function useScorerResults(uid: string | undefined, scorerUid: string | undefined) {
  return useQuery({
    queryKey: qk.scorerResults(uid ?? '', scorerUid ?? ''),
    queryFn: () => getScorerResults(uid ?? '', scorerUid ?? '', 200),
    enabled: Boolean(uid && scorerUid),
  });
}

export function useScorerMetrics(uid: string | undefined, scorerUid: string | undefined) {
  return useQuery({
    queryKey: qk.scorerMetrics(uid ?? '', scorerUid ?? ''),
    queryFn: () => getScorerMetrics(uid ?? '', scorerUid ?? ''),
    enabled: Boolean(uid && scorerUid),
  });
}

export function useBenchmarks(uid: string | undefined) {
  return useQuery({
    queryKey: qk.benchmarks(uid ?? ''),
    queryFn: () => getBenchmarks(uid ?? ''),
    enabled: Boolean(uid),
  });
}

export function useBenchmark(uid: string | undefined, benchmarkUid: string | undefined) {
  return useQuery({
    queryKey: qk.benchmark(uid ?? '', benchmarkUid ?? ''),
    queryFn: () => getBenchmark(uid ?? '', benchmarkUid ?? ''),
    enabled: Boolean(uid && benchmarkUid),
  });
}

export function useBenchmarkResults(
  uid: string | undefined,
  benchmarkUid: string | undefined,
  runUid: string | undefined,
) {
  return useQuery({
    queryKey: qk.benchmarkResults(uid ?? '', benchmarkUid ?? '', runUid ?? ''),
    queryFn: () => getBenchmarkResults(uid ?? '', benchmarkUid ?? '', runUid ?? ''),
    enabled: Boolean(uid && benchmarkUid && runUid),
  });
}

export function useSelfImprovement(uid: string | undefined) {
  return useQuery({
    queryKey: qk.selfImprovement(uid ?? ''),
    queryFn: () => getSelfImprovement(uid ?? ''),
    enabled: Boolean(uid),
  });
}

/**
 * Scorer verdicts for one run. There is no run-scoped results endpoint, so this
 * pages each scorer's results until the run's verdict is found or the history
 * is exhausted. A fixed newest-N read would miss older runs.
 */
export function useRunScorerResults(
  uid: string | undefined,
  runId: string | undefined,
) {
  return useQuery({
    queryKey: qk.runScorerResults(uid ?? '', runId ?? ''),
    queryFn: async () => {
      const { scorers } = await getScorers(uid ?? '');
      const entries = await Promise.all(
        scorers.map(async (scorer) => ({
          scorer,
          results: await findRunResults(uid ?? '', scorer.uid, runId ?? ''),
        })),
      );
      return entries.filter((entry) => entry.results.length > 0);
    },
    enabled: Boolean(uid && runId),
  });
}

const RUN_RESULT_PAGE_SIZE = 200;

async function findRunResults(uid: string, scorerUid: string, runId: string) {
  let offset = 0;
  for (;;) {
    const page = await getScorerResults(uid, scorerUid, RUN_RESULT_PAGE_SIZE, offset);
    const matches = page.results.filter((result) => result.runId === runId);
    offset += page.results.length;
    if (matches.length > 0 || offset >= page.total || page.results.length === 0) {
      return matches;
    }
  }
}
