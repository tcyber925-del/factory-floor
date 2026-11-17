import { useMutation, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import ConfirmDialog from '../components/ConfirmDialog';
import SecretDialog from '../components/SecretDialog';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import EmptyState from '../components/ui/EmptyState';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { ApiError, api, isUnauthorized } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { invalidateFactory, useFactory, useFactoryResource } from '../lib/queries';
import type { SecretSummary } from '../lib/types';

function formatDate(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleDateString();
}

export default function FactorySecrets() {
  const { uid } = useParams();
  const factory = useFactory(uid);
  const secrets = useFactoryResource<SecretSummary>(uid, 'secrets');
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<SecretSummary | undefined>(undefined);
  const [pendingDelete, setPendingDelete] = useState<SecretSummary | null>(null);
  const [revealed, setRevealed] = useState<{ id: string; value: string } | null>(null);
  const timerRef = useRef<number | null>(null);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };
  useEffect(() => clearTimer, []);

  const reveal = useMutation({
    mutationFn: (secret: SecretSummary) =>
      api<{ value: string }>(`/api/app/factories/${uid}/secrets/${secret.id}/reveal`, {
        method: 'POST',
      }),
    onSuccess: (data, secret) => {
      clearTimer();
      setRevealed({ id: secret.id, value: data.value });
      timerRef.current = window.setTimeout(() => setRevealed(null), 30_000);
    },
  });

  const remove = useMutation({
    mutationFn: (secret: SecretSummary) =>
      api<{ ok: boolean }>(`/api/app/factories/${uid}/secrets/${secret.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidateFactory(queryClient, uid!);
      setPendingDelete(null);
      toast('Secret deleted');
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }

  const forbidden = secrets.isError && secrets.error instanceof ApiError && secrets.error.status === 403;
  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'EDITOR');
  const isAdmin = atLeast(factory.data?.role ?? 'VIEWER', 'ADMIN');
  const list = secrets.data?.secrets ?? [];

  return (
    <AppShell>
      <main className="mx-auto max-w-4xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-semibold tracking-tight">Secrets</h1>
          {canEdit && !forbidden && list.length > 0 && (
            <Button
              variant="primary"
              onClick={() => {
                setEditing(undefined);
                setDialogOpen(true);
              }}
            >
              <Plus size={16} aria-hidden="true" /> Add secret
            </Button>
          )}
        </div>

        {forbidden && (
          <p className="mt-6 text-sm text-[var(--muted)]">
            Secrets are available to editors and admins.
          </p>
        )}

        {!forbidden && secrets.isLoading && (
          <div className="mt-6 grid gap-3">
            <Skeleton height={88} />
            <Skeleton height={88} />
          </div>
        )}
        {!forbidden && secrets.isError && !isUnauthorized(secrets.error) && (
          <p className="mt-6 text-sm text-[var(--danger)]">
            {secrets.error instanceof ApiError ? secrets.error.message : 'Could not load secrets.'}
          </p>
        )}

        {!forbidden && secrets.data && list.length === 0 && (
          <div className="mt-6">
            <EmptyState
              icon={KeyRound}
              title="No secrets yet."
              description="Secrets are encrypted at rest and shown only on reveal."
              action={
                canEdit ? (
                  <Button
                    variant="primary"
                    onClick={() => {
                      setEditing(undefined);
                      setDialogOpen(true);
                    }}
                  >
                    <Plus size={16} aria-hidden="true" /> Add secret
                  </Button>
                ) : undefined
              }
            />
          </div>
        )}

        {!forbidden && list.length > 0 && (
          <ul className="mt-6 grid gap-3">
            {list.map((secret) => {
              const isRevealed = revealed?.id === secret.id;
              return (
                <li
                  key={secret.id}
                  className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="mono font-medium">{secret.name}</p>
                      {secret.description && (
                        <p className="mt-1 text-sm text-[var(--muted)]">{secret.description}</p>
                      )}
                      <p className="mt-2 text-xs text-[var(--muted)]">
                        {secret.creatorName ?? 'Unknown'} · created {formatDate(secret.createdAt)} ·
                        rotated {formatDate(secret.rotatedAt)}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          if (isRevealed) {
                            clearTimer();
                            setRevealed(null);
                          } else {
                            reveal.mutate(secret);
                          }
                        }}
                      >
                        {isRevealed ? `Hide ${secret.name}` : `Reveal ${secret.name}`}
                      </Button>
                      {canEdit && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            setEditing(secret);
                            setDialogOpen(true);
                          }}
                        >
                          Edit {secret.name}
                        </Button>
                      )}
                      {isAdmin && (
                        <Button variant="danger" size="sm" onClick={() => setPendingDelete(secret)}>
                          <Trash2 size={14} aria-hidden="true" /> Delete {secret.name}
                        </Button>
                      )}
                    </div>
                  </div>
                  {isRevealed && revealed && (
                    <div className="mt-3 flex items-center gap-2">
                      <Badge>Revealed</Badge>
                      <code
                        aria-label={`Value for ${secret.name}`}
                        className="mono break-all rounded bg-[var(--canvas)] px-2 py-1 text-xs"
                      >
                        {revealed.value}
                      </code>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {!forbidden && (
          <p className="mt-6 text-xs text-[var(--muted)]">
            Secret values are encrypted at rest and shown only on reveal. Reveals are audited.
          </p>
        )}

        <SecretDialog
          uid={uid!}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          secret={editing}
        />
        <ConfirmDialog
          open={Boolean(pendingDelete)}
          onOpenChange={(open) => !open && setPendingDelete(null)}
          title="Delete secret"
          description={`This permanently deletes the ${pendingDelete?.name ?? ''} secret.`}
          confirmLabel="Delete permanently"
          tone="danger"
          pending={remove.isPending}
          onConfirm={() => pendingDelete && remove.mutate(pendingDelete)}
        />
      </main>
    </AppShell>
  );
}
