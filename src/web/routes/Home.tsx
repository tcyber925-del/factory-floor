import { useQuery } from '@tanstack/react-query';
import { Inbox } from 'lucide-react';
import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import AppShell from '../components/AppShell';
import NewWorkItemButton from '../components/NewWorkItemButton';
import WorkItemRow from '../components/WorkItemRow';
import Button from '../components/ui/Button';
import AttentionList from '../components/AttentionList';
import EmptyState from '../components/ui/EmptyState';
import { inputClass } from '../components/ui/Field';
import Skeleton from '../components/ui/Skeleton';
import { api, isUnauthorized, roleLabel } from '../lib/api';
import { atLeast, highestRole } from '../lib/permissions';
import { qk, useFactories } from '../lib/queries';
import { useSession } from '../lib/session';
import type { WorkItem } from '../lib/types';

type Group = 'waiting' | 'active' | 'blocked' | 'failed' | 'complete';
type Filter = Group | 'all';

const GROUP_ORDER: Group[] = ['waiting', 'active', 'blocked', 'failed', 'complete'];
const GROUP_LABELS: Record<Group, string> = {
  waiting: 'Waiting',
  active: 'Active',
  blocked: 'Blocked',
  failed: 'Failed',
  complete: 'Complete',
};

/** Status wins over checkpoint: a blocked item with an open question is Blocked, not Waiting. */
function groupOf(item: WorkItem): Group {
  if (item.status === 'BLOCKED') return 'blocked';
  if (item.status === 'FAILED') return 'failed';
  if (item.status === 'COMPLETE' || item.status === 'CANCELLED') return 'complete';
  if (item.status === 'WAITING_ON_HUMAN') return 'waiting';
  return 'active';
}

function MetricCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-4">
      <p className="mono text-[10px] uppercase tracking-[0.18em] text-[var(--muted)]">{label}</p>
      <p className="mt-2 text-2xl font-semibold tracking-tight">{value}</p>
    </div>
  );
}

export default function Home() {
  const me = useSession();
  const factories = useFactories();
  const [factory, setFactory] = useState('');
  const [group, setGroup] = useState<Filter>('all');

  const items = useQuery({
    queryKey: qk.workItems(factory || undefined),
    queryFn: () =>
      api<{ workItems: WorkItem[]; counts: Record<string, number> }>(
        `/api/app/work-items?limit=200${factory ? `&factory=${encodeURIComponent(factory)}` : ''}`,
      ),
  });

  // A 401 means the session is gone: the user belongs on the login page, not
  // in front of a load error that would look like a server failure.
  if (items.isError && isUnauthorized(items.error)) {
    return <Navigate to="/login" replace />;
  }

  const role = highestRole(me.user?.roles);
  const counts = items.data?.counts ?? {};
  const visible = (items.data?.workItems ?? []).filter(
    (item) => group === 'all' || groupOf(item) === group,
  );
  const sections = GROUP_ORDER.filter((entry) => group === 'all' || entry === group);

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-6 sm:p-8">
        <p className="mono text-xs uppercase tracking-[0.2em] text-[var(--muted)]">Inbox</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Waiting on you</h1>
        <p className="mt-2 max-w-2xl text-sm text-[var(--muted)]">
          Questions, spec reviews, and pull requests that need a person.
        </p>

        <section className="mt-6 grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {GROUP_ORDER.map((entry) => (
            <MetricCard key={entry} label={GROUP_LABELS[entry]} value={counts[entry] ?? 0} />
          ))}
        </section>

        <div className="mt-6 flex flex-wrap items-center gap-2">
          <label htmlFor="inbox-factory" className="sr-only">
            Filter work items
          </label>
          <select
            id="inbox-factory"
            value={factory}
            onChange={(event) => setFactory(event.target.value)}
            className={`${inputClass} w-auto`}
          >
            <option value="">All factories</option>
            {(factories.data?.factories ?? []).map((entry) => (
              <option key={entry.id} value={entry.uid}>
                {entry.name}
              </option>
            ))}
          </select>
          {(['all', ...GROUP_ORDER] as Filter[]).map((entry) => (
            <Button
              key={entry}
              variant={group === entry ? 'primary' : 'secondary'}
              size="sm"
              aria-pressed={group === entry}
              onClick={() => setGroup(entry)}
            >
              {entry === 'all' ? 'All' : GROUP_LABELS[entry]}
            </Button>
          ))}
        </div>

        {items.isLoading && (
          <div className="mt-6 grid gap-3">
            <Skeleton height={72} />
            <Skeleton height={72} />
            <Skeleton height={72} />
          </div>
        )}
        {items.isError && !isUnauthorized(items.error) && (
          <p className="mt-6 text-sm text-[var(--danger)]">Could not load work items.</p>
        )}

        {items.data && visible.length === 0 && (
          <div className="mt-6">
            <EmptyState
              icon={Inbox}
              title="Nothing here"
              description="No work items match this filter yet."
              action={
                atLeast(role, 'FACTORY_USER') ? <NewWorkItemButton /> : undefined
              }
            />
          </div>
        )}

        {items.data &&
          sections.map((entry) => {
            const grouped = visible.filter((item) => groupOf(item) === entry);
            if (grouped.length === 0) return null;
            return (
              <section key={entry} className="mt-8">
                <div className="flex items-baseline gap-2">
                  <h2 className="text-lg font-semibold tracking-tight">{GROUP_LABELS[entry]}</h2>
                  <span className="text-sm text-[var(--muted)]">{grouped.length}</span>
                </div>
                <div className="mt-3 grid gap-3">
                  {grouped.map((item) => (
                    <WorkItemRow key={item.id} item={item} />
                  ))}
                </div>
              </section>
            );
          })}

        <section className="mt-10">
          <h2 className="text-lg font-semibold tracking-tight">Needs you</h2>
          <div className="mt-3">
            <AttentionList />
          </div>
        </section>

        {factories.data && factories.data.factories.length > 0 && (
          <section className="mt-10">
            <h2 className="text-lg font-semibold tracking-tight">Factories</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {factories.data.factories.map((entry) => (
                <Link
                  key={entry.id}
                  to={`/factories/${entry.uid}`}
                  className="group rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5 hover:border-[var(--accent)]"
                >
                  <div className="flex items-center justify-between">
                    <p className="mono text-[10px] uppercase tracking-[0.2em] text-[var(--muted)]">
                      Factory
                    </p>
                    <span className="mono rounded-full border border-[var(--hairline)] px-2 py-0.5 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                      {roleLabel(entry.role)}
                    </span>
                  </div>
                  <h3 className="mt-3 font-medium group-hover:text-[var(--accent)]">{entry.name}</h3>
                  <p className="mt-1 text-sm text-[var(--muted)]">{entry.description}</p>
                </Link>
              ))}
            </div>
          </section>
        )}
      </main>
    </AppShell>
  );
}
