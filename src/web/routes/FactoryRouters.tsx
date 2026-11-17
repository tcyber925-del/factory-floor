import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Route as RouteIcon, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import ConfirmDialog from '../components/ConfirmDialog';
import RouterDialog from '../components/RouterDialog';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import EmptyState from '../components/ui/EmptyState';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { ApiError, api, isUnauthorized } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { invalidateFactory, useFactory, useFactoryResource } from '../lib/queries';
import type { RouterConfig } from '../lib/types';

function routingSummary(router: RouterConfig): string[] {
  const routing = router.routing;
  if (router.type === 'COMPLEXITY' && routing && !Array.isArray(routing)) {
    const map = routing as Record<string, string>;
    return [
      `easy → ${map.easy ?? '—'}`,
      `medium → ${map.medium ?? '—'}`,
      `hard → ${map.hard ?? '—'}`,
    ];
  }
  if (Array.isArray(routing)) {
    return (routing as { description?: string; model?: string }[]).map(
      (rule) => `${rule.description || 'Rule'} → ${rule.model ?? '—'}`,
    );
  }
  return [];
}

export default function FactoryRouters() {
  const { uid } = useParams();
  const factory = useFactory(uid);
  const routers = useFactoryResource<RouterConfig>(uid, 'routers');
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<RouterConfig | undefined>(undefined);
  const [pendingDelete, setPendingDelete] = useState<RouterConfig | null>(null);

  const remove = useMutation({
    mutationFn: (router: RouterConfig) =>
      api<{ ok: boolean }>(`/api/app/factories/${uid}/routers/${router.name}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      invalidateFactory(queryClient, uid!);
      setPendingDelete(null);
      toast('Router deleted');
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }

  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'EDITOR');
  const list = routers.data?.routers ?? [];

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-semibold tracking-tight">Routers</h1>
          {canEdit && list.length > 0 && (
            <Button
              variant="primary"
              onClick={() => {
                setEditing(undefined);
                setDialogOpen(true);
              }}
            >
              <Plus size={16} aria-hidden="true" /> Add router
            </Button>
          )}
        </div>

        {routers.isLoading && (
          <div className="mt-6 grid gap-3">
            <Skeleton height={96} />
            <Skeleton height={96} />
          </div>
        )}
        {routers.isError && !isUnauthorized(routers.error) && (
          <p className="mt-6 text-sm text-[var(--danger)]">
            {routers.error instanceof ApiError ? routers.error.message : 'Could not load routers.'}
          </p>
        )}

        {routers.data && list.length === 0 && (
          <div className="mt-6">
            <EmptyState
              icon={RouteIcon}
              title="No routers yet."
              description="Routers pick a model for each request."
              action={
                canEdit ? (
                  <Button
                    variant="primary"
                    onClick={() => {
                      setEditing(undefined);
                      setDialogOpen(true);
                    }}
                  >
                    <Plus size={16} aria-hidden="true" /> Add router
                  </Button>
                ) : undefined
              }
            />
          </div>
        )}

        {list.length > 0 && (
          <ul className="mt-6 grid gap-3 lg:grid-cols-2">
            {list.map((router) => (
              <li
                key={router.id}
                className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-medium">{router.name}</p>
                    {router.description && (
                      <p className="mt-1 text-sm text-[var(--muted)]">{router.description}</p>
                    )}
                  </div>
                  <Badge>{router.type === 'COMPLEXITY' ? 'Complexity' : 'Prompt'}</Badge>
                </div>
                <p className="mono mt-3 text-xs text-[var(--muted)]">
                  default → {router.defaultModel}
                </p>
                <ul className="mono mt-2 grid gap-1 text-xs text-[var(--muted)]">
                  {routingSummary(router).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                {canEdit && (
                  <div className="mt-4 flex gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setEditing(router);
                        setDialogOpen(true);
                      }}
                    >
                      Edit
                    </Button>
                    <Button variant="danger" size="sm" onClick={() => setPendingDelete(router)}>
                      <Trash2 size={14} aria-hidden="true" /> Delete
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        <RouterDialog
          uid={uid!}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          router={editing}
          routerNames={list.map((router) => router.name)}
        />
        <ConfirmDialog
          open={Boolean(pendingDelete)}
          onOpenChange={(open) => !open && setPendingDelete(null)}
          title="Delete router"
          description={`This permanently deletes the ${pendingDelete?.name ?? ''} router.`}
          confirmLabel="Delete router"
          tone="danger"
          pending={remove.isPending}
          onConfirm={() => pendingDelete && remove.mutate(pendingDelete)}
        />
      </main>
    </AppShell>
  );
}
