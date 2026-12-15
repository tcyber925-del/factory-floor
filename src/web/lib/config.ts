import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export interface AppConfig {
  demoMode: boolean;
}

export const appConfigQueryKey = ['app-config'];

/** Public bootstrap values the login page needs before a session exists. */
export function useAppConfig() {
  return useQuery({
    queryKey: appConfigQueryKey,
    queryFn: () => api<AppConfig>('/api/app/config'),
    // The server's mode is fixed for the process lifetime.
    staleTime: Infinity,
  });
}
