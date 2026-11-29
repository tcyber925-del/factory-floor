import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Lightbulb, Plus } from 'lucide-react';
import { Link, Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import ProposalList from '../components/ProposalList';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import EmptyState from '../components/ui/EmptyState';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { ApiError, createProposal, isUnauthorized } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { invalidateMeasurement, useFactory, useSelfImprovement } from '../lib/queries';

export default function FactorySelfImprovement() {
  const { uid } = useParams();
  const factory = useFactory(uid);
  const data = useSelfImprovement(uid);
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const create = useMutation({
    mutationFn: (groupKey: string) => createProposal(uid ?? '', groupKey),
    onSuccess: () => {
      if (uid) invalidateMeasurement(queryClient, uid);
      toast('Proposal created');
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }
  if (data.isError && isUnauthorized(data.error)) {
    return <Navigate to="/login" replace />;
  }

  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'FACTORY_USER');
  const proposals = data.data?.proposals ?? [];
  const groups = data.data?.groups ?? [];
  const error = create.error instanceof ApiError ? create.error.message : null;

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-6 sm:p-8">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Self-improvement</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Repeated scorer failures become a proposal, and a proposal is a pull request a human
            reviews. Nothing is adopted automatically.
          </p>
        </div>

        {data.isLoading && (
          <div className="mt-6 grid gap-3">
            <Skeleton height={96} />
            <Skeleton height={96} />
          </div>
        )}
        {data.isError && !isUnauthorized(data.error) && (
          <p className="mt-6 text-sm text-[var(--danger)]">
            {data.error instanceof ApiError
              ? data.error.message
              : 'Could not load self-improvement data.'}
          </p>
        )}

        {data.data && (
          <>
            <section className="mt-6">
              <h2 className="text-lg font-semibold tracking-tight">Proposals</h2>
              <div className="mt-3">
                {proposals.length === 0 ? (
                  <EmptyState
                    icon={Lightbulb}
                    title="No proposals yet."
                    description="A repeated failure pattern above the threshold becomes a reviewable proposal."
                  />
                ) : (
                  <ProposalList proposals={proposals} />
                )}
              </div>
            </section>

            <section className="mt-8">
              <h2 className="text-lg font-semibold tracking-tight">Failure groups</h2>
              <p className="mt-1 text-xs text-[var(--muted)]">
                A group becomes eligible at {data.data.threshold} repeated failures.
              </p>
              {error && (
                <p role="alert" className="mt-2 text-sm text-[var(--danger)]">
                  {error}
                </p>
              )}
              {groups.length === 0 ? (
                <p className="mt-3 text-sm text-[var(--muted)]">No repeated failures.</p>
              ) : (
                <ul data-testid="failure-groups" className="mt-3 grid gap-2">
                  {groups.map((group) => (
                    <li
                      key={group.groupKey}
                      data-testid={`failure-group-${group.groupKey}`}
                      className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-4 text-sm"
                    >
                      <Badge>{group.count} / {group.threshold}</Badge>
                      <Link
                        to={`/factories/${uid}/scorers/${group.scorerUid}`}
                        className="font-medium hover:underline"
                      >
                        {group.scorerName}
                      </Link>
                      <span className="text-[var(--muted)]">{group.agentName ?? 'Unknown agent'}</span>
                      <span className="text-[var(--muted)]">{group.pattern}</span>
                      <span className="ml-auto">
                        {group.proposedUid ? (
                          <Badge>Proposal open</Badge>
                        ) : group.eligible && canEdit ? (
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={create.isPending}
                            onClick={() => create.mutate(group.groupKey)}
                          >
                            <Plus size={12} aria-hidden="true" /> Create proposal
                          </Button>
                        ) : (
                          <Badge>{group.eligible ? 'Eligible' : 'Below threshold'}</Badge>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </main>
    </AppShell>
  );
}
