import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../lib/api';
import { invalidateFactory } from '../lib/queries';
import type { RouterConfig } from '../lib/types';
import Button from './ui/Button';
import { Dialog, DialogContent } from './ui/Dialog';
import { FormField, inputClass } from './ui/Field';
import { useToast } from './ui/Toast';


const INVALID_TARGET =
  'A router target must be a concrete model, not auto or another router.';

interface Rule {
  description: string;
  model: string;
}

interface RouterDraft {
  name: string;
  description: string;
  type: 'COMPLEXITY' | 'PROMPT';
  defaultModel: string;
  easy: string;
  medium: string;
  hard: string;
  rules: Rule[];
}

const EMPTY: RouterDraft = {
  name: '',
  description: '',
  type: 'COMPLEXITY',
  defaultModel: 'gpt-5',
  easy: 'gpt-5-mini',
  medium: 'gpt-5',
  hard: 'claude-4.5-sonnet',
  rules: [{ description: '', model: 'gpt-5' }],
};

function draftFrom(router: RouterConfig): RouterDraft {
  const routing = router.routing;
  const complexity = routing && !Array.isArray(routing) ? (routing as Record<string, string>) : {};
  const rules = Array.isArray(routing)
    ? (routing as Rule[]).map((rule) => ({
        description: String(rule.description ?? ''),
        model: String(rule.model ?? ''),
      }))
    : [];
  return {
    name: router.name,
    description: router.description,
    type: router.type,
    defaultModel: router.defaultModel,
    easy: complexity.easy ?? 'gpt-5-mini',
    medium: complexity.medium ?? 'gpt-5',
    hard: complexity.hard ?? 'claude-4.5-sonnet',
    rules: rules.length ? rules : [{ description: '', model: 'gpt-5' }],
  };
}

export default function RouterDialog({
  uid,
  open,
  onOpenChange,
  router,
  routerNames,
}: {
  uid: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  router?: RouterConfig;
  routerNames: string[];
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<RouterDraft>(EMPTY);

  useEffect(() => {
    if (open) setDraft(router ? draftFrom(router) : EMPTY);
  }, [open, router]);

  const update = <K extends keyof RouterDraft>(key: K, value: RouterDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const updateRule = (index: number, patch: Partial<Rule>) =>
    setDraft((current) => ({
      ...current,
      rules: current.rules.map((rule, position) =>
        position === index ? { ...rule, ...patch } : rule,
      ),
    }));

  const targets = [
    draft.defaultModel,
    ...(draft.type === 'COMPLEXITY' ? [draft.easy, draft.medium, draft.hard] : []),
    ...(draft.type === 'PROMPT' ? draft.rules.map((rule) => rule.model) : []),
  ];
  const invalidTarget = targets.some(
    (target) => !target || target === 'auto' || routerNames.includes(target),
  );

  const mutation = useMutation({
    mutationFn: () => {
      const routing =
        draft.type === 'COMPLEXITY'
          ? { easy: draft.easy, medium: draft.medium, hard: draft.hard }
          : draft.rules.map((rule) => ({ description: rule.description, model: rule.model }));
      const payload = {
        name: draft.name.trim(),
        description: draft.description.trim() || undefined,
        type: draft.type,
        default: draft.defaultModel,
        routing,
      };
      if (router) {
        return api<{ router: RouterConfig }>(`/api/app/factories/${uid}/routers/${router.name}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      }
      return api<{ router: RouterConfig }>(`/api/app/factories/${uid}/routers`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      invalidateFactory(queryClient, uid);
      toast(router ? 'Router updated' : 'Router created');
      onOpenChange(false);
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={router ? 'Edit router' : 'Add router'} width="max-w-2xl">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.name.trim() && !invalidTarget) mutation.mutate();
          }}
        >
          <FormField label="Name" htmlFor="router-name">
            <input
              id="router-name"
              className={inputClass}
              value={draft.name}
              readOnly={Boolean(router)}
              onChange={(event) => update('name', event.target.value)}
            />
          </FormField>
          <FormField label="Description" htmlFor="router-description">
            <input
              id="router-description"
              className={inputClass}
              value={draft.description}
              onChange={(event) => update('description', event.target.value)}
            />
          </FormField>
          <FormField label="Type" htmlFor="router-type">
            <select
              id="router-type"
              className={inputClass}
              value={draft.type}
              onChange={(event) => update('type', event.target.value as RouterDraft['type'])}
            >
              <option value="COMPLEXITY">Complexity</option>
              <option value="PROMPT">Prompt</option>
            </select>
          </FormField>
          <FormField label="Default model" htmlFor="router-default">
            <input
              id="router-default"
              className={inputClass}
              value={draft.defaultModel}
              onChange={(event) => update('defaultModel', event.target.value)}
            />
          </FormField>

          {draft.type === 'COMPLEXITY' ? (
            <>
              <FormField label="Easy model" htmlFor="router-easy">
                <input
                  id="router-easy"
                  className={inputClass}
                  value={draft.easy}
                  onChange={(event) => update('easy', event.target.value)}
                />
              </FormField>
              <FormField label="Medium model" htmlFor="router-medium">
                <input
                  id="router-medium"
                  className={inputClass}
                  value={draft.medium}
                  onChange={(event) => update('medium', event.target.value)}
                />
              </FormField>
              <FormField label="Hard model" htmlFor="router-hard">
                <input
                  id="router-hard"
                  className={inputClass}
                  value={draft.hard}
                  onChange={(event) => update('hard', event.target.value)}
                />
              </FormField>
            </>
          ) : (
            <div className="grid gap-3">
              {draft.rules.map((rule, index) => (
                <div key={index} className="grid gap-3 sm:grid-cols-2">
                  <FormField label={`Rule description ${index + 1}`} htmlFor={`router-rule-desc-${index}`}>
                    <input
                      id={`router-rule-desc-${index}`}
                      className={inputClass}
                      value={rule.description}
                      onChange={(event) => updateRule(index, { description: event.target.value })}
                    />
                  </FormField>
                  <FormField label={`Rule model ${index + 1}`} htmlFor={`router-rule-model-${index}`}>
                    <input
                      id={`router-rule-model-${index}`}
                      className={inputClass}
                      value={rule.model}
                      onChange={(event) => updateRule(index, { model: event.target.value })}
                    />
                  </FormField>
                </div>
              ))}
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => update('rules', [...draft.rules, { description: '', model: 'gpt-5' }])}
                >
                  Add rule
                </Button>
                {draft.rules.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => update('rules', draft.rules.slice(0, -1))}
                  >
                    Remove rule
                  </Button>
                )}
              </div>
            </div>
          )}

          {invalidTarget && (
            <p className="text-sm text-[var(--danger)]">{INVALID_TARGET}</p>
          )}
          {mutation.isError && (
            <p className="text-sm text-[var(--danger)]">
              {mutation.error instanceof ApiError ? mutation.error.message : 'Something went wrong'}
            </p>
          )}
          <div className="flex justify-end">
            <Button
              type="submit"
              variant="primary"
              disabled={mutation.isPending || !draft.name.trim() || invalidTarget}
            >
              {router ? 'Save router' : 'Create router'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
