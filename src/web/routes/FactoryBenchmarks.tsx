import { BarChart3 } from 'lucide-react';
import { Link, Navigate, useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import EmptyState from '../components/ui/EmptyState';
import Skeleton from '../components/ui/Skeleton';
import { ApiError, isUnauthorized } from '../lib/api';
import { useBenchmarks, useFactory } from '../lib/queries';

export default function FactoryBenchmarks() {
  const { uid } = useParams();
  const factory = useFactory(uid);
  const benchmarks = useBenchmarks(uid);

  if (factory.isError && isUnauthorized(factory.error)) {
    return <Navigate to="/login" replace />;
  }

  const list = benchmarks.data?.benchmarks ?? [];

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-6 sm:p-8">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Benchmarks</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            A suite runs the same tasks across configurations and compares the results.
          </p>
        </div>

        {benchmarks.isLoading && (
          <div className="mt-6 grid gap-3">
            <Skeleton height={96} />
            <Skeleton height={96} />
          </div>
        )}
        {benchmarks.isError && !isUnauthorized(benchmarks.error) && (
          <p className="mt-6 text-sm text-[var(--danger)]">
            {benchmarks.error instanceof ApiError
              ? benchmarks.error.message
              : 'Could not load benchmarks.'}
          </p>
        )}
        {benchmarks.data && list.length === 0 && (
          <div className="mt-6">
            <EmptyState
              icon={BarChart3}
              title="No benchmark suites yet."
              description="A suite compares agent configurations across repeated trials."
            />
          </div>
        )}
        {list.length > 0 && (
          <ul data-testid="benchmark-list" className="mt-6 grid gap-3">
            {list.map((benchmark) => (
              <li
                key={benchmark.uid}
                data-testid={`benchmark-${benchmark.uid}`}
                className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5"
              >
                <Link
                  to={`/factories/${uid}/benchmarks/${benchmark.uid}`}
                  className="text-sm font-semibold tracking-tight hover:underline"
                >
                  {benchmark.name}
                </Link>
                <p className="mt-1 text-sm text-[var(--muted)]">{benchmark.description}</p>
              </li>
            ))}
          </ul>
        )}
      </main>
    </AppShell>
  );
}
