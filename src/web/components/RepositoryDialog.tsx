import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../lib/api';
import { invalidateFactory } from '../lib/queries';
import type { Repository } from '../lib/types';
import Button from './ui/Button';
import { Dialog, DialogContent } from './ui/Dialog';
import { FormField, inputClass } from './ui/Field';
import { useToast } from './ui/Toast';

const REPO_PART_RE = /^[A-Za-z0-9_.-]+$/;

interface Draft {
  owner: string;
  name: string;
  defaultBranch: string;
  cloneUrl: string;
  isPrimary: boolean;
}

const EMPTY: Draft = { owner: '', name: '', defaultBranch: 'main', cloneUrl: '', isPrimary: false };

export default function RepositoryDialog({
  uid,
  open,
  onOpenChange,
  repository,
}: {
  uid: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repository?: Repository;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<Draft>(EMPTY);

  // Reset whenever the dialog opens so a cancelled edit does not leak into the
  // next one, and editing preloads the current values.
  useEffect(() => {
    if (!open) return;
    setDraft(
      repository
        ? {
            owner: repository.owner,
            name: repository.name,
            defaultBranch: repository.defaultBranch,
            cloneUrl: repository.cloneUrl ?? '',
            isPrimary: repository.isPrimary,
          }
        : EMPTY,
    );
  }, [open, repository]);

  const ownerValid = REPO_PART_RE.test(draft.owner.trim());
  const nameValid = REPO_PART_RE.test(draft.name.trim());

  const mutation = useMutation({
    mutationFn: () => {
      const payload = {
        owner: draft.owner.trim(),
        name: draft.name.trim(),
        defaultBranch: draft.defaultBranch.trim() || 'main',
        ...(draft.cloneUrl.trim() ? { cloneUrl: draft.cloneUrl.trim() } : {}),
        ...(draft.isPrimary ? { isPrimary: true } : {}),
      };
      return repository
        ? api<{ repository: Repository }>(
            `/api/app/factories/${uid}/repositories/${repository.id}`,
            { method: 'PATCH', body: JSON.stringify(payload) },
          )
        : api<{ repository: Repository }>(`/api/app/factories/${uid}/repositories`, {
            method: 'POST',
            body: JSON.stringify(payload),
          });
    },
    onSuccess: () => {
      invalidateFactory(queryClient, uid);
      onOpenChange(false);
      toast('Repository saved');
    },
  });

  const canSubmit = ownerValid && nameValid && !mutation.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={repository ? 'Edit repository' : 'Add repository'}
        description="A repository the factory can read and open pull requests against."
        footer={
          <>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => mutation.mutate()}
              disabled={!canSubmit}
            >
              Save repository
            </Button>
          </>
        }
      >
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit) mutation.mutate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Owner" htmlFor="repository-owner">
              <input
                id="repository-owner"
                className={inputClass}
                value={draft.owner}
                onChange={(event) => setDraft((current) => ({ ...current, owner: event.target.value }))}
                aria-invalid={draft.owner.length > 0 && !ownerValid}
              />
            </FormField>
            <FormField label="Repository" htmlFor="repository-name">
              <input
                id="repository-name"
                className={inputClass}
                value={draft.name}
                onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
                aria-invalid={draft.name.length > 0 && !nameValid}
              />
            </FormField>
          </div>
          {(!ownerValid || !nameValid) && (draft.owner.length > 0 || draft.name.length > 0) && (
            <p className="text-xs text-[var(--danger)]">
              Owner and repository may contain letters, digits, and . _ -
            </p>
          )}
          <FormField label="Default branch" htmlFor="repository-branch">
            <input
              id="repository-branch"
              className={inputClass}
              value={draft.defaultBranch}
              onChange={(event) =>
                setDraft((current) => ({ ...current, defaultBranch: event.target.value }))
              }
            />
          </FormField>
          <FormField label="Clone URL" htmlFor="repository-clone-url" hint="Optional">
            <input
              id="repository-clone-url"
              className={inputClass}
              value={draft.cloneUrl}
              onChange={(event) => setDraft((current) => ({ ...current, cloneUrl: event.target.value }))}
            />
          </FormField>
          <label htmlFor="repository-primary" className="flex items-center gap-2 text-sm">
            <input
              id="repository-primary"
              type="checkbox"
              checked={draft.isPrimary}
              onChange={(event) =>
                setDraft((current) => ({ ...current, isPrimary: event.target.checked }))
              }
            />
            Make primary
          </label>
        </form>
        {mutation.isError && (
          <p className="mt-3 text-sm text-[var(--danger)]">
            {mutation.error instanceof ApiError ? mutation.error.message : 'Something went wrong'}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
