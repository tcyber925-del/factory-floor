import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import AppShell from '../components/AppShell';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import { FormField, inputClass } from '../components/ui/Field';
import { useToast } from '../components/ui/Toast';
import { ApiError, api } from '../lib/api';
import { atLeast, highestRole } from '../lib/permissions';
import { qk } from '../lib/queries';
import { useSession } from '../lib/session';
import type { FactoryDetail } from '../lib/types';

const STEPS = ['Repositories', 'Details', 'Agents and integrations'] as const;

const AGENT_OPTIONS = [
  ['TRIAGE', 'Triage'],
  ['SPEC', 'Spec'],
  ['IMPLEMENT', 'Implement'],
  ['REVIEW', 'Review'],
] as const;

const INTEGRATION_OPTIONS = [
  ['GITHUB', 'GitHub'],
  ['SLACK', 'Slack'],
  ['LINEAR', 'Linear'],
  ['JIRA', 'Jira'],
] as const;

interface RepositoryDraft {
  owner: string;
  name: string;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

export default function FactoryNew() {
  const me = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [step, setStep] = useState(0);
  const [repositories, setRepositories] = useState<RepositoryDraft[]>([{ owner: '', name: '' }]);
  const [name, setName] = useState('');
  const [alias, setAlias] = useState('');
  const [aliasEdited, setAliasEdited] = useState(false);
  const [description, setDescription] = useState('');
  const [selectedAgents, setSelectedAgents] = useState<string[]>([
    'FOREMAN',
    'TRIAGE',
    'SPEC',
    'IMPLEMENT',
    'REVIEW',
  ]);
  const [selectedIntegrations, setSelectedIntegrations] = useState<string[]>(['GITHUB']);

  const create = useMutation({
    mutationFn: () =>
      api<{ factory: FactoryDetail; role: string }>('/api/app/factories', {
        method: 'POST',
        body: JSON.stringify({
          name,
          alias: alias || undefined,
          description,
          repositories: repositories
            .filter((repo) => repo.owner.trim() && repo.name.trim())
            .map((repo, index) => ({
              owner: repo.owner.trim(),
              name: repo.name.trim(),
              codeForge: 'GITHUB',
              isPrimary: index === 0,
            })),
          agents: selectedAgents,
          integrations: selectedIntegrations,
          agentDefaults: { model: 'auto' },
        }),
      }),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: qk.factories });
      toast('Factory created');
      navigate(`/factories/${data.factory.uid}`);
    },
  });

  if (!atLeast(highestRole(me.user?.roles), 'EDITOR')) {
    return (
      <AppShell>
        <main className="mx-auto max-w-3xl p-6 sm:p-8">
          <section className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-6">
            <h1 className="text-lg font-semibold tracking-tight">New factory</h1>
            <p className="mt-2 text-sm text-[var(--muted)]">
              Only editors and admins can create factories.
            </p>
            <Link
              to="/"
              className="mt-4 inline-flex text-sm font-medium text-[var(--accent)] hover:underline"
            >
              Back to the inbox
            </Link>
          </section>
        </main>
      </AppShell>
    );
  }

  const canContinueFromRepositories = repositories.some(
    (repo) => repo.owner.trim() && repo.name.trim(),
  );

  const updateRepository = (index: number, patch: Partial<RepositoryDraft>) => {
    setRepositories((current) =>
      current.map((repo, position) => (position === index ? { ...repo, ...patch } : repo)),
    );
  };

  const toggle = (value: string, selected: string[], setSelected: (next: string[]) => void) => {
    setSelected(
      selected.includes(value)
        ? selected.filter((entry) => entry !== value)
        : [...selected, value],
    );
  };

  return (
    <AppShell>
      <main className="mx-auto max-w-3xl p-6 sm:p-8">
        <p className="mono text-xs uppercase tracking-[0.2em] text-[var(--muted)]">Factory</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">New factory</h1>

        <ol aria-label="Setup steps" className="mt-6 flex flex-wrap gap-2 text-sm">
          {STEPS.map((label, index) => (
            <li
              key={label}
              aria-current={index === step ? 'step' : undefined}
              className={`rounded-lg border px-3 py-1.5 ${
                index === step
                  ? 'border-[var(--accent)] bg-[var(--canvas)] font-medium'
                  : 'border-[var(--hairline)] text-[var(--muted)]'
              }`}
            >
              {index + 1}. {label}
            </li>
          ))}
        </ol>

        <section className="mt-6 rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-6">
          {step === 0 && (
            <div className="grid gap-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold tracking-tight">Repositories</h2>
                <Badge>GitHub</Badge>
              </div>
              <p className="text-sm text-[var(--muted)]">
                The first repository is the factory&apos;s primary repository.
              </p>
              {repositories.map((repo, index) => (
                <div key={index} className="grid gap-3 rounded-lg border border-[var(--hairline)] p-4 sm:grid-cols-2">
                  <FormField label="Owner" htmlFor={`repository-owner-${index}`}>
                    <input
                      id={`repository-owner-${index}`}
                      className={inputClass}
                      value={repo.owner}
                      onChange={(event) => updateRepository(index, { owner: event.target.value })}
                    />
                  </FormField>
                  <FormField label="Repository" htmlFor={`repository-name-${index}`}>
                    <input
                      id={`repository-name-${index}`}
                      className={inputClass}
                      value={repo.name}
                      onChange={(event) => updateRepository(index, { name: event.target.value })}
                    />
                  </FormField>
                  {repositories.length > 1 && (
                    <div className="sm:col-span-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Remove repository ${index + 1}`}
                        onClick={() =>
                          setRepositories((current) =>
                            current.filter((_, position) => position !== index),
                          )
                        }
                      >
                        <Trash2 size={14} aria-hidden="true" /> Remove
                      </Button>
                    </div>
                  )}
                </div>
              ))}
              <div>
                <Button
                  variant="secondary"
                  onClick={() =>
                    setRepositories((current) => [...current, { owner: '', name: '' }])
                  }
                >
                  <Plus size={14} aria-hidden="true" /> Add repository
                </Button>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="grid gap-4">
              <h2 className="text-base font-semibold tracking-tight">Details</h2>
              <FormField label="Factory name" htmlFor="factory-name">
                <input
                  id="factory-name"
                  className={inputClass}
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                    if (!aliasEdited) setAlias(slugify(event.target.value));
                  }}
                />
              </FormField>
              <FormField label="Alias" htmlFor="factory-alias" hint="Used in URLs and mentions.">
                <div className="flex items-center gap-2">
                  <span className="mono text-sm text-[var(--muted)]">@</span>
                  <input
                    id="factory-alias"
                    className={inputClass}
                    value={alias}
                    onChange={(event) => {
                      setAliasEdited(true);
                      setAlias(event.target.value);
                    }}
                  />
                </div>
              </FormField>
              <FormField label="Description" htmlFor="factory-description">
                <textarea
                  id="factory-description"
                  rows={3}
                  className={inputClass}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </FormField>
            </div>
          )}

          {step === 2 && (
            <div className="grid gap-6">
              <div className="grid gap-3">
                <h2 className="text-base font-semibold tracking-tight">Agents</h2>
                <label htmlFor="agent-foreman" className="flex items-center gap-2 text-sm">
                  <input id="agent-foreman" type="checkbox" checked disabled />
                  Foreman
                </label>
                <p className="text-xs text-[var(--muted)]">
                  Every factory has exactly one Foreman.
                </p>
                {AGENT_OPTIONS.map(([value, label]) => (
                  <label key={value} htmlFor={`agent-${value.toLowerCase()}`} className="flex items-center gap-2 text-sm">
                    <input
                      id={`agent-${value.toLowerCase()}`}
                      type="checkbox"
                      checked={selectedAgents.includes(value)}
                      onChange={() => toggle(value, selectedAgents, setSelectedAgents)}
                    />
                    {label}
                  </label>
                ))}
              </div>
              <div className="grid gap-3">
                <h2 className="text-base font-semibold tracking-tight">Integrations</h2>
                {INTEGRATION_OPTIONS.map(([value, label]) => (
                  <label key={value} htmlFor={`integration-${value.toLowerCase()}`} className="flex items-center gap-2 text-sm">
                    <input
                      id={`integration-${value.toLowerCase()}`}
                      type="checkbox"
                      checked={selectedIntegrations.includes(value)}
                      onChange={() => toggle(value, selectedIntegrations, setSelectedIntegrations)}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </div>
          )}

          {create.isError && (
            <p className="mt-4 text-sm text-[var(--danger)]">
              {create.error instanceof ApiError ? create.error.message : 'Something went wrong'}
            </p>
          )}

          <div className="mt-6 flex justify-between gap-2">
            <div>
              {step > 0 && (
                <Button variant="secondary" onClick={() => setStep((current) => current - 1)}>
                  Back
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              {step < 2 && (
                <Button
                  variant="primary"
                  onClick={() => setStep((current) => current + 1)}
                  disabled={step === 0 && !canContinueFromRepositories}
                >
                  Continue
                </Button>
              )}
              {step === 2 && (
                <Button
                  variant="primary"
                  onClick={() => create.mutate()}
                  disabled={create.isPending}
                >
                  {create.isPending ? 'Creating…' : 'Create factory'}
                </Button>
              )}
            </div>
          </div>
        </section>
      </main>
    </AppShell>
  );
}
