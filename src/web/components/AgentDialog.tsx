import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../lib/api';
import { invalidateFactory } from '../lib/queries';
import type { Agent, AgentType, Environment, Runner, RouterConfig } from '../lib/types';
import Button from './ui/Button';
import { Dialog, DialogContent } from './ui/Dialog';
import { FormField, inputClass } from './ui/Field';
import { useToast } from './ui/Toast';

const AGENT_TYPES: AgentType[] = [
  'FOREMAN',
  'TRIAGE',
  'SPEC',
  'IMPLEMENT',
  'REVIEW',
  'VERIFY',
  'CUSTOM',
];

const AGENT_TYPE_LABELS: Record<AgentType, string> = {
  FOREMAN: 'Foreman',
  TRIAGE: 'Triage',
  SPEC: 'Spec',
  IMPLEMENT: 'Implement',
  REVIEW: 'Review',
  VERIFY: 'Verify',
  CUSTOM: 'Custom',
};

const MODEL_OPTIONS = ['auto', 'gpt-5', 'gpt-5-mini', 'o3', 'claude-4.5-sonnet', 'demo'];
const HARNESS_OPTIONS = ['demo', 'openai', 'anthropic', 'openhands', 'claude-code', 'codex'];

interface AgentDraft {
  name: string;
  displayName: string;
  agentType: AgentType;
  description: string;
  instructions: string;
  mode: 'model' | 'harness';
  model: string;
  harness: string;
  runnerId: string;
  environmentId: string;
  enabled: boolean;
  isDefault: boolean;
}

const EMPTY_AGENT: AgentDraft = {
  name: '',
  displayName: '',
  agentType: 'CUSTOM',
  description: '',
  instructions: '',
  mode: 'model',
  model: 'auto',
  harness: 'demo',
  runnerId: '',
  environmentId: '',
  enabled: true,
  isDefault: false,
};

/** The `model`/`harness` pair the API expects: exactly one is sent. */
function modelPayload(draft: AgentDraft): { model?: string; harness?: string } {
  if (draft.mode === 'harness') return { harness: draft.harness };
  return { model: draft.model };
}

export default function AgentDialog({
  uid,
  open,
  onOpenChange,
  routers,
  runners,
  environments,
}: {
  uid: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  routers: RouterConfig[];
  runners: Runner[];
  environments: Environment[];
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<AgentDraft>(EMPTY_AGENT);

  useEffect(() => {
    if (open) setDraft(EMPTY_AGENT);
  }, [open]);

  const update = <K extends keyof AgentDraft>(key: K, value: AgentDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const create = useMutation({
    mutationFn: () =>
      api<{ agent: Agent }>(`/api/app/factories/${uid}/agents`, {
        method: 'POST',
        body: JSON.stringify({
          name: draft.name.trim(),
          displayName: draft.displayName.trim() || undefined,
          agentType: draft.agentType,
          description: draft.description.trim() || undefined,
          instructions: draft.instructions.trim() || undefined,
          ...modelPayload(draft),
          runnerId: draft.runnerId || undefined,
          environmentId: draft.environmentId || undefined,
          enabled: draft.enabled,
          isDefault: draft.isDefault,
        }),
      }),
    onSuccess: () => {
      invalidateFactory(queryClient, uid);
      toast('Agent created');
      onOpenChange(false);
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Add agent" width="max-w-2xl">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.name.trim()) create.mutate();
          }}
        >
          <FormField label="Name" htmlFor="agent-name" hint="Lowercase letters, digits, and hyphens.">
            <input
              id="agent-name"
              className={inputClass}
              value={draft.name}
              onChange={(event) => update('name', event.target.value)}
            />
          </FormField>
          <FormField label="Display name" htmlFor="agent-display-name">
            <input
              id="agent-display-name"
              className={inputClass}
              value={draft.displayName}
              onChange={(event) => update('displayName', event.target.value)}
            />
          </FormField>
          <FormField label="Agent type" htmlFor="agent-type">
            <select
              id="agent-type"
              className={inputClass}
              value={draft.agentType}
              onChange={(event) => update('agentType', event.target.value as AgentType)}
            >
              {AGENT_TYPES.map((type) => (
                <option key={type} value={type}>
                  {AGENT_TYPE_LABELS[type]}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="Description" htmlFor="agent-description">
            <input
              id="agent-description"
              className={inputClass}
              value={draft.description}
              onChange={(event) => update('description', event.target.value)}
            />
          </FormField>
          <FormField label="Instructions" htmlFor="agent-instructions">
            <textarea
              id="agent-instructions"
              rows={6}
              className={inputClass}
              value={draft.instructions}
              onChange={(event) => update('instructions', event.target.value)}
            />
          </FormField>

          <fieldset className="grid gap-3">
            <legend className="text-sm font-medium">Model or harness</legend>
            <div className="flex gap-4 text-sm">
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="agent-mode"
                  checked={draft.mode === 'model'}
                  onChange={() => update('mode', 'model')}
                />
                Model
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="agent-mode"
                  checked={draft.mode === 'harness'}
                  onChange={() => update('mode', 'harness')}
                />
                Harness
              </label>
            </div>
            {draft.mode === 'model' ? (
              <select
                aria-label="Model"
                className={inputClass}
                value={draft.model}
                onChange={(event) => update('model', event.target.value)}
              >
                {[...MODEL_OPTIONS, ...routers.map((router) => router.name)].map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            ) : (
              <select
                aria-label="Harness"
                className={inputClass}
                value={draft.harness}
                onChange={(event) => update('harness', event.target.value)}
              >
                {HARNESS_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            )}
          </fieldset>

          <FormField label="Runner" htmlFor="agent-runner">
            <select
              id="agent-runner"
              className={inputClass}
              value={draft.runnerId}
              onChange={(event) => update('runnerId', event.target.value)}
            >
              <option value="">None</option>
              {runners.map((runner) => (
                <option key={runner.id} value={runner.id}>
                  {runner.name}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="Environment" htmlFor="agent-environment">
            <select
              id="agent-environment"
              className={inputClass}
              value={draft.environmentId}
              onChange={(event) => update('environmentId', event.target.value)}
            >
              <option value="">None</option>
              {environments.map((environment) => (
                <option key={environment.id} value={environment.id}>
                  {environment.name}
                </option>
              ))}
            </select>
          </FormField>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(event) => update('enabled', event.target.checked)}
            />
            Enabled
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={draft.isDefault}
              onChange={(event) => update('isDefault', event.target.checked)}
            />
            Default agent
          </label>

          {create.isError && (
            <p className="text-sm text-[var(--danger)]">
              {create.error instanceof ApiError ? create.error.message : 'Something went wrong'}
            </p>
          )}
          <div className="flex justify-end">
            <Button type="submit" variant="primary" disabled={create.isPending || !draft.name.trim()}>
              {create.isPending ? 'Creating…' : 'Create agent'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
