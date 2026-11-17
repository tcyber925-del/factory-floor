import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../lib/api';
import { invalidateFactory } from '../lib/queries';
import type { Integration, Provider } from '../lib/types';
import Button from './ui/Button';
import { Dialog, DialogContent } from './ui/Dialog';
import { FormField, inputClass } from './ui/Field';
import { useToast } from './ui/Toast';

export const PROVIDERS: Provider[] = [
  'GITHUB',
  'SLACK',
  'LINEAR',
  'JIRA',
  'GITLAB',
  'AZURE_DEVOPS',
  'TEAMS',
  'CUSTOM',
];

export function providerLabel(provider: Provider): string {
  if (provider === 'TEAMS') return 'Teams';
  if (provider === 'GITHUB') return 'GitHub';
  return provider
    .toLowerCase()
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export default function IntegrationDialog({
  uid,
  open,
  onOpenChange,
  connected,
}: {
  uid: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connected: Provider[];
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const available = PROVIDERS.filter((provider) => !connected.includes(provider));
  const [provider, setProvider] = useState<Provider>('GITHUB');
  const [account, setAccount] = useState('');
  const [notAvailable, setNotAvailable] = useState(false);

  useEffect(() => {
    if (open) {
      setProvider(PROVIDERS.find((entry) => !connected.includes(entry)) ?? 'GITHUB');
      setAccount('');
      setNotAvailable(false);
    }
  }, [open, connected]);

  const mutation = useMutation({
    mutationFn: () =>
      api<{ integration: Integration }>(`/api/app/factories/${uid}/integrations`, {
        method: 'POST',
        body: JSON.stringify({ provider, account: account.trim() || undefined }),
      }),
    onSuccess: () => {
      invalidateFactory(queryClient, uid);
      toast('Integration connected');
      onOpenChange(false);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 501) {
        setNotAvailable(true);
      }
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Connect integration" width="max-w-md">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            mutation.mutate();
          }}
        >
          <FormField label="Provider" htmlFor="integration-provider">
            <select
              id="integration-provider"
              className={inputClass}
              value={provider}
              onChange={(event) => setProvider(event.target.value as Provider)}
            >
              {available.map((entry) => (
                <option key={entry} value={entry}>
                  {providerLabel(entry)}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="Account" htmlFor="integration-account">
            <input
              id="integration-account"
              className={inputClass}
              value={account}
              onChange={(event) => setAccount(event.target.value)}
            />
          </FormField>
          {notAvailable && (
            <p className="text-sm text-[var(--danger)]">Live OAuth is not available in this build.</p>
          )}
          {mutation.isError && !notAvailable && (
            <p className="text-sm text-[var(--danger)]">
              {mutation.error instanceof ApiError ? mutation.error.message : 'Could not connect.'}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={mutation.isPending}>
              Connect
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
