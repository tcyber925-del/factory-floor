import { useQuery, type QueryClient } from '@tanstack/react-query';
import { api, type FactoryWithRole } from './api';
import type { AccessMember, FactoryDetail } from './types';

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
