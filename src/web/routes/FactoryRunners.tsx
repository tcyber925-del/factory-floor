import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Cpu, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import ConfirmDialog from '../components/ConfirmDialog';
import RunnerDialog from '../components/RunnerDialog';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import EmptyState from '../components/ui/EmptyState';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { ApiError, api, isUnauthorized } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { invalidateFactory, useFactory, useFactoryResource } from '../lib/queries';
import type { Runner } from '../lib/types';

const AVAILABILITY: Record<string, string> = {
  linux: 'Available locally',
  macos: 'Not available on this machine — macOS execution is Phase 3+',
  windows: 'Not available on this machine — Windows execution is Phase 3+',
};

export default function FactoryRunners() {
  const { uid } = useParams();
  const factory = useFactory(uid);
  const runners = useFactoryResource<Runner>(uid, 'runners');
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Runner | undefined>(undefined);
  const [pendingDelete, setPendingDelete] = useState<Runner | null>(null);

  const remove = useMutation({
    mutationFn: (runner: Runner) =>
      api<{ ok: boolean }>(`/api/app/factories/${uid}/runners/${runner.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidateFactory(queryClient, uid!);
      setPendingDelete(null);
      toast('Runner deleted');
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }

  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'EDITOR');
  const list = runners.data?.runners ?? [];

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-semibold tracking-tight">Runners</h1>
          {canEdit && list.length > 0 && (
            <Button
              variant="primary"
              onClick={() => {
                setEditing(undefined);
                setDialogOpen(true);
              }}
            >
              <Plus size={16} aria-hidden="true" /> Add runner
            </Button>
          )}
        </div>

        {runners.isLoading && (
          <div className="mt-6 grid gap-3">
            <Skeleton height={120} />
            <Skeleton height={120} />
          </div>
        )}
        {runners.isError && !isUnauthorized(runners.error) && (
          <p className="mt-6 text-sm text-[var(--danger)]">
            {runners.error instanceof ApiError ? runners.error.message : 'Could not load runners.'}
          </p>
        )}

        {runners.data && list.length === 0 && (
          <div className="mt-6">
            <EmptyState
              icon={Cpu}
              title="No runners yet."
              description="Runners describe the machines that execute work."
              action={
                canEdit ? (
                  <Button
                    variant="primary"
                    onClick={() => {
                      setEditing(undefined);
                      setDialogOpen(true);
                    }}
                  >
                    <Plus size={16} aria-hidden="true" /> Add runner
                  </Button>
                ) : undefined
              }
            />
          </div>
        )}

        {list.length > 0 && (
          <ul className="mt-6 grid gap-3 lg:grid-cols-2">
            {list.map((runner) => (
              <li key={runner.id}>
                <article
                  aria-label={runner.name}
                  className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-medium">{runner.name}</p>
                      {runner.description && (
                        <p className="mt-1 text-sm text-[var(--muted)]">{runner.description}</p>
                      )}
                    </div>
                    <Badge>
                      {runner.os}/{runner.arch}
                    </Badge>
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-2 text-xs text-[var(--muted)]">
                    <div>
                      <dt className="mono uppercase tracking-[0.12em]">vCPUs</dt>
                      <dd>{runner.vcpus}</dd>
                    </div>
                    <div>
                      <dt className="mono uppercase tracking-[0.12em]">Memory</dt>
                      <dd>{runner.memoryGb} GB</dd>
                    </div>
                    <div>
                      <dt className="mono uppercase tracking-[0.12em]">
                        {runner.os === 'macos' ? 'macOS version' : 'Docker image'}
                      </dt>
                      <dd>
                        {runner.os === 'macos'
                          ? (runner.macosVersion ?? '—')
                          : (runner.dockerImage ?? '—')}
                      </dd>
                    </div>
                    <div>
                      <dt className="mono uppercase tracking-[0.12em]">Setup commands</dt>
                      <dd>{runner.setupCommands.length}</dd>
                    </div>
                  </dl>
                  <p className="mt-3 text-xs text-[var(--muted)]">{AVAILABILITY[runner.os]}</p>
                  {canEdit && (
                    <div className="mt-4 flex gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setEditing(runner);
                          setDialogOpen(true);
                        }}
                      >
                        Edit
                      </Button>
                      <Button variant="danger" size="sm" onClick={() => setPendingDelete(runner)}>
                        <Trash2 size={14} aria-hidden="true" /> Delete
                      </Button>
                    </div>
                  )}
                </article>
              </li>
            ))}
          </ul>
        )}

        <RunnerDialog
          uid={uid!}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          runner={editing}
        />
        <ConfirmDialog
          open={Boolean(pendingDelete)}
          onOpenChange={(open) => !open && setPendingDelete(null)}
          title="Delete runner"
          description={`This permanently deletes the ${pendingDelete?.name ?? ''} runner.`}
          confirmLabel="Delete runner"
          tone="danger"
          pending={remove.isPending}
          onConfirm={() => pendingDelete && remove.mutate(pendingDelete)}
        />
      </main>
    </AppShell>
  );
}
