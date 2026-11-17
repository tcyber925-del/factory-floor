import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../lib/api';
import { invalidateFactory } from '../lib/queries';
import type { SecretSummary } from '../lib/types';
import Button from './ui/Button';
import { Dialog, DialogContent } from './ui/Dialog';
import { FormField, inputClass } from './ui/Field';
import { useToast } from './ui/Toast';

const NAME_RE = /^[A-Z0-9_]+$/;

interface SecretDraft {
  name: string;
  value: string;
  description: string;
}

const EMPTY: SecretDraft = { name: '', value: '', description: '' };

export default function SecretDialog({
  uid,
  open,
  onOpenChange,
  secret,
}: {
  uid: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  secret?: SecretSummary;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<SecretDraft>(EMPTY);

  useEffect(() => {
    if (open) setDraft(secret ? { name: secret.name, value: '', description: secret.description } : EMPTY);
  }, [open, secret]);

  const update = <K extends keyof SecretDraft>(key: K, value: SecretDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const mutation = useMutation({
    mutationFn: () => {
      const payload = secret
        ? {
            description: draft.description.trim() || undefined,
            value: draft.value ? draft.value : undefined,
          }
        : {
            name: draft.name.trim(),
            value: draft.value,
            description: draft.description.trim() || undefined,
          };
      if (secret) {
        return api<{ secret: SecretSummary }>(`/api/app/factories/${uid}/secrets/${secret.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      }
      return api<{ secret: SecretSummary }>(`/api/app/factories/${uid}/secrets`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      invalidateFactory(queryClient, uid);
      toast(secret ? 'Secret updated' : 'Secret created');
      onOpenChange(false);
    },
  });

  const nameInvalid = !secret && !NAME_RE.test(draft.name.trim());
  const canSubmit = secret ? true : !nameInvalid && draft.value.length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={secret ? 'Edit secret' : 'Add secret'} width="max-w-lg">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit) mutation.mutate();
          }}
        >
          <FormField
            label="Name"
            htmlFor="secret-name"
            hint={secret ? undefined : 'Uppercase letters, digits, and underscores.'}
          >
            <input
              id="secret-name"
              className={`${inputClass} mono ${secret ? 'opacity-60' : ''}`}
              value={draft.name}
              readOnly={Boolean(secret)}
              onChange={(event) => update('name', event.target.value)}
            />
          </FormField>
          <FormField
            label="Value"
            htmlFor="secret-value"
            hint={secret ? 'Leave blank to keep the current value.' : undefined}
          >
            <input
              id="secret-value"
              type="password"
              className={`${inputClass} mono`}
              value={draft.value}
              onChange={(event) => update('value', event.target.value)}
            />
          </FormField>
          <FormField label="Description" htmlFor="secret-description">
            <input
              id="secret-description"
              className={inputClass}
              value={draft.description}
              onChange={(event) => update('description', event.target.value)}
            />
          </FormField>
          {mutation.isError && (
            <p className="text-sm text-[var(--danger)]">
              {mutation.error instanceof ApiError ? mutation.error.message : 'Could not save the secret.'}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!canSubmit || mutation.isPending}>
              {secret ? 'Save secret' : 'Create secret'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
