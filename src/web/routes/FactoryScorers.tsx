import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Gauge, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import ScorerEditor from '../components/ScorerEditor';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import { Dialog, DialogContent } from '../components/ui/Dialog';
import EmptyState from '../components/ui/EmptyState';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { ApiError, createScorer, isUnauthorized, type ScorerInput } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { invalidateMeasurement, useFactory, useScorers } from '../lib/queries';

export default function FactoryScorers() {
  const { uid } = useParams();
  const factory = useFactory(uid);
  const scorers = useScorers(uid);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);

  const create = useMutation({
    mutationFn: (input: ScorerInput) => createScorer(uid ?? '', input),
    onSuccess: () => {
      if (uid) invalidateMeasurement(queryClient, uid);
      setOpen(false);
      toast('Scorer created');
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }

  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'FACTORY_USER');
  const list = scorers.data?.scorers ?? [];
  const error = create.error instanceof ApiError ? create.error.message : null;

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">Scorers</h1>
            <p className="mt-1 text-sm text-[var(--muted)]">
              A scorer grades a run against labels and stores a verdict with its reasoning.
            </p>
          </div>
          {canEdit && (
            <Button variant="primary" onClick={() => setOpen(true)}>
              <Plus size={16} aria-hidden="true" /> New scorer
            </Button>
          )}
        </div>

        {scorers.isLoading && (
          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            <Skeleton height={120} />
            <Skeleton height={120} />
          </div>
        )}
        {scorers.isError && !isUnauthorized(scorers.error) && (
          <p className="mt-6 text-sm text-[var(--danger)]">
            {scorers.error instanceof ApiError ? scorers.error.message : 'Could not load scorers.'}
          </p>
        )}
        {scorers.data && list.length === 0 && (
          <div className="mt-6">
            <EmptyState
              icon={Gauge}
              title="No scorers yet."
              description="Create a scorer to grade run evidence automatically or on demand."
              action={
                canEdit ? (
                  <Button variant="primary" onClick={() => setOpen(true)}>
                    <Plus size={16} aria-hidden="true" /> New scorer
                  </Button>
                ) : undefined
              }
            />
          </div>
        )}
        {list.length > 0 && (
          <ul data-testid="scorer-list" className="mt-6 grid gap-3 sm:grid-cols-2">
            {list.map((scorer) => (
              <li
                key={scorer.uid}
                data-testid={`scorer-${scorer.uid}`}
                className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to={`/factories/${uid}/scorers/${scorer.uid}`}
                    className="text-sm font-semibold tracking-tight hover:underline"
                  >
                    {scorer.name}
                  </Link>
                  {!scorer.enabled && <Badge>Disabled</Badge>}
                  {scorer.selfImprovement && <Badge>Self-improvement</Badge>}
                </div>
                <p className="mt-1 text-sm text-[var(--muted)]">{scorer.description}</p>
                <p className="mono mt-3 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                  passing {scorer.passingScore} · sampling {scorer.samplingRate}% ·{' '}
                  {scorer.labels.length} labels
                  {scorer.model ? ` · judge ${scorer.model}` : ''}
                </p>
                <ul className="mt-2 flex flex-wrap gap-1">
                  {scorer.labels.map((label) => (
                    <li key={label.value}>
                      <Badge>
                        {label.value} {label.score}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}

        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            title="New scorer"
            description="The demo judge is deterministic; a judge model is recorded but not called."
            width="max-w-2xl"
          >
            <ScorerEditor
              submitLabel="Create scorer"
              pending={create.isPending}
              error={error}
              onSubmit={(input) => create.mutate(input)}
            />
          </DialogContent>
        </Dialog>
      </main>
    </AppShell>
  );
}
