import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { PRIORITIES } from '../../shared/types';
import { invalidateFactory, useFactories } from '../lib/queries';
import type { WorkItem } from '../lib/types';
import { Dialog, DialogContent } from './ui/Dialog';
import { inputClass, FormField } from './ui/Field';
import Button from './ui/Button';
import { useToast } from './ui/Toast';

const PRIORITY_LABELS: Record<string, string> = {
  LOW: 'Low',
  MEDIUM: 'Medium',
  HIGH: 'High',
  URGENT: 'Urgent',
};

export default function NewWorkItemDialog({
  open,
  onOpenChange,
  defaultFactoryUid,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultFactoryUid?: string;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const factories = useFactories();
  const [factoryUid, setFactoryUid] = useState('');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [priority, setPriority] = useState('MEDIUM');
  const [labels, setLabels] = useState('');

  const options = factories.data?.factories ?? [];

  // The composer has no factory of its own until the list arrives, or the
  // caller points it at one. Pick a sensible default once, then let the user
  // change it.
  useEffect(() => {
    if (factoryUid || options.length === 0) return;
    const first = options[0];
    if (!first) return;
    const preferred = defaultFactoryUid && options.some((f) => f.uid === defaultFactoryUid)
      ? defaultFactoryUid
      : first.uid;
    setFactoryUid(preferred);
  }, [defaultFactoryUid, factoryUid, options]);

  const reset = () => {
    setTitle('');
    setPrompt('');
    setPriority('MEDIUM');
    setLabels('');
  };

  const create = useMutation({
    mutationFn: () =>
      api<{ workItem: WorkItem }>(`/api/app/factories/${factoryUid}/work-items`, {
        method: 'POST',
        body: JSON.stringify({
          title,
          prompt,
          priority,
          labels: labels
            .split(',')
            .map((label) => label.trim())
            .filter(Boolean),
        }),
      }),
    onSuccess: () => {
      reset();
      onOpenChange(false);
      invalidateFactory(queryClient, factoryUid);
      toast('Work item created');
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="New work item"
        description="Describe the change; the factory handles the rest."
        footer={
          <>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => create.mutate()}
              disabled={create.isPending || !factoryUid || !title.trim() || !prompt.trim()}
            >
              Create work item
            </Button>
          </>
        }
      >
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate();
          }}
        >
          <FormField label="Factory" htmlFor="composer-factory">
            <select
              id="composer-factory"
              className={inputClass}
              value={factoryUid}
              onChange={(event) => setFactoryUid(event.target.value)}
            >
              {options.map((factory) => (
                <option key={factory.id} value={factory.uid}>
                  {factory.name}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="Title" htmlFor="composer-title">
            <input
              id="composer-title"
              className={inputClass}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </FormField>
          <FormField label="Prompt" htmlFor="composer-prompt">
            <textarea
              id="composer-prompt"
              className={inputClass}
              rows={4}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Priority" htmlFor="composer-priority">
              <select
                id="composer-priority"
                className={inputClass}
                value={priority}
                onChange={(event) => setPriority(event.target.value)}
              >
                {PRIORITIES.map((value) => (
                  <option key={value} value={value}>
                    {PRIORITY_LABELS[value] ?? value}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="Labels" htmlFor="composer-labels" hint="Comma-separated">
              <input
                id="composer-labels"
                className={inputClass}
                value={labels}
                onChange={(event) => setLabels(event.target.value)}
              />
            </FormField>
          </div>
        </form>
        {create.isError && (
          <p className="mt-3 text-sm text-[var(--danger)]">
            {create.error instanceof ApiError ? create.error.message : 'Something went wrong'}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
