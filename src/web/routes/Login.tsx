import { useMutation, useQueryClient } from '@tanstack/react-query';
import DemoBanner from '../components/DemoBanner';
import { api, ApiError, type User } from '../lib/api';
import { meQueryKey } from '../lib/session';

const demoUsers = [
  { name: 'Ada Lovelace', email: 'ada@acme.dev', role: 'Admin' },
  { name: 'Lin Chen', email: 'lin@acme.dev', role: 'Editor' },
  { name: 'Sam Rivera', email: 'sam@acme.dev', role: 'Factory user' },
  { name: 'Vic Owen', email: 'vic@acme.dev', role: 'Viewer' },
];

export default function Login() {
  const queryClient = useQueryClient();
  const login = useMutation({
    mutationFn: (email: string) =>
      api<{ user: User }>('/api/app/login', {
        method: 'POST',
        body: JSON.stringify({ email, password: 'factory' }),
      }),
    onSuccess: (data) => {
      // The cached factory lists belong to the previous user. They are removed
      // rather than invalidated, so the new list is fetched from scratch and
      // the old cards never appear under the new user's header.
      queryClient.removeQueries({ queryKey: ['factories'] });
      queryClient.removeQueries({ queryKey: ['factory'] });
      queryClient.setQueryData(meQueryKey, data);
    },
  });

  return (
    <div className="min-h-screen">
      <DemoBanner />
      <main className="dot-grid grid min-h-[calc(100vh_-_37px)] place-items-center p-6">
        <section className="w-full max-w-lg rounded-2xl border border-[var(--hairline)] bg-[var(--panel)] p-8 shadow-sm">
          <p className="mono text-xs uppercase tracking-[0.2em] text-[var(--muted)]">Local demo</p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight">Sign in to Factory</h1>
          <p className="mt-2 text-sm text-[var(--muted)]">
            Choose a demo account to test permissions. Password: <span className="mono">factory</span>
          </p>
          <div className="mt-6 grid gap-2">
            {demoUsers.map((user) => (
              <button
                key={user.email}
                type="button"
                onClick={() => login.mutate(user.email)}
                disabled={login.isPending}
                className="flex items-center justify-between rounded-xl border border-[var(--hairline)] px-4 py-3 text-left hover:bg-[var(--canvas)] disabled:opacity-60"
              >
                <span>
                  <span className="font-medium">{user.name}</span>
                  <span className="mono ml-2 text-xs text-[var(--muted)]">{user.email}</span>
                </span>
                <span className="mono text-xs text-[var(--muted)]">{user.role}</span>
              </button>
            ))}
          </div>
          {login.isError && (
            <p className="mt-4 text-sm text-[var(--danger)]">
              {login.error instanceof ApiError ? login.error.message : 'Login failed'}
            </p>
          )}
        </section>
      </main>
    </div>
  );
}
