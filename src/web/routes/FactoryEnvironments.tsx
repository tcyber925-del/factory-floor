import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Layers, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import ConfirmDialog from '../components/ConfirmDialog';
import EnvironmentDialog from '../components/EnvironmentDialog';
import Button from '../components/ui/Button';
import EmptyState from '../components/ui/EmptyState';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { ApiError, api, isUnauthorized } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { invalidateFactory, useFactory, useFactoryResource } from '../lib/queries';
import type { Environment, Repository } from '../lib/types';

export default function FactoryEnvironments() {
  const { uid } = useParams();
  const factory = useFactory(uid);
  const environments = useFactoryResource<Environment>(uid, 'environments');
  const repositories = useFactoryResource<Repository>(uid, 'repositories');
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Environment | undefined>(undefined);
  const [pendingDelete, setPendingDelete] = useState<Environment | null>(null);

  const remove = useMutation({
    mutationFn: (environment: Environment) =>
      api<{ ok: boolean }>(`/api/app/factories/${uid}/environments/${environment.id}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      invalidateFactory(queryClient, uid!);
      setPendingDelete(null);
      toast('Environment deleted');
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }

  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'EDITOR');
  const list = environments.data?.environments ?? [];

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-semibold tracking-tight">Environments</h1>
          {canEdit && list.length > 0 && (
            <Button
              variant="primary"
              onClick={() => {
                setEditing(undefined);
                setDialogOpen(true);
              }}
            >
              <Plus size={16} aria-hidden="true" /> Add environment
            </Button>
          )}
        </div>

        {environments.isLoading && (
          <div className="mt-6 grid gap-3">
            <Skeleton height={120} />
            <Skeleton height={120} />
          </div>
        )}
        {environments.isError && !isUnauthorized(environments.error) && (
          <p className="mt-6 text-sm text-[var(--danger)]">
            {environments.error instanceof ApiError
              ? environments.error.message
              : 'Could not load environments.'}
          </p>
        )}

        {environments.data && list.length === 0 && (
          <div className="mt-6">
            <EmptyState
              icon={Layers}
              title="No environments yet."
              description="Environments describe the container an agent runs in."
              action={
                canEdit ? (
                  <Button
                    variant="primary"
                    onClick={() => {
                      setEditing(undefined);
                      setDialogOpen(true);
                    }}
                  >
                    <Plus size={16} aria-hidden="true" /> Add environment
                  </Button>
                ) : undefined
              }
            />
          </div>
        )}

        {list.length > 0 && (
          <ul className="mt-6 grid gap-3 lg:grid-cols-2">
            {list.map((environment) => (
              <li
                key={environment.id}
                className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5"
              >
                <p className="font-medium">{environment.name}</p>
                {environment.description && (
                  <p className="mt-1 text-sm text-[var(--muted)]">{environment.description}</p>
                )}
                <dl className="mt-3 grid grid-cols-2 gap-2 text-xs text-[var(--muted)]">
                  <div>
                    <dt className="mono uppercase tracking-[0.12em]">Image</dt>
                    <dd className="mono">{environment.image ?? '—'}</dd>
                  </div>
                  <div>
                    <dt className="mono uppercase tracking-[0.12em]">Repositories</dt>
                    <dd>{environment.repositories.length}</dd>
                  </div>
                  <div>
                    <dt className="mono uppercase tracking-[0.12em]">Setup commands</dt>
                    <dd>{environment.setupCommands.length}</dd>
                  </div>
                </dl>
                {Object.keys(environment.envVars).length > 0 && (
                  <div className="mt-3">
                    <p className="mono text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                      Non-secret environment variables
                    </p>
                    <ul className="mono mt-1 grid gap-1 text-xs text-[var(--muted)]">
                      {Object.entries(environment.envVars).map(([key, value]) => (
                        <li key={key}>
                          {key}={value}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {canEdit && (
                  <div className="mt-4 flex gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setEditing(environment);
                        setDialogOpen(true);
                      }}
                    >
                      Edit
                    </Button>
                    <Button variant="danger" size="sm" onClick={() => setPendingDelete(environment)}>
                      <Trash2 size={14} aria-hidden="true" /> Delete
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        <EnvironmentDialog
          uid={uid!}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          environment={editing}
          repositories={repositories.data?.repositories ?? []}
        />
        <ConfirmDialog
          open={Boolean(pendingDelete)}
          onOpenChange={(open) => !open && setPendingDelete(null)}
          title="Delete environment"
          description={`This permanently deletes the ${pendingDelete?.name ?? ''} environment.`}
          confirmLabel="Delete environment"
          tone="danger"
          pending={remove.isPending}
          onConfirm={() => pendingDelete && remove.mutate(pendingDelete)}
        />
      </main>
    </AppShell>
  );
}
