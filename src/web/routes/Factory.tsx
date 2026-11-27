import { useQuery } from '@tanstack/react-query';
import {
  BookOpen,
  Boxes,
  Cpu,
  FileCog,
  Inbox,
  GitBranch,
  KeyRound,
  Layers,
  Plug,
  Route,
  Settings,
  ShieldCheck,
  Users,
  Webhook,
  Wrench,
} from 'lucide-react';
import { Navigate, useParams } from 'react-router-dom';
import { Link } from 'react-router-dom';
import AppShell from '../components/AppShell';
import IntakeSummary from '../components/IntakeSummary';
import WorkItemRow from '../components/WorkItemRow';
import Skeleton from '../components/ui/Skeleton';
import { ApiError, api, isUnauthorized, roleLabel } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { qk, useAutomations, useFactory, useFactoryResource, useWebhooks } from '../lib/queries';
import type { Agent, ConfigCheck, Repository, Runner, WorkItem, WorkItemStage } from '../lib/types';

const STAGES: WorkItemStage[] = ['TRIAGE', 'SPEC', 'IMPLEMENT', 'REVIEW', 'COMPLETE'];
const STAGE_LABELS: Record<string, string> = {
  TRIAGE: 'Triage',
  SPEC: 'Spec',
  IMPLEMENT: 'Implement',
  REVIEW: 'Review',
  COMPLETE: 'Complete',
};
const STAGE_BARS: Record<string, string> = {
  TRIAGE: 'bg-[var(--triage-bg)]',
  SPEC: 'bg-[var(--spec-bg)]',
  IMPLEMENT: 'bg-[var(--implement-bg)]',
  REVIEW: 'bg-[var(--review-bg)]',
  COMPLETE: 'bg-[var(--verify-bg)]',
};

const CONFIG_LINKS = [
  ['automations', 'Automations', Inbox],
  ['webhooks', 'Webhooks', Webhook],
  ['agents', 'Agents', Users],
  ['routers', 'Routers', Route],
  ['runners', 'Runners', Cpu],
  ['environments', 'Environments', Layers],
  ['skills', 'Skills', Wrench],
  ['secrets', 'Secrets', KeyRound],
  ['mcp', 'MCP', Plug],
  ['integrations', 'Integrations', Boxes],
  ['definition', 'Definition', FileCog],
  ['settings', 'Settings', Settings],
] as const;

function StatCard({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
      <p className="mono text-[10px] uppercase tracking-[0.18em] text-[var(--muted)]">{label}</p>
      <p className="mt-2 text-2xl font-semibold tracking-tight">{value}</p>
    </div>
  );
}

