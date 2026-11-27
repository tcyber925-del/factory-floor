import { useQuery, type QueryClient } from '@tanstack/react-query';
import { api, type FactoryWithRole } from './api';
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
