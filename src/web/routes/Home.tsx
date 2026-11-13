import { useQuery } from '@tanstack/react-query';
import { Link, Navigate } from 'react-router-dom';
import AppShell from '../components/AppShell';
import { api, isUnauthorized, roleLabel, type FactoryWithRole } from '../lib/api';

export default function Home() {
  const factories = useQuery({
    queryKey: ['factories'],
    queryFn: () => api<{ factories: FactoryWithRole[] }>('/api/app/factories'),
  });

  // A 401 means the session is gone: the user belongs on the login page, not
  // in front of a load error that would look like a server failure.
  if (factories.isError && isUnauthorized(factories.error)) {
    return <Navigate to="/login" replace />;
  }

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-8">
        <p className="mono text-xs uppercase tracking-[0.2em] text-[var(--muted)]">Overview</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Waiting on you</h1>
        <p className="mt-2 max-w-2xl text-sm text-[var(--muted)]">
          Questions, spec reviews, and pull requests that need a person. Phase 1 lays the
          foundation; attention items arrive with the orchestrator.
        </p>

        {factories.isLoading && (
          <p className="mt-8 text-sm text-[var(--muted)]">Loading factories…</p>
        )}
        {factories.isError && (
          <p className="mt-8 text-sm text-[var(--danger)]">Could not load factories.</p>
        )}
        {factories.data?.factories.length === 0 && (
          <p className="mt-8 text-sm text-[var(--muted)]">No factories yet.</p>
        )}

        {factories.data && factories.data.factories.length > 0 && (
          <section className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {factories.data.factories.map((factory) => (
              <Link
                key={factory.id}
                to={`/factories/${factory.uid}`}
                className="group rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5 hover:border-[var(--accent)]"
              >
                <div className="flex items-center justify-between">
                  <p className="mono text-[10px] uppercase tracking-[0.2em] text-[var(--muted)]">
                    Factory
                  </p>
                  <span className="mono rounded-full border border-[var(--hairline)] px-2 py-0.5 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                    {roleLabel(factory.role)}
                  </span>
                </div>
                <h2 className="mt-3 font-medium group-hover:text-[var(--accent)]">
                  {factory.name}
                </h2>
                <p className="mt-1 text-sm text-[var(--muted)]">{factory.description}</p>
              </Link>
            ))}
          </section>
        )}
      </main>
    </AppShell>
  );
}
