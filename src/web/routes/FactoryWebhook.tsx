import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import ConfirmDialog from '../components/ConfirmDialog';
import FactoryNav from '../components/FactoryNav';
import WebhookDetail from '../components/WebhookDetail';
import { authLabel } from '../components/WebhookList';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { ApiError, api, isUnauthorized } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { invalidateIntake, useDeliveries, useFactory, useWebhook } from '../lib/queries';
import type { WebhookEndpointSummary } from '../lib/types';

export default function FactoryWebhook() {
  const { uid, webhookUid } = useParams();
  const factory = useFactory(uid);
  const webhook = useWebhook(uid, webhookUid);
  const deliveries = useDeliveries(uid, webhookUid);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const toggleEnabled = useMutation({
    mutationFn: (enabled: boolean) =>
      api<{ endpoint: WebhookEndpointSummary }>(
        `/api/app/factories/${uid}/webhooks/${webhookUid}`,
        { method: 'PATCH', body: JSON.stringify({ enabled }) },
      ),
    onSuccess: (_data, enabled) => {
      void webhook.refetch();
      if (uid) invalidateIntake(queryClient, uid);
      toast(enabled ? 'Webhook enabled' : 'Webhook disabled');
    },
  });

  const remove = useMutation({
    mutationFn: () =>
      api<null>(`/api/app/factories/${uid}/webhooks/${webhookUid}`, { method: 'DELETE' }),
    onSuccess: () => {
      if (uid) invalidateIntake(queryClient, uid);
      toast('Webhook deleted');
      navigate(`/factories/${uid}/webhooks`);
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }
  if (webhook.isError && isUnauthorized(webhook.error)) {
    return <Navigate to="/login" replace />;
  }

  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'EDITOR');
  const endpoint = webhook.data?.endpoint;
  const mutationError = [toggleEnabled.error, remove.error].find(
    (error) => error instanceof ApiError,
  ) as ApiError | undefined;

  return (
    <AppShell>
      <FactoryNav uid={uid ?? ''} />
      <main className="mx-auto max-w-4xl p-6 sm:p-8">
        <Link
          to={`/factories/${uid}/webhooks`}
          className="inline-flex items-center gap-1 text-sm text-[var(--muted)] hover:underline"
        >
          <ArrowLeft size={14} aria-hidden="true" /> Webhooks
        </Link>

        {webhook.isLoading && (
          <div className="mt-4 grid gap-3">
            <Skeleton height={100} />
            <Skeleton height={200} />
          </div>
        )}
        {webhook.isError && !isUnauthorized(webhook.error) && (
          <p className="mt-4 text-sm text-[var(--danger)]">
            {webhook.error instanceof ApiError ? webhook.error.message : 'Could not load webhook.'}
          </p>
        )}

        {endpoint && (
          <>
            <div className="mt-4 flex flex-wrap items-start justify-between gap-3">
              <div>
                <h1 className="text-3xl font-semibold tracking-tight">{endpoint.name}</h1>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Badge>{authLabel(endpoint.authMode, endpoint.signatureScheme)}</Badge>
                  <Badge>{endpoint.enabled ? 'Enabled' : 'Disabled'}</Badge>
                </div>
              </div>
              {canEdit && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    onClick={() => toggleEnabled.mutate(!endpoint.enabled)}
                    disabled={toggleEnabled.isPending}
                  >
                    {endpoint.enabled ? 'Disable' : 'Enable'}
                  </Button>
                  <Button variant="danger" onClick={() => setConfirmDelete(true)}>
                    <Trash2 size={14} aria-hidden="true" /> Delete
                  </Button>
                </div>
              )}
            </div>

            {mutationError && (
              <p role="alert" className="mt-3 text-sm text-[var(--danger)]">
                {mutationError.message}
              </p>
            )}

            <section className="mt-8">
              <h2 className="text-lg font-semibold tracking-tight">Delivery log</h2>
              <p className="mt-1 text-sm text-[var(--muted)]">
                Accepted deliveries keep their payload; rejected ones keep metadata only.
              </p>
              <div className="mt-3">
                {deliveries.isLoading && <Skeleton height={120} />}
                {deliveries.isError && !isUnauthorized(deliveries.error) && (
                  <p className="text-sm text-[var(--danger)]">Could not load deliveries.</p>
                )}
                {deliveries.data && <WebhookDetail deliveries={deliveries.data.deliveries} />}
              </div>
            </section>
          </>
        )}

        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title="Delete this webhook?"
          description="Its delivery log is removed with it. The sender will start receiving 404s."
          confirmLabel="Delete"
          tone="danger"
          onConfirm={() => remove.mutate()}
        />
      </main>
    </AppShell>
  );
}
