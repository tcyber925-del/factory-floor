import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Inbox, Plus } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import AutomationList from '../components/AutomationList';
import FactoryNav from '../components/FactoryNav';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import { Dialog, DialogContent } from '../components/ui/Dialog';
import EmptyState from '../components/ui/EmptyState';
import { FormField, inputClass } from '../components/ui/Field';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { ApiError, api, isUnauthorized } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { useAutomations, useFactory, invalidateIntake } from '../lib/queries';
import type { AutomationProvider, AutomationSummary } from '../lib/types';

const PROVIDERS: AutomationProvider[] = [
  'github', 'slack', 'linear', 'jira', 'gitlab', 'azure_devops', 'teams', 'webhook', 'schedule',
];

export default function FactoryAutomations() {
  const { uid } = useParams();
  const factory = useFactory(uid);
  const automations = useAutomations(uid);
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [provider, setProvider] = useState<AutomationProvider>('github');
  const [event, setEvent] = useState('pull_request.opened');
  const [prompt, setPrompt] = useState('');

  const create = useMutation({
    mutationFn: () =>
      api<{ automation: AutomationSummary }>(`/api/app/factories/${uid}/automations`, {
        method: 'POST',
        body: JSON.stringify({ name, provider, event, filters: {}, prompt }),
      }),
    onSuccess: () => {
      if (uid) invalidateIntake(queryClient, uid);
      setOpen(false);
      setName('');
      setPrompt('');
      toast('Automation created');
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }

  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'EDITOR');
  const list = automations.data?.automations ?? [];
  const error = create.error instanceof ApiError ? create.error.message : null;

  return (
    <AppShell>
      <FactoryNav uid={uid ?? ''} />
      <main className="mx-auto max-w-4xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">Automations</h1>
            <p className="mt-1 text-sm text-[var(--muted)]">
              An automation turns a matching event into a work item at triage.
            </p>
          </div>
          {canEdit && (
            <Button variant="primary" onClick={() => setOpen(true)}>
              <Plus size={16} aria-hidden="true" /> New automation
            </Button>
          )}
        </div>

        {automations.isLoading && (
          <div className="mt-6 grid gap-3">
            <Skeleton height={96} />
            <Skeleton height={96} />
          </div>
        )}
        {automations.isError && !isUnauthorized(automations.error) && (
          <p className="mt-6 text-sm text-[var(--danger)]">
            {automations.error instanceof ApiError
              ? automations.error.message
              : 'Could not load automations.'}
          </p>
        )}
        {automations.data && list.length === 0 && (
          <div className="mt-6">
            <EmptyState
              icon={Inbox}
              title="No automations yet."
              description="Connect a provider so its events can start work without anyone watching."
              action={
                canEdit ? (
                  <Button variant="primary" onClick={() => setOpen(true)}>
                    <Plus size={16} aria-hidden="true" /> New automation
                  </Button>
                ) : undefined
              }
            />
          </div>
        )}
        {list.length > 0 && (
          <div className="mt-6">
            <AutomationList uid={uid ?? ''} automations={list} />
          </div>
        )}

        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            title="New automation"
            description="Pick the provider and event that should start a work item."
          >
            <form
              className="grid gap-4"
              onSubmit={(event_) => {
                event_.preventDefault();
                create.mutate();
              }}
            >
              <FormField label="Name" htmlFor="automation-name">
                <input
                  id="automation-name"
                  className={inputClass}
                  value={name}
                  onChange={(event_) => setName(event_.target.value)}
                  required
                />
              </FormField>
              <FormField label="Provider" htmlFor="automation-provider">
                <select
                  id="automation-provider"
                  className={inputClass}
                  value={provider}
                  onChange={(event_) => setProvider(event_.target.value as AutomationProvider)}
                >
                  {PROVIDERS.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField
                label="Event"
                htmlFor="automation-event"
                hint="Provider event name, e.g. pull_request.opened or issues.opened."
              >
                <input
                  id="automation-event"
                  className={inputClass}
                  value={event}
                  onChange={(event_) => setEvent(event_.target.value)}
                  required
                />
              </FormField>
              <FormField label="Prompt" htmlFor="automation-prompt">
                <textarea
                  id="automation-prompt"
                  className={`${inputClass} min-h-24`}
                  value={prompt}
                  onChange={(event_) => setPrompt(event_.target.value)}
                  required
                />
              </FormField>
              {error && (
                <p role="alert" className="text-sm text-[var(--danger)]">
                  {error}
                </p>
              )}
              <div className="flex items-center justify-between gap-2">
                <Badge>Audited</Badge>
                <Button type="submit" variant="primary" disabled={create.isPending}>
                  {create.isPending ? 'Creating…' : 'Create automation'}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      </main>
    </AppShell>
  );
}
