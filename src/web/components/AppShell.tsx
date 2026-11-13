import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, roleLabel, type User } from '../lib/api';
import DemoBanner from './DemoBanner';

export default function AppShell({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api<{ user: User }>('/api/app/me'),
  });
  const logout = useMutation({
    mutationFn: () => api<{ ok: boolean }>('/api/app/logout', { method: 'POST' }),
    onSuccess: () => {
      // The session is gone, so the cached identity is dropped and the cached
      // factory lists are removed: they belonged to the user who just left.
      queryClient.setQueryData(['me'], null);
      queryClient.removeQueries({ queryKey: ['factories'] });
      queryClient.removeQueries({ queryKey: ['factory'] });
    },
  });

  const user = me.data?.user;
  const role = user?.roles[0] ?? 'VIEWER';

  return (
    <div className="min-h-screen">
      <DemoBanner />
      <header className="flex h-14 items-center justify-between border-b border-[var(--hairline)] bg-[var(--panel)] px-6">
        <Link to="/" className="font-semibold tracking-tight">
          Factory
        </Link>
        <div className="flex items-center gap-3">
          {user && (
            <span className="hidden text-sm text-[var(--muted)] sm:inline">
              {user.name}
              <span className="mono ml-2 rounded-full border border-[var(--hairline)] px-2 py-0.5 text-[10px] uppercase tracking-[0.12em]">
                {roleLabel(role)}
              </span>
            </span>
          )}
          <button
            type="button"
            onClick={() => logout.mutate()}
            className="rounded-lg border border-[var(--hairline)] px-3 py-1.5 text-sm hover:bg-[var(--canvas)]"
          >
            Log out
          </button>
        </div>
      </header>
      {children}
    </div>
  );
}
