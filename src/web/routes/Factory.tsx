import { useQuery } from '@tanstack/react-query';
import {
  BarChart3,
  BookOpen,
  Boxes,
  Cpu,
  FileCog,
  Gauge,
  Inbox,
  GitBranch,
  KeyRound,
  Layers,
  Lightbulb,
  Plug,
  Route,
  Settings,
  ShieldCheck,
  Users,
  Webhook,
  Wrench,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import CycleTimeChart from '../components/CycleTimeChart';
import IntakeSummary from '../components/IntakeSummary';
import MetricCards from '../components/MetricCards';
import RunBreakdownChart from '../components/RunBreakdownChart';
import ScorerCard from '../components/ScorerCard';
import TopPrsTable from '../components/TopPrsTable';
import WorkItemRow from '../components/WorkItemRow';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import { inputClass } from '../components/ui/Field';
import Skeleton from '../components/ui/Skeleton';
import { ApiError, api, isUnauthorized, roleLabel } from '../lib/api';
import { formatDateTime } from '../lib/format';
import {
  qk,
  useAutomations,
  useFactory,
  useFactoryResource,
  useMetrics,
  useWebhooks,
} from '../lib/queries';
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
  ['scorers', 'Scorers', Gauge],
  ['benchmarks', 'Benchmarks', BarChart3],
  ['self-improvement', 'Self-improvement', Lightbulb],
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
  const [searchParams, setSearchParams] = useSearchParams();
  const fromParam = searchParams.get('from') ?? '';
  const toParam = searchParams.get('to') ?? '';
  const [fromDraft, setFromDraft] = useState(fromParam);
  const [toDraft, setToDraft] = useState(toParam);
  useEffect(() => {
    setFromDraft(fromParam);
    setToDraft(toParam);
  }, [fromParam, toParam]);
  const metrics = useMetrics(uid, {
    from: fromParam || undefined,
    to: toParam || undefined,
  });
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

            <section className="mt-6" aria-labelledby="measurement-heading">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 id="measurement-heading" className="text-lg font-semibold tracking-tight">
                    Measurement
                  </h2>
                  <p className="text-xs text-[var(--muted)]">
                    Every number below is the metrics endpoint's value for the requested range.
                  </p>
                </div>
                <form
                  className="flex flex-wrap items-end gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const next = new URLSearchParams(searchParams);
                    if (fromDraft) next.set('from', fromDraft);
                    else next.delete('from');
                    if (toDraft) next.set('to', toDraft);
                    else next.delete('to');
                    setSearchParams(next);
                  }}
                >
                  <label className="grid gap-1 text-xs text-[var(--muted)]">
                    From
                    <input
                      type="date"
                      aria-label="Metrics from date"
                      className={inputClass}
                      value={fromDraft}
                      onChange={(event) => setFromDraft(event.target.value)}
                    />
                  </label>
                  <label className="grid gap-1 text-xs text-[var(--muted)]">
                    To
                    <input
                      type="date"
                      aria-label="Metrics to date"
                      className={inputClass}
                      value={toDraft}
                      onChange={(event) => setToDraft(event.target.value)}
                    />
                  </label>
                  <Button type="submit" size="sm">
                    Apply
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setFromDraft('');
                      setToDraft('');
                      setSearchParams(new URLSearchParams());
                    }}
                  >
                    Reset
                  </Button>
                </form>
              </div>

              {metrics.isLoading && (
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  <Skeleton height={96} />
                  <Skeleton height={96} />
                  <Skeleton height={96} />
                </div>
              )}
              {metrics.isError && !isUnauthorized(metrics.error) && (
                <p className="mt-3 text-sm text-[var(--danger)]">
                  {metrics.error instanceof ApiError
                    ? metrics.error.message
                    : 'Could not load metrics.'}
                </p>
              )}
              {metrics.data && (
                <div className="mt-3 grid gap-4">
                  <MetricCards metrics={metrics.data.metrics} />

                  <div className="grid gap-4 lg:grid-cols-2">
                    <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                      <h3 className="text-sm font-semibold tracking-tight">Run breakdown</h3>
                      <div className="mt-3">
                        <RunBreakdownChart
                          breakdown={metrics.data.metrics.runBreakdown}
                          totalRuns={metrics.data.metrics.totalRuns}
                        />
                      </div>
                    </div>
                    <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                      <h3 className="text-sm font-semibold tracking-tight">Cycle time</h3>
                      <div className="mt-3">
                        <CycleTimeChart cycleTime={metrics.data.metrics.cycleTime} />
                      </div>
                    </div>
                  </div>

                  <div className="grid gap-4 lg:grid-cols-2">
                    <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                      <h3 className="text-sm font-semibold tracking-tight">Most expensive PRs</h3>
                      <div className="mt-3">
                        <TopPrsTable prs={metrics.data.metrics.mostExpensivePrs} />
                      </div>
                    </div>
                    <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                      <div className="flex items-baseline justify-between gap-2">
                        <h3 className="text-sm font-semibold tracking-tight">Scorers</h3>
                        <Link
                          to={`/factories/${uid}/scorers`}
                          className="text-xs font-medium text-[var(--accent)] hover:underline"
                        >
                          All scorers
                        </Link>
                      </div>
                      <div data-testid="dashboard-scorers" className="mt-3 grid gap-3">
                        {metrics.data.metrics.scorerCards.length === 0 ? (
                          <p className="text-sm text-[var(--muted)]">No scorer results yet.</p>
                        ) : (
                          metrics.data.metrics.scorerCards.map((card) => (
                            <ScorerCard
                              key={card.scorerUid}
                              card={card}
                              href={`/factories/${uid}/scorers/${card.scorerUid}`}
                            />
                          ))
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                    <div className="flex items-baseline justify-between gap-2">
                      <h3 className="text-sm font-semibold tracking-tight">Self-improvement PRs</h3>
                      <Link
                        to={`/factories/${uid}/self-improvement`}
                        className="text-xs font-medium text-[var(--accent)] hover:underline"
                      >
                        All proposals
                      </Link>
                    </div>
                    <div data-testid="dashboard-self-improvement" className="mt-3">
                      {metrics.data.metrics.selfImprovementPrs.length === 0 ? (
                        <p className="text-sm text-[var(--muted)]">
                          No self-improvement PRs.
                        </p>
                      ) : (
                        <ul className="grid gap-2">
                          {metrics.data.metrics.selfImprovementPrs.map((proposal) => (
                            <li
                              key={proposal.uid}
                              className="flex flex-wrap items-center gap-2 text-sm"
                            >
                              <Badge>{proposal.status}</Badge>
                              <span>{proposal.summary}</span>
                              {proposal.pullRequest && (
                                <span className="mono text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                                  PR #{proposal.pullRequest.number}
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>

                  <p className="mono text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                    Series {metrics.data.seriesSource} · {metrics.data.range.from} →{' '}
                    {metrics.data.range.to}
                  </p>
                </div>
              )}
            </section>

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
