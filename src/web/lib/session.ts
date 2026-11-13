import { useQuery, type QueryClient } from '@tanstack/react-query';
import { api, isUnauthorized, type User } from './api';

/** The cache key that holds the signed-in identity. */
export const meQueryKey = ['me'];

/**
 * Drops every trace of the signed-in identity.
 *
 * The session is gone at this point, so the cached user and the cached factory
 * lists belong to a session that no longer exists and must not stay on screen.
 */
export function clearSession(queryClient: QueryClient): void {
  queryClient.setQueryData(meQueryKey, null);
  queryClient.removeQueries({ queryKey: ['factories'] });
  queryClient.removeQueries({ queryKey: ['factory'] });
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
