import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import DemoBanner from '../components/DemoBanner';
import { api, ApiError, type User } from '../lib/api';
import { useAppConfig } from '../lib/config';
import { demoUsers } from '../lib/demo-users';
import { meQueryKey } from '../lib/session';

interface Credentials {
  email: string;
  password: string;
}

export default function Login() {
  const queryClient = useQueryClient();
  const config = useAppConfig();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const demoMode = config.data?.demoMode === true;
  const modeLabel =
    config.isPending || config.isError ? 'Sign in' : demoMode ? 'Local demo' : 'Factory Floor';
  const description = config.isError
    ? 'Sign-in options could not be loaded.'
    : config.isPending
      ? 'Checking the sign-in options for this deployment.'
      : demoMode
        ? 'Choose a demo account to test permissions. Password: '
        : 'Use your operator email and password.';

  const login = useMutation({
    mutationFn: (credentials: Credentials) =>
      api<{ user: User }>('/api/app/login', {
        method: 'POST',
        body: JSON.stringify(credentials),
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

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    login.mutate({ email, password });
  };

  return (
    <div className="min-h-screen">
      {/* The banner is fixed so its late appearance cannot move the centered card. */}
      <div className="fixed inset-x-0 top-0 z-20">
        <DemoBanner />
      </div>
      <main className="dot-grid grid min-h-screen place-items-center p-6">
        <section className="w-full max-w-lg rounded-2xl border border-[var(--hairline)] bg-[var(--panel)] p-8 shadow-sm">
          <p className="mono text-xs uppercase tracking-[0.2em] text-[var(--muted)]">
            {modeLabel}
          </p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight">Sign in to Factory</h1>
          <p className="mt-2 text-sm text-[var(--muted)]">
            {description}
            {demoMode && !config.isPending && !config.isError && (
              <span className="mono">factory</span>
            )}
          </p>

          {config.isError ? (
            <div className="mt-6 rounded-xl border border-[var(--hairline)] bg-[var(--canvas)] p-4">
              <p className="text-sm text-[var(--danger)]">Could not load sign-in options.</p>
              <button
                type="button"
                onClick={() => {
                  void config.refetch();
                }}
                disabled={config.isFetching}
                className="mt-3 rounded-xl border border-[var(--hairline)] px-4 py-2 text-sm font-medium disabled:opacity-60"
              >
                {config.isFetching ? 'Retrying…' : 'Retry'}
              </button>
            </div>
          ) : config.isPending ? (
            <p className="mt-6 text-sm text-[var(--muted)]">Loading sign-in options…</p>
          ) : demoMode ? (
            <div className="mt-6 grid gap-2">
              {demoUsers.map((user) => (
                <button
                  key={user.email}
                  type="button"
                  onClick={() => login.mutate({ email: user.email, password: 'factory' })}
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
          ) : (
            <form className="mt-6 grid gap-4" onSubmit={submit}>
              <label className="grid gap-1.5 text-sm">
                <span className="font-medium">Email</span>
                <input
                  type="email"
                  autoComplete="username"
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  className="rounded-xl border border-[var(--hairline)] bg-[var(--canvas)] px-4 py-2.5 outline-none focus:border-[var(--accent)]"
                />
              </label>
              <label className="grid gap-1.5 text-sm">
                <span className="font-medium">Password</span>
                <input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className="rounded-xl border border-[var(--hairline)] bg-[var(--canvas)] px-4 py-2.5 outline-none focus:border-[var(--accent)]"
                />
              </label>
              <button
                type="submit"
                disabled={login.isPending}
                className="rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-medium text-white disabled:opacity-60"
              >
                {login.isPending ? 'Signing in…' : 'Sign in'}
              </button>
            </form>
          )}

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
