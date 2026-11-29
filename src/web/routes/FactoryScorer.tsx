import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import ConfirmDialog from '../components/ConfirmDialog';
import ScorerCard from '../components/ScorerCard';
import ScorerEditor from '../components/ScorerEditor';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import { Dialog, DialogContent } from '../components/ui/Dialog';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import {
  ApiError,
  deleteScorer,
  isUnauthorized,
  updateScorer,
  type ScorerInput,
} from '../lib/api';
import { formatDateTime, formatScore } from '../lib/format';
import { atLeast } from '../lib/permissions';
import {
  invalidateMeasurement,
  useFactory,
  useScorer,
  useScorerMetrics,
  useScorerResults,
} from '../lib/queries';

export default function FactoryScorer() {
  const { uid, scorerUid } = useParams();
  const factory = useFactory(uid);
  const scorer = useScorer(uid, scorerUid);
  const metrics = useScorerMetrics(uid, scorerUid);
  const results = useScorerResults(uid, scorerUid);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const update = useMutation({
    mutationFn: (input: Partial<ScorerInput>) =>
      updateScorer(uid ?? '', scorerUid ?? '', input),
    onSuccess: () => {
      if (uid && scorerUid) {
        void queryClient.invalidateQueries({ queryKey: ['factory', uid, 'scorers', scorerUid] });
        void queryClient.invalidateQueries({ queryKey: ['factory', uid, 'scorers'] });
      }
      setEditOpen(false);
      toast('Scorer saved');
    },
  });

  const remove = useMutation({
    mutationFn: () => deleteScorer(uid ?? '', scorerUid ?? ''),
    onSuccess: () => {
      if (uid) invalidateMeasurement(queryClient, uid);
      setDeleteOpen(false);
      toast('Scorer deleted');
      navigate(`/factories/${uid}/scorers`);
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }
  if (scorer.isError && isUnauthorized(scorer.error)) {
    return <Navigate to="/login" replace />;
  }

  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'FACTORY_USER');
  const data = scorer.data?.scorer;
  const stats = metrics.data?.metrics;
  const rows = results.data?.results ?? [];
  const updateError = update.error instanceof ApiError ? update.error.message : null;

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-6 sm:p-8">
        <Link
          to={`/factories/${uid}/scorers`}
          className="inline-flex items-center gap-1.5 text-sm text-[var(--muted)] hover:text-[var(--ink)]"
        >
          <ArrowLeft size={14} aria-hidden="true" /> Back to scorers
        </Link>

        {scorer.isLoading && <Skeleton height={120} className="mt-4" />}
        {scorer.isError && !isUnauthorized(scorer.error) && (
          <p className="mt-4 text-sm text-[var(--danger)]">
            {scorer.error instanceof ApiError ? scorer.error.message : 'Could not load the scorer.'}
          </p>
        )}

        {data && (
          <>
            <header className="mt-4 flex flex-wrap items-start justify-between gap-3">
              <div>
                <h1 className="text-3xl font-semibold tracking-tight">{data.name}</h1>
                <p className="mt-1 max-w-2xl text-sm text-[var(--muted)]">{data.description}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Badge>{data.enabled ? 'Enabled' : 'Disabled'}</Badge>
                  <Badge>Passing {data.passingScore}</Badge>
                  <Badge>Sampling {data.samplingRate}%</Badge>
                  {data.selfImprovement && <Badge>Self-improvement</Badge>}
                  {data.model && <Badge>Judge {data.model}</Badge>}
                  {data.sourcePath && <Badge>Definition</Badge>}
                </div>
              </div>
              {canEdit && !data.sourcePath && (
                <div className="flex gap-2">
                  <Button onClick={() => setEditOpen(true)}>
                    <Pencil size={14} aria-hidden="true" /> Edit
                  </Button>
                  <Button variant="danger" onClick={() => setDeleteOpen(true)}>
                    <Trash2 size={14} aria-hidden="true" /> Delete
                  </Button>
                </div>
              )}
            </header>

            <section className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                <p className="mono text-[10px] uppercase tracking-[0.18em] text-[var(--muted)]">
                  Results
                </p>
                <p data-testid="scorer-total" className="mt-2 text-2xl font-semibold">
                  {stats?.total ?? 0}
                </p>
              </div>
              <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                <p className="mono text-[10px] uppercase tracking-[0.18em] text-[var(--muted)]">
                  Passing
                </p>
                <p className="mt-2 text-2xl font-semibold">{stats?.passing ?? 0}</p>
              </div>
              <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                <p className="mono text-[10px] uppercase tracking-[0.18em] text-[var(--muted)]">
                  Median score
                </p>
                <p className="mt-2 text-2xl font-semibold">{formatScore(stats?.medianScore ?? null)}</p>
              </div>
              <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                <p className="mono text-[10px] uppercase tracking-[0.18em] text-[var(--muted)]">
                  Latest result
                </p>
                <p className="mt-2 text-sm font-medium">
                  {stats?.latestAt ? formatDateTime(stats.latestAt) : 'No data'}
                </p>
              </div>
            </section>

            {stats && (
              <section className="mt-6">
                <h2 className="text-lg font-semibold tracking-tight">Classification</h2>
                <div className="mt-3 sm:max-w-md">
                  <ScorerCard card={{ ...stats, name: data.name }} />
                </div>
              </section>
            )}

            <section className="mt-8">
              <h2 className="text-lg font-semibold tracking-tight">Results</h2>
              {results.isLoading && <Skeleton height={80} className="mt-3" />}
              {results.isError && !isUnauthorized(results.error) && (
                <p className="mt-3 text-sm text-[var(--danger)]">Could not load results.</p>
              )}
              {results.data && rows.length === 0 && (
                <p className="mt-3 text-sm text-[var(--muted)]">No results yet.</p>
              )}
              {rows.length > 0 && (
                <ul data-testid="scorer-results" className="mt-3 grid gap-2">
                  {rows.map((result) => (
                    <li
                      key={result.id}
                      data-testid={`scorer-result-${result.id}`}
                      className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-4"
                    >
                      <div className="flex flex-wrap items-center gap-2">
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
                        <span className="mono ml-auto text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                          {formatDateTime(result.createdAt)}
                        </span>
                      </div>
                      <p className="mt-2 text-sm">{result.reasoning}</p>
                      <p className="mono mt-1 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                        Run {result.runId.slice(0, 12)}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}

        {data && (
          <Dialog open={editOpen} onOpenChange={setEditOpen}>
            <DialogContent
              title={`Edit ${data.name}`}
              description="Saving replaces the scorer definition; existing results stay."
              width="max-w-2xl"
            >
              <ScorerEditor
                initial={data}
                submitLabel="Save scorer"
                pending={update.isPending}
                error={updateError}
                onSubmit={(input) => update.mutate(input)}
              />
            </DialogContent>
          </Dialog>
        )}

        <ConfirmDialog
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          title="Delete this scorer?"
          description="Its stored results are removed with it. This cannot be undone."
          confirmLabel="Delete scorer"
          tone="danger"
          pending={remove.isPending}
          onConfirm={() => remove.mutate()}
        />
      </main>
    </AppShell>
  );
}
