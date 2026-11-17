import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../lib/api';
import { invalidateFactory } from '../lib/queries';
import type { Agent, Skill } from '../lib/types';
import Markdown from './Markdown';
import Button from './ui/Button';
import { Dialog, DialogContent } from './ui/Dialog';
import { FormField, inputClass } from './ui/Field';
import { useToast } from './ui/Toast';

interface SkillDraft {
  name: string;
  description: string;
  content: string;
  scope: string;
}

const EMPTY: SkillDraft = { name: '', description: '', content: '', scope: '' };

export default function SkillDialog({
  uid,
  open,
  onOpenChange,
  agents,
  skill,
  defaultAgentId,
  lockScope = false,
}: {
  uid: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agents: Agent[];
  skill?: Skill;
  defaultAgentId?: string;
  lockScope?: boolean;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<SkillDraft>(EMPTY);
  const [preview, setPreview] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPreview(false);
    setDraft(
      skill
        ? {
            name: skill.name,
            description: skill.description,
            content: skill.content,
            scope: skill.agentId ?? '',
          }
        : { ...EMPTY, scope: defaultAgentId ?? '' },
    );
  }, [open, skill, defaultAgentId]);

  const update = <K extends keyof SkillDraft>(key: K, value: SkillDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const mutation = useMutation({
    mutationFn: () => {
      const payload = {
        name: draft.name.trim(),
        description: draft.description.trim() || undefined,
        content: draft.content,
        agentId: draft.scope || null,
      };
      if (skill) {
        return api<{ skill: Skill }>(`/api/app/factories/${uid}/skills/${skill.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      }
      return api<{ skill: Skill }>(`/api/app/factories/${uid}/skills`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      invalidateFactory(queryClient, uid);
      toast(skill ? 'Skill updated' : 'Skill created');
      onOpenChange(false);
    },
  });

  const canSubmit = draft.name.trim().length > 0 && draft.content.length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={skill ? 'Edit skill' : 'Add skill'} width="max-w-2xl">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit) mutation.mutate();
          }}
        >
          <FormField label="Name" htmlFor="skill-name">
            <input
              id="skill-name"
              className={inputClass}
              value={draft.name}
              onChange={(event) => update('name', event.target.value)}
            />
          </FormField>
          <FormField label="Description" htmlFor="skill-description">
            <input
              id="skill-description"
              className={inputClass}
              value={draft.description}
              onChange={(event) => update('description', event.target.value)}
            />
          </FormField>
          <FormField label="Scope" htmlFor="skill-scope">
            <select
              id="skill-scope"
              className={inputClass}
              value={draft.scope}
              disabled={lockScope || Boolean(skill)}
              onChange={(event) => update('scope', event.target.value)}
            >
              <option value="">Factory-wide</option>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.displayName || agent.name}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="Content" htmlFor="skill-content">
            <textarea
              id="skill-content"
              rows={12}
              className={`${inputClass} mono`}
              value={draft.content}
              onChange={(event) => update('content', event.target.value)}
            />
          </FormField>
          <div>
            <button
              type="button"
              onClick={() => setPreview((current) => !current)}
              className="text-sm font-medium text-[var(--accent)]"
            >
              Preview
            </button>
            {preview && (
              <div className="mt-2 rounded-lg border border-[var(--hairline)] bg-[var(--panel)] p-3">
                <Markdown>{draft.content}</Markdown>
              </div>
            )}
          </div>

          {mutation.isError && (
            <p className="text-sm text-[var(--danger)]">
              {mutation.error instanceof ApiError ? mutation.error.message : 'Something went wrong'}
            </p>
          )}
          <div className="flex justify-end">
            <Button type="submit" variant="primary" disabled={mutation.isPending || !canSubmit}>
              {skill ? 'Save skill' : 'Create skill'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
