import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Play, Square } from 'lucide-react';
import { useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import BenchmarkLaunch from '../components/BenchmarkLaunch';
import BenchmarkResults from '../components/BenchmarkResults';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import {
  ApiError,
  cancelBenchmarkRun,
  isUnauthorized,
  launchBenchmark,
  type LaunchBenchmarkInput,
} from '../lib/api';
import { formatCents, formatDateTime } from '../lib/format';
import { atLeast } from '../lib/permissions';
import {
  invalidateMeasurement,
  useBenchmark,
  useBenchmarkResults,
  useFactory,
  useScorers,
} from '../lib/queries';

export default function FactoryBenchmark() {
  const { uid, benchmarkUid } = useParams();
  const factory = useFactory(uid);
  const detail = useBenchmark(uid, benchmarkUid);
  const scorers = useScorers(uid);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [selectedRunUid, setSelectedRunUid] = useState<string>();

  const runs = detail.data?.runs ?? [];
  const activeRunUid = selectedRunUid ?? runs[0]?.uid;
  const activeRun = runs.find((run) => run.uid === activeRunUid);
  const results = useBenchmarkResults(uid, benchmarkUid, activeRunUid);

  const launch = useMutation({
    mutationFn: (input: LaunchBenchmarkInput) =>
      launchBenchmark(uid ?? '', benchmarkUid ?? '', input),
    onSuccess: (data) => {
      if (uid) {
        invalidateMeasurement(queryClient, uid);
        void queryClient.invalidateQueries({
          queryKey: ['factory', uid, 'benchmarks', benchmarkUid ?? ''],
        });
      }
      setSelectedRunUid(data.run.uid);
      toast('Benchmark launched');
    },
  });

  const cancel = useMutation({
    mutationFn: (runUid: string) => cancelBenchmarkRun(uid ?? '', benchmarkUid ?? '', runUid),
    onSuccess: () => {
      if (uid) {
        invalidateMeasurement(queryClient, uid);
        void queryClient.invalidateQueries({
          queryKey: ['factory', uid, 'benchmarks', benchmarkUid ?? ''],
        });
      }
      toast('Benchmark run cancelled');
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }
  if (detail.isError && isUnauthorized(detail.error)) {
    return <Navigate to="/login" replace />;
  }

  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'FACTORY_USER');
  const canCancelRun = detail.data?.capabilities?.cancelRun ?? false;
  const benchmark = detail.data?.benchmark;
  const tasks = detail.data?.tasks ?? [];
  const launchError = launch.error instanceof ApiError ? launch.error.message : null;
  const cancelError = cancel.error instanceof ApiError ? cancel.error.message : null;

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-6 sm:p-8">
        <Link
          to={`/factories/${uid}/benchmarks`}
          className="inline-flex items-center gap-1.5 text-sm text-[var(--muted)] hover:text-[var(--ink)]"
        >
          <ArrowLeft size={14} aria-hidden="true" /> Back to benchmarks
        </Link>

        {detail.isLoading && <Skeleton height={120} className="mt-4" />}
        {detail.isError && !isUnauthorized(detail.error) && (
          <p className="mt-4 text-sm text-[var(--danger)]">
            {detail.error instanceof ApiError
              ? detail.error.message
              : 'Could not load the benchmark.'}
          </p>
        )}

        {benchmark && (
          <div data-testid="benchmark-detail">
            <header className="mt-4">
              <h1 className="text-3xl font-semibold tracking-tight">{benchmark.name}</h1>
              <p className="mt-1 max-w-2xl text-sm text-[var(--muted)]">{benchmark.description}</p>
            </header>

            <section className="mt-6 rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
              <h2 className="text-sm font-semibold tracking-tight">Tasks</h2>
              {tasks.length === 0 ? (
                <p className="mt-3 text-sm text-[var(--muted)]">No tasks yet.</p>
              ) : (
                <ul className="mt-3 grid gap-2">
                  {tasks.map((task) => (
                    <li key={task.id}>
                      <details className="rounded-lg border border-[var(--hairline)] px-3 py-2">
                        <summary className="cursor-pointer text-sm font-medium">{task.name}</summary>
                        <p className="mt-2 text-sm text-[var(--muted)]">{task.prompt}</p>
                        {task.correctnessCriteria && (
                          <p className="mt-1 text-xs text-[var(--muted)]">
                            Criteria: {task.correctnessCriteria}
                          </p>
                        )}
                      </details>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {canEdit && (
              <section className="mt-6 rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                <h2 className="text-sm font-semibold tracking-tight">Launch</h2>
                <p className="mt-1 text-xs text-[var(--muted)]">
                  A trial is a real run. Live harnesses report unavailable in demo mode.
                </p>
                <div className="mt-3">
                  <BenchmarkLaunch
                    scorers={scorers.data?.scorers ?? []}
                    pending={launch.isPending}
                    error={launchError}
                    onLaunch={(input) => launch.mutate(input)}
                  />
                </div>
              </section>
            )}

            <section className="mt-6 rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
              <h2 className="text-sm font-semibold tracking-tight">Runs</h2>
              {cancelError && (
                <p role="alert" className="mt-2 text-sm text-[var(--danger)]">
                  {cancelError}
                </p>
              )}
              {runs.length === 0 ? (
                <p className="mt-3 text-sm text-[var(--muted)]">No benchmark runs yet.</p>
              ) : (
                <ul data-testid="benchmark-runs" className="mt-3 grid gap-2">
                  {runs.map((run) => (
                    <li
                      key={run.uid}
                      className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--hairline)] px-3 py-2 text-sm"
                    >
                      <Badge>{run.status}</Badge>
                      <span className="mono text-xs text-[var(--muted)]">
                        {run.startedAt ? formatDateTime(run.startedAt) : 'Not started'}
                      </span>
                      <span className="mono text-xs text-[var(--muted)]">
                        {formatCents(run.totalCostCents)} · {run.repetitions} repetitions
                      </span>
                      <span className="ml-auto flex items-center gap-2">
                        <Button
                          size="sm"
                          aria-pressed={run.uid === activeRunUid}
                          onClick={() => setSelectedRunUid(run.uid)}
                        >
                          <Play size={12} aria-hidden="true" /> View results
                        </Button>
                        {canCancelRun && (run.status === 'QUEUED' || run.status === 'RUNNING') && (
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={cancel.isPending}
                            onClick={() => cancel.mutate(run.uid)}
                          >
                            <Square size={12} aria-hidden="true" /> Cancel
                          </Button>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {activeRunUid && (
              <section className="mt-6">
                <h2 className="text-lg font-semibold tracking-tight">
                  Results{activeRun ? ` · ${activeRun.status}` : ''}
                </h2>
                {results.isLoading && <Skeleton height={160} className="mt-3" />}
                {results.isError && !isUnauthorized(results.error) && (
                  <p className="mt-3 text-sm text-[var(--danger)]">
                    {results.error instanceof ApiError
                      ? results.error.message
                      : 'Could not load results.'}
                  </p>
                )}
                {results.data && (
                  <div data-testid="benchmark-results" className="mt-3">
                    <BenchmarkResults results={results.data.results} />
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </main>
    </AppShell>
  );
}
