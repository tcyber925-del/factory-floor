import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, Wrench } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import ConfirmDialog from '../components/ConfirmDialog';
import SkillDialog from '../components/SkillDialog';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import EmptyState from '../components/ui/EmptyState';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { ApiError, api, isUnauthorized } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { invalidateFactory, useFactory, useFactoryResource } from '../lib/queries';
import type { Agent, Skill } from '../lib/types';

export default function FactorySkills() {
  const { uid } = useParams();
  const factory = useFactory(uid);
  const skills = useFactoryResource<Skill>(uid, 'skills');
  const agents = useFactoryResource<Agent>(uid, 'agents');
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Skill | undefined>(undefined);
  const [pendingDelete, setPendingDelete] = useState<Skill | null>(null);

  const remove = useMutation({
    mutationFn: (skill: Skill) =>
      api<{ ok: boolean }>(`/api/app/factories/${uid}/skills/${skill.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidateFactory(queryClient, uid!);
      setPendingDelete(null);
      toast('Skill deleted');
    },
  });

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }

  const canEdit = atLeast(factory.data?.role ?? 'VIEWER', 'EDITOR');
  const agentList = agents.data?.agents ?? [];
  const all = skills.data?.skills ?? [];
  const factoryWide = all.filter((skill) => !skill.agentId);
  const agentSkills = all.filter((skill) => skill.agentId);
  const agentName = (id: string | null) => {
    const agent = agentList.find((entry) => entry.id === id);
    return agent ? agent.displayName || agent.name : 'Agent';
  };

  const renderCards = (list: Skill[], scopeLabel: (skill: Skill) => string) => (
    <ul className="mt-3 grid gap-3 lg:grid-cols-2">
      {list.map((skill) => (
        <li
          key={skill.id}
          className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-medium">{skill.name}</p>
              {skill.description && (
                <p className="mt-1 text-sm text-[var(--muted)]">{skill.description}</p>
              )}
            </div>
            <Badge>{scopeLabel(skill)}</Badge>
          </div>
          {canEdit && (
            <div className="mt-4 flex gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setEditing(skill);
                  setDialogOpen(true);
                }}
              >
                Edit
              </Button>
              <Button variant="danger" size="sm" onClick={() => setPendingDelete(skill)}>
                <Trash2 size={14} aria-hidden="true" /> Delete
              </Button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-semibold tracking-tight">Skills</h1>
          {canEdit && (
            <Button
              variant="primary"
              onClick={() => {
                setEditing(undefined);
                setDialogOpen(true);
              }}
            >
              <Plus size={16} aria-hidden="true" /> Add skill
            </Button>
          )}
        </div>

        {skills.isLoading && (
          <div className="mt-6 grid gap-3">
            <Skeleton height={96} />
            <Skeleton height={96} />
          </div>
        )}
        {skills.isError && !isUnauthorized(skills.error) && (
          <p className="mt-6 text-sm text-[var(--danger)]">
            {skills.error instanceof ApiError ? skills.error.message : 'Could not load skills.'}
          </p>
        )}

        {skills.data && all.length === 0 && (
          <div className="mt-6">
            <EmptyState
              icon={Wrench}
              title="No skills yet."
              description="Skills are reusable instructions an agent can load."
              action={
                canEdit ? (
                  <Button
                    variant="primary"
                    onClick={() => {
                      setEditing(undefined);
                      setDialogOpen(true);
                    }}
                  >
                    <Plus size={16} aria-hidden="true" /> Add skill
                  </Button>
                ) : undefined
              }
            />
          </div>
        )}

        {all.length > 0 && (
          <>
            <section className="mt-8">
              <h2 className="text-lg font-semibold tracking-tight">Factory-wide</h2>
              {factoryWide.length === 0 ? (
                <p className="mt-3 text-sm text-[var(--muted)]">No factory-wide skills.</p>
              ) : (
                renderCards(factoryWide, () => 'Factory-wide')
              )}
            </section>
            <section className="mt-8">
              <h2 className="text-lg font-semibold tracking-tight">Agent skills</h2>
              {agentSkills.length === 0 ? (
                <p className="mt-3 text-sm text-[var(--muted)]">No agent skills.</p>
              ) : (
                renderCards(agentSkills, (skill) => agentName(skill.agentId))
              )}
            </section>
          </>
        )}

        <SkillDialog
          uid={uid!}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          agents={agentList}
          skill={editing}
        />
        <ConfirmDialog
          open={Boolean(pendingDelete)}
          onOpenChange={(open) => !open && setPendingDelete(null)}
          title="Delete skill"
          description={`This permanently deletes the ${pendingDelete?.name ?? ''} skill.`}
          confirmLabel="Delete skill"
          tone="danger"
          pending={remove.isPending}
          onConfirm={() => pendingDelete && remove.mutate(pendingDelete)}
        />
      </main>
    </AppShell>
  );
}
