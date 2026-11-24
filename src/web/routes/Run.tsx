import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { Link, Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import ArtifactView from '../components/ArtifactView';
import RunStatusPill from '../components/RunStatusPill';
import RunTimeline from '../components/RunTimeline';
import Badge from '../components/ui/Badge';
import Skeleton from '../components/ui/Skeleton';
import { ApiError, api, isUnauthorized } from '../lib/api';
import { useFactoryEvents } from '../lib/events';
import { titleCase } from '../lib/format';
import { qk } from '../lib/queries';
import type { Artifact, Run, RunEvent } from '../lib/types';

interface RunResponse {
  run: Run;
  factoryUid: string | null;
  workItemUid: string | null;
  events: RunEvent[];
  artifacts: Artifact[];
}

export default function RunPage() {
  const { uid } = useParams<{ uid: string }>();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: qk.run(uid ?? ''),
    queryFn: () => api<RunResponse>(`/api/app/runs/${uid}`),
    enabled: Boolean(uid),
  });

  const { live } = useFactoryEvents(query.data?.factoryUid ?? undefined, (event) => {
      if (!event.type.startsWith('run.')) return;
      void queryClient.invalidateQueries({ queryKey: qk.run(uid ?? '') });
    },
  );

  if (query.isError && isUnauthorized(query.error)) {
    return <Navigate to="/login" replace />;
  }

  if (query.isLoading) {
    return (
      <AppShell>
        <main className="mx-auto max-w-5xl p-6 sm:p-8">
          <Skeleton height={36} />
          <div className="mt-4 grid gap-3">
            <Skeleton height={96} />
            <Skeleton height={160} />
          </div>
        </main>
      </AppShell>
    );
  }

  if (query.isError || !query.data) {
    return (
      <AppShell>
        <main className="mx-auto max-w-5xl p-6 sm:p-8">
          <p className="text-sm text-[var(--danger)]">
            {query.error instanceof ApiError && query.error.status === 404
              ? 'Run not found.'
              : 'Could not load this run.'}
          </p>
        </main>
      </AppShell>
    );
  }

  const { run, events, artifacts, workItemUid } = query.data;

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-6 sm:p-8">
        <Link
          to={`/work-items/${workItemUid ?? run.workItemId}`}
          className="inline-flex items-center gap-1.5 text-sm text-[var(--muted)] hover:text-[var(--ink)]"
        >
          <ArrowLeft size={14} aria-hidden="true" /> Back to work item
        </Link>

        <header className="mt-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="text-2xl font-semibold tracking-tight">{run.title}</h1>
              <p className="mono mt-1 text-[11px] uppercase tracking-[0.12em] text-[var(--muted)]">
                Run {run.uid.slice(0, 8)}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="mono inline-flex items-center gap-1.5 rounded-full border border-[var(--hairline)] bg-[var(--panel)] px-2.5 py-1 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                <span
                  aria-hidden="true"
                  className={`live-dot h-1.5 w-1.5 rounded-full ${live ? 'bg-[var(--success)]' : 'bg-[var(--muted)]'}`}
                />
                {live ? 'Live' : 'Reconnecting…'}
              </span>
              <RunStatusPill status={run.status} />
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Badge>Stage: {titleCase(run.stage)}</Badge>
            {/* The harness label is how a reader knows this is simulated work. */}
            <span
              data-testid="run-harness"
              className="mono inline-flex items-center rounded-full border border-[var(--hairline)] bg-[var(--canvas)] px-2 py-0.5 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]"
            >
              Harness: {run.harness}
            </span>
            {run.branch && <Badge>Branch: {run.branch}</Badge>}
            {run.commitSha && <Badge>Commit: {run.commitSha.slice(0, 8)}</Badge>}
          </div>
        </header>

        <section className="mt-6 rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
          <h2 className="text-lg font-semibold tracking-tight">Run timeline</h2>
          <div className="mt-3">
            {events.length === 0 ? (
              <p className="text-sm text-[var(--muted)]">No events recorded yet.</p>
            ) : (
              <RunTimeline events={events} />
            )}
          </div>
        </section>

        <section className="mt-6 rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
          <h2 className="text-lg font-semibold tracking-tight">Artifacts</h2>
          <div className="mt-3">
            <ArtifactView artifacts={artifacts} />
          </div>
        </section>
      </main>
    </AppShell>
  );
}
