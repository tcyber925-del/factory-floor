import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link2, Plus } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import ConfirmDialog from '../components/ConfirmDialog';
import IntegrationDialog, { providerLabel } from '../components/IntegrationDialog';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import EmptyState from '../components/ui/EmptyState';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { ApiError, api, isUnauthorized } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { invalidateFactory, useFactory, useFactoryResource } from '../lib/queries';
import type { Integration, Provider } from '../lib/types';

const STATUS_LABELS: Record<Integration['status'], string> = {
  NOT_CONNECTED: 'Not connected',
  SIMULATED: 'Demo connection',
  CONNECTED: 'Connected',
  ERROR: 'Error',
};

export default function FactoryIntegrations() {
  const { uid } = useParams();
  const factory = useFactory(uid);
  const integrations = useFactoryResource<Integration>(uid, 'integrations');
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [pendingDisconnect, setPendingDisconnect] = useState<Integration | null>(null);

  const disconnect = useMutation({
    mutationFn: (integration: Integration) =>
      api<{ ok: boolean }>(`/api/app/factories/${uid}/integrations/${integration.id}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      invalidateFactory(queryClient, uid!);
      setPendingDisconnect(null);
      toast('Integration disconnected');
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }

  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'EDITOR');
  const list = integrations.data?.integrations ?? [];
  const connectedProviders = list.map((entry) => entry.provider) as Provider[];

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-semibold tracking-tight">Integrations</h1>
          {canEdit && (
            <Button variant="primary" onClick={() => setDialogOpen(true)}>
              <Plus size={16} aria-hidden="true" /> Connect integration
            </Button>
          )}
        </div>

        {integrations.isLoading && (
          <div className="mt-6 grid gap-3">
            <Skeleton height={104} />
            <Skeleton height={104} />
          </div>
        )}
        {integrations.isError && !isUnauthorized(integrations.error) && (
          <p className="mt-6 text-sm text-[var(--danger)]">
            {integrations.error instanceof ApiError
              ? integrations.error.message
              : 'Could not load integrations.'}
          </p>
        )}

        {integrations.data && list.length === 0 && (
          <div className="mt-6">
            <EmptyState
              icon={Link2}
              title="No integrations connected."
              description="Connect a provider to let agents reach its services."
              action={
                canEdit ? (
                  <Button variant="primary" onClick={() => setDialogOpen(true)}>
                    <Plus size={16} aria-hidden="true" /> Connect integration
                  </Button>
                ) : undefined
              }
            />
          </div>
        )}

        {list.length > 0 && (
          <ul className="mt-6 grid gap-3 lg:grid-cols-2">
            {list.map((integration) => {
              const label = providerLabel(integration.provider as Provider);
              const scopes = Array.isArray(integration.permissions?.scopes)
                ? (integration.permissions.scopes as unknown[])
                : [];
              return (
                <li key={integration.id}>
                  <article
                    aria-label={label}
                    className="h-full rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <p className="font-medium">{label}</p>
                      <Badge>{STATUS_LABELS[integration.status]}</Badge>
                    </div>
                    <p className="mt-1 text-sm text-[var(--muted)]">
                      {integration.account ?? 'No account set'}
                    </p>
                    {scopes.length > 0 && (
                      <p className="mono mt-2 text-xs text-[var(--muted)]">{scopes.join(', ')}</p>
                    )}
                    {canEdit && (
                      <div className="mt-4">
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => setPendingDisconnect(integration)}
                        >
                          Disconnect {label}
                        </Button>
                      </div>
                    )}
                  </article>
                </li>
              );
            })}
          </ul>
        )}

        <IntegrationDialog
          uid={uid!}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          connected={connectedProviders}
        />
        <ConfirmDialog
          open={Boolean(pendingDisconnect)}
          onOpenChange={(open) => !open && setPendingDisconnect(null)}
          title="Disconnect integration"
          description={`This disconnects ${pendingDisconnect ? providerLabel(pendingDisconnect.provider as Provider) : ''}.`}
          confirmLabel="Disconnect"
          tone="danger"
          pending={disconnect.isPending}
          onConfirm={() => pendingDisconnect && disconnect.mutate(pendingDisconnect)}
        />
      </main>
    </AppShell>
  );
}
