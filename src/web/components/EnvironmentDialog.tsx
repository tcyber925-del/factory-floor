import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../lib/api';
import { invalidateFactory } from '../lib/queries';
import type { Environment, Repository } from '../lib/types';
import Button from './ui/Button';
import { Dialog, DialogContent } from './ui/Dialog';
import { FormField, inputClass } from './ui/Field';
import { useToast } from './ui/Toast';

interface Variable {
  key: string;
  value: string;
}

interface EnvironmentDraft {
  name: string;
  description: string;
  image: string;
  setupCommands: string;
  repositories: string[];
  envVars: Variable[];
}

const EMPTY: EnvironmentDraft = {
  name: '',
  description: '',
  image: '',
  setupCommands: '',
  repositories: [],
  envVars: [{ key: '', value: '' }],
};

export default function EnvironmentDialog({
  uid,
  open,
  onOpenChange,
  environment,
  repositories,
}: {
  uid: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  environment?: Environment;
  repositories: Repository[];
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<EnvironmentDraft>(EMPTY);

  useEffect(() => {
    if (!open) return;
    setDraft(
      environment
        ? {
            name: environment.name,
            description: environment.description,
            image: environment.image ?? '',
            setupCommands: environment.setupCommands.join('\n'),
            repositories: environment.repositories,
            envVars: Object.entries(environment.envVars).map(([key, value]) => ({ key, value })),
          }
        : EMPTY,
    );
  }, [open, environment]);

  const update = <K extends keyof EnvironmentDraft>(key: K, value: EnvironmentDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const toggleRepository = (id: string) =>
    setDraft((current) => ({
      ...current,
      repositories: current.repositories.includes(id)
        ? current.repositories.filter((entry) => entry !== id)
        : [...current.repositories, id],
    }));

  const updateVariable = (index: number, patch: Partial<Variable>) =>
    setDraft((current) => ({
      ...current,
      envVars: current.envVars.map((variable, position) =>
        position === index ? { ...variable, ...patch } : variable,
      ),
    }));

  const mutation = useMutation({
    mutationFn: () => {
      const envVars = Object.fromEntries(
        draft.envVars
          .filter((variable) => variable.key.trim())
          .map((variable) => [variable.key.trim(), variable.value]),
      );
      const payload = {
        name: draft.name.trim(),
        description: draft.description.trim() || undefined,
        image: draft.image.trim() || undefined,
        repositories: draft.repositories,
        setupCommands: draft.setupCommands
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
        envVars,
      };
      if (environment) {
        return api<{ environment: Environment }>(
          `/api/app/factories/${uid}/environments/${environment.id}`,
          { method: 'PATCH', body: JSON.stringify(payload) },
        );
      }
      return api<{ environment: Environment }>(`/api/app/factories/${uid}/environments`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      invalidateFactory(queryClient, uid);
      toast(environment ? 'Environment updated' : 'Environment created');
      onOpenChange(false);
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={environment ? 'Edit environment' : 'Add environment'} width="max-w-2xl">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.name.trim()) mutation.mutate();
          }}
        >
          <FormField label="Name" htmlFor="environment-name">
            <input
              id="environment-name"
              className={inputClass}
              value={draft.name}
              onChange={(event) => update('name', event.target.value)}
            />
          </FormField>
          <FormField label="Description" htmlFor="environment-description">
            <input
              id="environment-description"
              className={inputClass}
              value={draft.description}
              onChange={(event) => update('description', event.target.value)}
            />
          </FormField>
          <FormField label="Image" htmlFor="environment-image">
            <input
              id="environment-image"
              className={inputClass}
              value={draft.image}
              onChange={(event) => update('image', event.target.value)}
            />
          </FormField>
          <FormField label="Setup commands" htmlFor="environment-setup" hint="One command per line.">
            <textarea
              id="environment-setup"
              rows={4}
              className={inputClass}
              value={draft.setupCommands}
              onChange={(event) => update('setupCommands', event.target.value)}
            />
          </FormField>

          <fieldset className="grid gap-2">
            <legend className="text-sm font-medium">Repositories</legend>
            {repositories.length === 0 ? (
              <p className="text-xs text-[var(--muted)]">No repositories configured.</p>
            ) : (
              repositories.map((repository) => (
                <label key={repository.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={draft.repositories.includes(repository.id)}
                    onChange={() => toggleRepository(repository.id)}
                  />
                  {repository.owner}/{repository.name}
                </label>
              ))
            )}
          </fieldset>

          <fieldset className="grid gap-3">
            <legend className="text-sm font-medium">Environment variables</legend>
            <p className="text-xs text-[var(--danger)]">
              Do not put secrets in environment variables. Use the Secrets page instead.
            </p>
            {draft.envVars.map((variable, index) => (
              <div key={index} className="grid gap-3 sm:grid-cols-2">
                <FormField label={`Variable ${index + 1}`} htmlFor={`env-var-key-${index}`}>
                  <input
                    id={`env-var-key-${index}`}
                    className={inputClass}
                    value={variable.key}
                    onChange={(event) => updateVariable(index, { key: event.target.value })}
                  />
                </FormField>
                <FormField label={`Value ${index + 1}`} htmlFor={`env-var-value-${index}`}>
                  <input
                    id={`env-var-value-${index}`}
                    className={inputClass}
                    value={variable.value}
                    onChange={(event) => updateVariable(index, { value: event.target.value })}
                  />
                </FormField>
              </div>
            ))}
            <div className="flex gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => update('envVars', [...draft.envVars, { key: '', value: '' }])}
              >
                Add variable
              </Button>
              {draft.envVars.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => update('envVars', draft.envVars.slice(0, -1))}
                >
                  Remove variable
                </Button>
              )}
            </div>
          </fieldset>

          {mutation.isError && (
            <p className="text-sm text-[var(--danger)]">
              {mutation.error instanceof ApiError ? mutation.error.message : 'Something went wrong'}
            </p>
          )}
          <div className="flex justify-end">
            <Button type="submit" variant="primary" disabled={mutation.isPending || !draft.name.trim()}>
              {environment ? 'Save environment' : 'Create environment'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
