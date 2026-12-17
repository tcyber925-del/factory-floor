import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as Tabs from '@radix-ui/react-tabs';
import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import AgentTools from '../components/AgentTools';
import ConfirmDialog from '../components/ConfirmDialog';
import SkillDialog from '../components/SkillDialog';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import { FormField, inputClass } from '../components/ui/Field';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { draftFromAgent, modelSelectionPatch, type AgentDraft } from '../lib/agent-draft';
import { ApiError, api, isUnauthorized } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { invalidateFactory, useFactory, useFactoryResource } from '../lib/queries';
import type { Agent, AgentType, Environment, Runner, RouterConfig, Skill } from '../lib/types';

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

export default function FactoryAgent() {
  const { uid, name } = useParams();
  const factory = useFactory(uid);
  const agents = useFactoryResource<Agent>(uid, 'agents');
  const skills = useFactoryResource<Skill>(uid, 'skills');
  const routers = useFactoryResource<RouterConfig>(uid, 'routers');
  const runners = useFactoryResource<Runner>(uid, 'runners');
  const environments = useFactoryResource<Environment>(uid, 'environments');
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const agent = (agents.data?.agents ?? []).find((entry) => entry.name === name);
  const [draft, setDraft] = useState<AgentDraft | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [skillDialogOpen, setSkillDialogOpen] = useState(false);

  useEffect(() => {
    if (agent) setDraft(draftFromAgent(agent));
  }, [agent?.id]);

  const update = <K extends keyof AgentDraft>(key: K, value: AgentDraft[K]) =>
    setDraft((current) => (current ? { ...current, [key]: value } : current));

  const save = useMutation({
    mutationFn: () => {
      if (!agent || !draft) throw new Error('no agent');
      return api<{ agent: Agent }>(`/api/app/factories/${uid}/agents/${agent.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: draft.displayName.trim() || undefined,
          agentType: draft.agentType,
          description: draft.description.trim() || undefined,
          instructions: draft.instructions,
          ...modelSelectionPatch(draft.mode, draft.model, draft.harness),
          runnerId: draft.runnerId || undefined,
          environmentId: draft.environmentId || undefined,
          enabled: draft.enabled,
          isDefault: draft.isDefault,
        }),
      });
    },
    onSuccess: () => {
      invalidateFactory(queryClient, uid!);
      toast('Agent updated');
    },
  });

  const remove = useMutation({
    mutationFn: () => {
      if (!agent) throw new Error('no agent');
      return api<{ ok: boolean }>(`/api/app/factories/${uid}/agents/${agent.id}`, {
        method: 'DELETE',
      });
    },
    onSuccess: () => {
      invalidateFactory(queryClient, uid!);
      toast('Agent deleted');
      window.history.back();
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }

  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'EDITOR');
  const agentSkills = (skills.data?.skills ?? []).filter((skill) => skill.agentId === agent?.id);

  return (
    <AppShell>
      <main className="mx-auto max-w-4xl p-6 sm:p-8">
        {agents.isLoading && (
          <div className="grid gap-3">
            <Skeleton height={36} />
            <Skeleton height={96} />
          </div>
        )}

        {agents.data && !agent && <p className="text-sm text-[var(--muted)]">Agent not found.</p>}

        {agent && draft && (
          <>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h1 className="text-3xl font-semibold tracking-tight">
                  {agent.displayName || agent.name}
                </h1>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Badge>{AGENT_TYPE_LABELS[agent.agentType]}</Badge>
                  <Badge>{agent.enabled ? 'Enabled' : 'Disabled'}</Badge>
                </div>
              </div>
            </div>

            <Tabs.Root defaultValue="prompt" className="mt-6">
              <Tabs.List
                aria-label="Agent sections"
                className="flex gap-1 border-b border-[var(--hairline)]"
              >
                <Tabs.Trigger
                  value="prompt"
                  className="rounded-t-lg px-3 py-2 text-sm data-[state=active]:border-b-2 data-[state=active]:border-[var(--accent)] data-[state=active]:font-medium"
                >
                  Prompt
                </Tabs.Trigger>
                <Tabs.Trigger
                  value="tools"
                  className="rounded-t-lg px-3 py-2 text-sm data-[state=active]:border-b-2 data-[state=active]:border-[var(--accent)] data-[state=active]:font-medium"
                >
                  Tools
                </Tabs.Trigger>
                <Tabs.Trigger
                  value="skills"
                  className="rounded-t-lg px-3 py-2 text-sm data-[state=active]:border-b-2 data-[state=active]:border-[var(--accent)] data-[state=active]:font-medium"
                >
                  Skills
                </Tabs.Trigger>
              </Tabs.List>

              <Tabs.Content value="prompt" className="pt-6">
                <form
                  className="grid gap-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (canEdit) save.mutate();
                  }}
                >
                  <p className="mono text-xs text-[var(--muted)]">name: {agent.name}</p>
                  <FormField label="Display name" htmlFor="agent-detail-display-name">
                    <input
                      id="agent-detail-display-name"
                      className={inputClass}
                      value={draft.displayName}
                      disabled={!canEdit}
                      onChange={(event) => update('displayName', event.target.value)}
                    />
                  </FormField>
                  <FormField label="Agent type" htmlFor="agent-detail-type">
                    <select
                      id="agent-detail-type"
                      className={inputClass}
                      value={draft.agentType}
                      disabled={!canEdit}
                      onChange={(event) => update('agentType', event.target.value as AgentType)}
                    >
                      {AGENT_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {AGENT_TYPE_LABELS[type]}
                        </option>
                      ))}
                    </select>
                  </FormField>
                  <FormField label="Description" htmlFor="agent-detail-description">
                    <input
                      id="agent-detail-description"
                      className={inputClass}
                      value={draft.description}
                      disabled={!canEdit}
                      onChange={(event) => update('description', event.target.value)}
                    />
                  </FormField>
                  <FormField label="Instructions" htmlFor="agent-detail-instructions">
                    <textarea
                      id="agent-detail-instructions"
                      rows={12}
                      className={inputClass}
                      value={draft.instructions}
                      disabled={!canEdit}
                      onChange={(event) => update('instructions', event.target.value)}
                    />
                  </FormField>

                  <fieldset className="grid gap-3">
                    <legend className="text-sm font-medium">Model or harness</legend>
                    <div className="flex flex-wrap gap-4 text-sm">
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="detail-mode"
                          checked={draft.mode === 'inherit'}
                          disabled={!canEdit}
                          onChange={() => update('mode', 'inherit')}
                        />
                        Inherit defaults
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="detail-mode"
                          checked={draft.mode === 'model'}
                          disabled={!canEdit}
                          onChange={() => update('mode', 'model')}
                        />
                        Model
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="detail-mode"
                          checked={draft.mode === 'harness'}
                          disabled={!canEdit}
                          onChange={() => update('mode', 'harness')}
                        />
                        Harness
                      </label>
                    </div>
                    {draft.mode === 'inherit' ? (
                      <p className="text-sm text-[var(--muted)]">
                        Uses the factory's default model or harness.
                      </p>
                    ) : draft.mode === 'model' ? (
                      <select
                        aria-label="Model"
                        className={inputClass}
                        value={draft.model}
                        disabled={!canEdit}
                        onChange={(event) => update('model', event.target.value)}
                      >
                        {[...MODEL_OPTIONS, ...(routers.data?.routers ?? []).map((r) => r.name)].map(
                          (option) => (
                            <option key={option} value={option}>
                              {option}
                            </option>
                          ),
                        )}
                      </select>
                    ) : (
                      <select
                        aria-label="Harness"
                        className={inputClass}
                        value={draft.harness}
                        disabled={!canEdit}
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

                  <FormField label="Runner" htmlFor="agent-detail-runner">
                    <select
                      id="agent-detail-runner"
                      className={inputClass}
                      value={draft.runnerId}
                      disabled={!canEdit}
                      onChange={(event) => update('runnerId', event.target.value)}
                    >
                      <option value="">None</option>
                      {(runners.data?.runners ?? []).map((runner) => (
                        <option key={runner.id} value={runner.id}>
                          {runner.name}
                        </option>
                      ))}
                    </select>
                  </FormField>
                  <FormField label="Environment" htmlFor="agent-detail-environment">
                    <select
                      id="agent-detail-environment"
                      className={inputClass}
                      value={draft.environmentId}
                      disabled={!canEdit}
                      onChange={(event) => update('environmentId', event.target.value)}
                    >
                      <option value="">None</option>
                      {(environments.data?.environments ?? []).map((environment) => (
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
                      disabled={!canEdit}
                      onChange={(event) => update('enabled', event.target.checked)}
                    />
                    Enabled
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={draft.isDefault}
                      disabled={!canEdit}
                      onChange={(event) => update('isDefault', event.target.checked)}
                    />
                    Default agent
                  </label>

                  {save.isError && (
                    <p className="text-sm text-[var(--danger)]">
                      {save.error instanceof ApiError ? save.error.message : 'Something went wrong'}
                    </p>
                  )}

                  {canEdit && (
                    <div className="flex items-center justify-between">
                      {agent.agentType === 'FOREMAN' ? (
                        <p className="text-sm text-[var(--muted)]">The Foreman cannot be deleted.</p>
                      ) : (
                        <Button type="button" variant="danger" onClick={() => setDeleteOpen(true)}>
                          <Trash2 size={14} aria-hidden="true" /> Delete agent
                        </Button>
                      )}
                      <Button type="submit" variant="primary" disabled={save.isPending}>
                        Save agent
                      </Button>
                    </div>
                  )}
                </form>
              </Tabs.Content>

              <Tabs.Content value="tools" className="pt-6">
                <AgentTools factoryUid={uid!} agentId={agent.id} canEdit={canEdit} />
              </Tabs.Content>

              <Tabs.Content value="skills" className="pt-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-lg font-semibold tracking-tight">Skills</h2>
                  {canEdit && (
                    <Button variant="secondary" onClick={() => setSkillDialogOpen(true)}>
                      <Plus size={14} aria-hidden="true" /> Add agent skill
                    </Button>
                  )}
                </div>
                {agentSkills.length === 0 ? (
                  <p className="mt-3 text-sm text-[var(--muted)]">No skills for this agent yet.</p>
                ) : (
                  <ul className="mt-3 grid gap-3">
                    {agentSkills.map((skill) => (
                      <li
                        key={skill.id}
                        className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-4"
                      >
                        <p className="text-sm font-medium">{skill.name}</p>
                        {skill.description && (
                          <p className="mt-1 text-sm text-[var(--muted)]">{skill.description}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <Link
                  to={`/factories/${uid}/skills`}
                  className="mt-4 inline-flex text-sm font-medium text-[var(--accent)]"
                >
                  Manage factory-wide skills
                </Link>
              </Tabs.Content>
            </Tabs.Root>

            <ConfirmDialog
              open={deleteOpen}
              onOpenChange={setDeleteOpen}
              title="Delete agent"
              description={`This permanently deletes ${agent.displayName || agent.name} and its configuration.`}
              confirmLabel="Delete agent"
              tone="danger"
              pending={remove.isPending}
              onConfirm={() => remove.mutate()}
            />
            <SkillDialog
              uid={uid!}
              open={skillDialogOpen}
              onOpenChange={setSkillDialogOpen}
              agents={agents.data?.agents ?? []}
              defaultAgentId={agent.id}
              lockScope
            />
          </>
        )}
      </main>
    </AppShell>
  );
}
