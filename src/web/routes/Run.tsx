import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Gauge } from 'lucide-react';
import { useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import ArtifactView from '../components/ArtifactView';
import RunStatusPill from '../components/RunStatusPill';
import RunTimeline from '../components/RunTimeline';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { ApiError, api, dispatchScorerOnRun, isUnauthorized } from '../lib/api';
import { useFactoryEvents } from '../lib/events';
import { formatScore, titleCase } from '../lib/format';
import { atLeast } from '../lib/permissions';
import { qk, useFactory, useRunScorerResults, useScorers } from '../lib/queries';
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

  const factoryUid = query.data?.factoryUid ?? undefined;
  const runId = query.data?.run.id;
  const factory = useFactory(factoryUid);
  const scorers = useScorers(factoryUid);
  const scorerResults = useRunScorerResults(factoryUid, runId);
  const { toast } = useToast();
  const [dispatchScorerId, setDispatchScorerId] = useState('');

  const dispatch = useMutation({
    mutationFn: (input: { scorerUid: string; runUid: string }) =>
      dispatchScorerOnRun(factoryUid ?? '', input.runUid, input.scorerUid),
    onSuccess: (_data, input) => {
      if (factoryUid) {
        void queryClient.invalidateQueries({
          queryKey: qk.runScorerResults(factoryUid, runId ?? ''),
        });
        void queryClient.invalidateQueries({
          queryKey: qk.scorerResults(factoryUid, input.scorerUid),
        });
        void queryClient.invalidateQueries({ queryKey: qk.scorerMetrics(factoryUid, input.scorerUid) });
        void queryClient.invalidateQueries({ queryKey: ['factory', factoryUid, 'metrics'] });
      }
      toast('Scorer dispatched');
    },
  });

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
  const canScore = atLeast(factory.data?.role ?? 'VIEWER', 'FACTORY_USER');
  const scorerList = scorers.data?.scorers ?? [];
  const chosenScorerId = dispatchScorerId || scorerList[0]?.uid || '';
  const dispatchError =
    dispatch.error instanceof ApiError ? dispatch.error.message : null;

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

        <section className="mt-6 rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
          <div className="flex items-center gap-2">
            <Gauge size={16} aria-hidden="true" />
            <h2 className="text-lg font-semibold tracking-tight">Scorer results</h2>
          </div>
          {scorerResults.isLoading && <Skeleton height={64} className="mt-3" />}
          {scorerResults.isError && !isUnauthorized(scorerResults.error) && (
            <p className="mt-3 text-sm text-[var(--danger)]">Could not load scorer results.</p>
          )}
          {scorerResults.data && scorerResults.data.length === 0 && (
            <p className="mt-3 text-sm text-[var(--muted)]">This run has not been scored.</p>
          )}
          {scorerResults.data && scorerResults.data.length > 0 && (
            <ul data-testid="run-scorer-results" className="mt-3 grid gap-2">
              {scorerResults.data.map((entry) =>
                entry.results.map((result) => (
                  <li
                    key={result.id}
                    className="rounded-lg border border-[var(--hairline)] p-3 text-sm"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge>{entry.scorer.name}</Badge>
                      <Badge>{result.classification}</Badge>
                      <span className="mono text-xs text-[var(--muted)]">
                        score {formatScore(result.score)}
                      </span>
                      <span
                        className={`mono text-[10px] uppercase tracking-[0.12em] ${
                          result.passing ? 'text-[var(--success)]' : 'text-[var(--danger)]'
                        }`}
                      >
                        {result.passing ? 'Passing' : 'Failing'}
                      </span>
                    </div>
                    <p className="mt-1.5 text-[var(--muted)]">{result.reasoning}</p>
                  </li>
                )),
              )}
            </ul>
          )}

          {canScore && scorerList.length > 0 && (
            <form
              className="mt-4 flex flex-wrap items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (chosenScorerId) {
                  dispatch.mutate({ scorerUid: chosenScorerId, runUid: run.uid });
                }
              }}
            >
              <label className="grid gap-1 text-xs text-[var(--muted)]">
                Score this run with
                <select
                  aria-label="Scorer to dispatch"
                  className="rounded-lg border border-[var(--hairline)] bg-[var(--panel)] px-2 py-1.5 text-sm text-[var(--ink)]"
                  value={chosenScorerId}
                  onChange={(event) => setDispatchScorerId(event.target.value)}
                >
                  {scorerList.map((scorer) => (
                    <option key={scorer.uid} value={scorer.uid}>
                      {scorer.name}
                    </option>
                  ))}
                </select>
              </label>
              <Button type="submit" size="sm" disabled={dispatch.isPending}>
                {dispatch.isPending ? 'Scoring…' : 'Score run'}
              </Button>
              {dispatchError && (
                <p role="alert" className="text-sm text-[var(--danger)]">
                  {dispatchError}
                </p>
              )}
            </form>
          )}
          {canScore && scorerList.length === 0 && (
            <p className="mt-3 text-sm text-[var(--muted)]">
              No scorers are defined for this factory yet.
            </p>
          )}
        </section>
      </main>
    </AppShell>
  );
}
