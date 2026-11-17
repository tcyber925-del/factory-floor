import { Bot, Plus } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import AgentDialog from '../components/AgentDialog';
import AgentTile from '../components/AgentTile';
import AppShell from '../components/AppShell';
import Button from '../components/ui/Button';
import EmptyState from '../components/ui/EmptyState';
import Skeleton from '../components/ui/Skeleton';
import { ApiError, isUnauthorized } from '../lib/api';
import { atLeast } from '../lib/permissions';
import { useFactory, useFactoryResource } from '../lib/queries';
import type { Agent, AgentType, Environment, Runner, RouterConfig } from '../lib/types';

const GROUP_ORDER: AgentType[] = [
  'FOREMAN',
  'TRIAGE',
  'SPEC',
  'IMPLEMENT',
  'REVIEW',
  'VERIFY',
  'CUSTOM',
];

const GROUP_LABELS: Record<AgentType, string> = {
  FOREMAN: 'Foreman',
  TRIAGE: 'Triage agents',
  SPEC: 'Spec agents',
  IMPLEMENT: 'Implement agents',
  REVIEW: 'Review agents',
  VERIFY: 'Verify agents',
  CUSTOM: 'Custom agents',
};

export default function FactoryAgents() {
  const { uid } = useParams();
  const factory = useFactory(uid);
  const agents = useFactoryResource<Agent>(uid, 'agents');
  const routers = useFactoryResource<RouterConfig>(uid, 'routers');
  const runners = useFactoryResource<Runner>(uid, 'runners');
  const environments = useFactoryResource<Environment>(uid, 'environments');
  const [dialogOpen, setDialogOpen] = useState(false);

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }

  const role = factory.data?.role ?? 'VIEWER';
  const canEdit = atLeast(role, 'EDITOR');
  const list = agents.data?.agents ?? [];
  const groups = GROUP_ORDER.map((type) => ({
    type,
    agents: list.filter((agent) => agent.agentType === type),
  })).filter((group) => group.agents.length > 0);

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-semibold tracking-tight">Agents</h1>
          {canEdit && (
            <Button variant="primary" onClick={() => setDialogOpen(true)}>
              <Plus size={16} aria-hidden="true" /> Add agent
            </Button>
          )}
        </div>

        {agents.isLoading && (
          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            <Skeleton height={96} />
            <Skeleton height={96} />
          </div>
        )}
        {agents.isError && !isUnauthorized(agents.error) && (
          <p className="mt-6 text-sm text-[var(--danger)]">
            {agents.error instanceof ApiError ? agents.error.message : 'Could not load agents.'}
          </p>
        )}

        {agents.data && list.length === 0 && (
          <div className="mt-6">
            <EmptyState
              icon={Bot}
              title="No agents yet."
              description="Add the agents that will do the work in this factory."
              action={
                canEdit ? (
                  <Button variant="primary" onClick={() => setDialogOpen(true)}>
                    <Plus size={16} aria-hidden="true" /> Add agent
                  </Button>
                ) : undefined
              }
            />
          </div>
        )}

        {groups.map((group) => (
          <section key={group.type} className="mt-8">
            <h2 className="text-lg font-semibold tracking-tight">{GROUP_LABELS[group.type]}</h2>
            <div
              className={
                group.type === 'FOREMAN'
                  ? 'mt-3'
                  : 'mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3'
              }
            >
              {group.agents.map((agent) => (
                <AgentTile key={agent.id} agent={agent} factoryUid={uid!} />
              ))}
            </div>
          </section>
        ))}

        <AgentDialog
          uid={uid!}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          routers={routers.data?.routers ?? []}
          runners={runners.data?.runners ?? []}
          environments={environments.data?.environments ?? []}
        />
      </main>
    </AppShell>
  );
}
