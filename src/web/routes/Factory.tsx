import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import { api, roleLabel, type Factory } from '../lib/api';

export default function FactoryPage() {
  const { uid } = useParams();
  const factory = useQuery({
    queryKey: ['factory', uid],
    queryFn: () => api<{ factory: Factory; role: string }>(`/api/app/factories/${uid}`),
    enabled: Boolean(uid),
  });

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-8">
        {factory.isLoading && (
          <p className="text-sm text-[var(--muted)]">Loading factory…</p>
        )}
        {factory.isError && (
          <p className="text-sm text-[var(--danger)]">Factory not found or unavailable.</p>
        )}
        {factory.data && (
          <>
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="mono text-xs uppercase tracking-[0.2em] text-[var(--muted)]">
                  Factory
                </p>
                <h1 className="mt-2 text-3xl font-semibold tracking-tight">
                  {factory.data.factory.name}
                </h1>
                <p className="mt-2 max-w-2xl text-sm text-[var(--muted)]">
                  {factory.data.factory.description}
                </p>
              </div>
              <span className="mono rounded-full border border-[var(--hairline)] bg-[var(--panel)] px-3 py-1 text-xs uppercase tracking-[0.12em] text-[var(--muted)]">
                {roleLabel(factory.data.role)}
              </span>
            </div>

            <section className="mt-8 grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                <p className="mono text-[10px] uppercase tracking-[0.2em] text-[var(--muted)]">
                  Alias
                </p>
                <p className="mono mt-2 text-sm">{factory.data.factory.alias}</p>
              </div>
              <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                <p className="mono text-[10px] uppercase tracking-[0.2em] text-[var(--muted)]">
                  Definition
                </p>
                <p className="mt-2 text-sm">{factory.data.factory.definitionMode}</p>
              </div>
              <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                <p className="mono text-[10px] uppercase tracking-[0.2em] text-[var(--muted)]">
                  Next
                </p>
                <p className="mt-2 text-sm text-[var(--muted)]">
                  Agents and work items arrive in Phase 2.
                </p>
              </div>
            </section>
          </>
        )}
      </main>
    </AppShell>
  );
}
