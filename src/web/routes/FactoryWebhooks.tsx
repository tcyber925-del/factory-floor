import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Webhook } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import FactoryNav from '../components/FactoryNav';
import WebhookList from '../components/WebhookList';
import Button from '../components/ui/Button';
import { Dialog, DialogContent } from '../components/ui/Dialog';
import EmptyState from '../components/ui/EmptyState';
import { FormField, inputClass } from '../components/ui/Field';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { ApiError, api, isUnauthorized } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { invalidateIntake, useFactory, useWebhooks } from '../lib/queries';
import type { WebhookEndpointSummary } from '../lib/types';

const AUTH_MODES = [
  ['url_token', 'URL token'],
  ['token', 'Bearer token'],
  ['signature', 'Signature'],
] as const;

const SCHEMES = ['github', 'pagerduty', 'sentry', 'standard_webhooks', 'stripe', 'vercel'] as const;

export default function FactoryWebhooks() {
  const { uid } = useParams();
  const factory = useFactory(uid);
  const webhooks = useWebhooks(uid);
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [authMode, setAuthMode] = useState<(typeof AUTH_MODES)[number][0]>('url_token');
  const [scheme, setScheme] = useState<(typeof SCHEMES)[number]>('github');
  const [token, setToken] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api<{ endpoint: WebhookEndpointSummary; token?: string }>(
        `/api/app/factories/${uid}/webhooks`,
        {
          method: 'POST',
          body: JSON.stringify({
            name,
            authMode,
            ...(authMode === 'signature' ? { signatureScheme: scheme } : {}),
          }),
        },
      ),
    onSuccess: (data) => {
      if (uid) invalidateIntake(queryClient, uid);
      setName('');
      // The URL token is shown once; keep the dialog open until it is dismissed.
      if (data.token) setToken(data.token);
      else setOpen(false);
      toast('Webhook created');
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }

  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'EDITOR');
  const list = webhooks.data?.endpoints ?? [];
  const error = create.error instanceof ApiError ? create.error.message : null;

  return (
    <AppShell>
      <FactoryNav uid={uid ?? ''} />
      <main className="mx-auto max-w-4xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">Webhooks</h1>
            <p className="mt-1 text-sm text-[var(--muted)]">
              An endpoint accepts deliveries from outside and records every attempt.
            </p>
          </div>
          {canEdit && (
            <Button variant="primary" onClick={() => setOpen(true)}>
              <Plus size={16} aria-hidden="true" /> New webhook
            </Button>
          )}
        </div>

        {webhooks.isLoading && (
          <div className="mt-6 grid gap-3">
            <Skeleton height={88} />
            <Skeleton height={88} />
          </div>
        )}
        {webhooks.isError && !isUnauthorized(webhooks.error) && (
          <p className="mt-6 text-sm text-[var(--danger)]">
            {webhooks.error instanceof ApiError ? webhooks.error.message : 'Could not load webhooks.'}
          </p>
        )}
        {webhooks.data && list.length === 0 && (
          <div className="mt-6">
            <EmptyState
              icon={Webhook}
              title="No webhooks yet."
              description="Create an endpoint to receive deliveries from a system you own."
              action={
                canEdit ? (
                  <Button variant="primary" onClick={() => setOpen(true)}>
                    <Plus size={16} aria-hidden="true" /> New webhook
                  </Button>
                ) : undefined
              }
            />
          </div>
        )}
        {list.length > 0 && (
          <div className="mt-6">
            <WebhookList uid={uid ?? ''} endpoints={list} />
          </div>
        )}

        <Dialog
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) setToken(null);
          }}
        >
          <DialogContent
            title={token === null ? 'New webhook' : 'Copy the URL token now'}
            description={
              token === null
                ? 'The endpoint starts disabled deliveries until it is configured.'
                : 'This token is shown once and stored only as a hash. You cannot see it again.'
            }
          >
            {token !== null ? (
              <div className="grid gap-3">
                <code
                  aria-label="Webhook URL token"
                  className="mono break-all rounded bg-[var(--canvas)] px-3 py-2 text-sm"
                >
                  {token}
                </code>
                <Button variant="primary" onClick={() => setOpen(false)}>
                  Done
                </Button>
              </div>
            ) : (
              <form
                className="grid gap-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  create.mutate();
                }}
              >
                <FormField label="Name" htmlFor="webhook-name">
                  <input
                    id="webhook-name"
                    className={inputClass}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    required
                  />
                </FormField>
                <FormField label="Authentication" htmlFor="webhook-auth">
                  <select
                    id="webhook-auth"
                    className={inputClass}
                    value={authMode}
                    onChange={(event) =>
                      setAuthMode(event.target.value as (typeof AUTH_MODES)[number][0])
                    }
                  >
                    {AUTH_MODES.map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </FormField>
                {authMode === 'signature' && (
                  <FormField label="Signature scheme" htmlFor="webhook-scheme">
                    <select
                      id="webhook-scheme"
                      className={inputClass}
                      value={scheme}
                      onChange={(event) =>
                        setScheme(event.target.value as (typeof SCHEMES)[number])
                      }
                    >
                      {SCHEMES.map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </FormField>
                )}
                {error && (
                  <p role="alert" className="text-sm text-[var(--danger)]">
                    {error}
                  </p>
                )}
                <Button type="submit" variant="primary" disabled={create.isPending}>
                  {create.isPending ? 'Creating…' : 'Create webhook'}
                </Button>
              </form>
            )}
          </DialogContent>
        </Dialog>
      </main>
    </AppShell>
  );
}
