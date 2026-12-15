import { useQuery, type QueryClient } from '@tanstack/react-query';
import { api, isUnauthorized, type User } from './api';
import { appConfigQueryKey } from './config';

/** The cache key that holds the signed-in identity. */
export const meQueryKey = ['me'];

/**
 * Drops every trace of the signed-in identity.
 *
 * The session is gone at this point, so every cached domain projection belongs
 * to a session that no longer exists and must not stay on screen.
 *
 * Order matters: `me` is set to `null` first so the live `useSession` observer
 * is notified and the app falls back to signed out. Clearing the cache first
 * would destroy the `me` query under its observer and leave the shell rendering
 * stale, signed-in state.
 */
export function clearSession(queryClient: QueryClient): void {
  queryClient.setQueryData(meQueryKey, null);
  const preserved = new Set<unknown>([meQueryKey[0], appConfigQueryKey[0]]);
  queryClient.removeQueries({ predicate: (query) => !preserved.has(query.queryKey[0]) });
}

/**
 * The signed-in identity, and whether there is one.
 *
 * A failed session check means signed out, even when React Query still holds
 * the previous user as stale data: the session it described is no longer valid.
 */
export function useSession() {
  const query = useQuery({
    queryKey: meQueryKey,
    queryFn: () => api<{ user: User }>('/api/app/me'),
  });
  const unauthorized = query.isError && isUnauthorized(query.error);
  return {
    ...query,
    user: query.data?.user,
    signedIn: Boolean(query.data) && !unauthorized,
  };
}