export default function FactoryPage() {
  const { uid } = useParams();
  const factory = useFactory(uid);
  const agents = useFactoryResource<Agent>(uid, 'agents');
  const repositories = useFactoryResource<Repository>(uid, 'repositories');
  const runners = useFactoryResource<Runner>(uid, 'runners');
  const items = useQuery({
    queryKey: qk.workItems(uid),
    queryFn: () =>
      api<{ workItems: WorkItem[]; counts: Record<string, number> }>(
        `/api/app/work-items?limit=200&factory=${uid}`,
      ),
    enabled: Boolean(uid),
  });
  const automations = useAutomations(uid);
  const webhooks = useWebhooks(uid);
  const definition = useQuery({
    queryKey: qk.resource(uid ?? '', 'definition'),
    queryFn: () =>
      api<{ files: { path: string; content: string }[]; check: ConfigCheck | null }>(
        `/api/app/factories/${uid}/definition`,
      ),
    enabled: Boolean(uid),
  });

  // A 401 means the session is gone: the user belongs on the login page, not
  // in front of a load error that would look like a missing factory.
  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }

  const openCount = ['active', 'waiting', 'blocked', 'failed'].reduce(
    (total, group) => total + (items.data?.counts[group] ?? 0),
    0,
  );
  const stageCounts = STAGES.map((stage) => ({
    stage,
    count: (items.data?.workItems ?? []).filter((item) => item.stage === stage).length,
  }));
  const stageMax = Math.max(1, ...stageCounts.map((entry) => entry.count));
  const recent = [...(items.data?.workItems ?? [])]
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 5);

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-6 sm:p-8">
        {factory.isLoading && (
          <div className="grid gap-3">
            <Skeleton height={36} />
            <Skeleton height={96} />
          </div>
        )}
        {factory.isError && !isUnauthorized(factory.error) && (
          <p className="text-sm text-[var(--danger)]">Factory not found or unavailable.</p>
        )}

        {factory.data && (
          <>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="mono text-xs uppercase tracking-[0.2em] text-[var(--muted)]">
                  Factory
                </p>
                <h1 className="mt-2 text-3xl font-semibold tracking-tight">
                  {factory.data.factory.name}
                </h1>
                <p className="mono mt-1 text-xs text-[var(--muted)]">
                  {factory.data.factory.alias}
                </p>
                <p className="mt-2 max-w-2xl text-sm text-[var(--muted)]">
                  {factory.data.factory.description}
                </p>
              </div>
              <span className="mono rounded-full border border-[var(--hairline)] bg-[var(--panel)] px-3 py-1 text-xs uppercase tracking-[0.12em] text-[var(--muted)]">
                {roleLabel(factory.data.role)}
              </span>
            </div>

            <section className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard label="Open work items" value={openCount} />
              <StatCard label="Agents" value={agents.data?.agents?.length ?? 0} />
              <StatCard label="Repositories" value={repositories.data?.repositories?.length ?? 0} />
              <StatCard label="Runners" value={runners.data?.runners?.length ?? 0} />
            </section>

            <section className="mt-6 grid gap-3 lg:grid-cols-2">
              <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
                  <ShieldCheck size={16} aria-hidden="true" /> Definition health
                </h2>
                {definition.isLoading && <Skeleton height={40} className="mt-3" />}
                {definition.isError && (
                  <p className="mt-3 text-sm text-[var(--danger)]">
                    {definition.error instanceof ApiError
                      ? definition.error.message
                      : 'Could not load the definition.'}
                  </p>
                )}
                {definition.data && (
                  <div className="mt-3 grid gap-2 text-sm">
                    <p>
                      Last check:{' '}
                      <span className="font-medium">
                        {definition.data.check ? definition.data.check.status : 'Not run yet'}
                      </span>
                    </p>
                    {definition.data.check && (
                      <p className="text-[var(--muted)]">
                        {formatDateTime(definition.data.check.createdAt)}
                        {definition.data.check.commitSha && (
                          <>
                            {' · '}
                            <span className="mono">
                              {definition.data.check.commitSha.slice(0, 7)}
                            </span>
                          </>
                        )}
                      </p>
                    )}
                    <p className="text-[var(--muted)]">{definition.data.files.length} files</p>
                    <Link
                      to={`/factories/${uid}/definition`}
                      className="mt-1 inline-flex items-center gap-1.5 text-sm font-medium text-[var(--accent)]"
                    >
                      <GitBranch size={14} aria-hidden="true" /> Open definition
                    </Link>
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
                  <BookOpen size={16} aria-hidden="true" /> Stages
                </h2>
                <div className="mt-3 grid gap-2">
                  {stageCounts.map(({ stage, count }) => (
                    <div key={stage} className="grid gap-1">
                      <div className="flex items-center justify-between text-xs">
                        <span>{STAGE_LABELS[stage]}</span>
                        <span className="text-[var(--muted)]">{count}</span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-[var(--canvas)]">
                        <div
                          className={`h-full rounded-full ${STAGE_BARS[stage]}`}
                          style={{ width: `${Math.round((count / stageMax) * 100)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            <section className="mt-8">
              <h2 className="text-lg font-semibold tracking-tight">Recent work</h2>
              {items.isLoading && (
                <div className="mt-3 grid gap-3">
                  <Skeleton height={72} />
                  <Skeleton height={72} />
                </div>
              )}
              {items.isError && !isUnauthorized(items.error) && (
                <p className="mt-3 text-sm text-[var(--danger)]">Could not load work items.</p>
              )}
              {items.data && recent.length === 0 && (
                <p className="mt-3 text-sm text-[var(--muted)]">No work items yet.</p>
              )}
              {items.data && recent.length > 0 && (
                <div className="mt-3 grid gap-3">
                  {recent.map((item) => (
                    <WorkItemRow key={item.id} item={item} />
                  ))}
                </div>
              )}
            </section>

            <section className="mt-8">
              <IntakeSummary
                uid={uid ?? ''}
                automations={automations.data?.automations ?? []}
                endpoints={webhooks.data?.endpoints ?? []}
              />
            </section>

            <section className="mt-8">
              <h2 className="text-lg font-semibold tracking-tight">Configuration</h2>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {CONFIG_LINKS.map(([path, label, Icon]) => (
                  <Link
                    key={path}
                    to={`/factories/${uid}/${path}`}
                    className="flex items-center gap-3 rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-4 text-sm hover:border-[var(--accent)]"
                  >
                    <Icon size={16} className="text-[var(--muted)]" aria-hidden="true" />
                    {label}
                  </Link>
                ))}
              </div>
            </section>
          </>
        )}
      </main>
    </AppShell>
  );
}
