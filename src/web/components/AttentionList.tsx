import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellOff, RotateCcw, Check } from 'lucide-react';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Skeleton from './ui/Skeleton';
import { useToast } from './ui/Toast';
import { ApiError, api } from '../lib/api';
import { relativeTime, titleCase } from '../lib/format';
import { qk } from '../lib/queries';
import type { Attention } from '../lib/types';

/**
 * The caller's attention inbox. Attention items are addressed to one user, so
 * there is no role gate here: the server scopes every row to the caller.
 */
export default function AttentionList({ showResolved = false }: { showResolved?: boolean }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const status = showResolved ? 'RESOLVED' : 'OPEN';

  const list = useQuery({
    queryKey: qk.attention(status),
    queryFn: () => api<{ attention: Attention[] }>(`/api/app/attention?status=${status}`),
  });

  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'resolve' | 'undo' }) =>
      api(`/api/app/attention/${id}/${action}`, { method: 'POST', body: '{}' }),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: ['attention'] });
      toast(variables.action === 'resolve' ? 'Marked resolved' : 'Reopened');
    },
    onError: (error) =>
      toast(error instanceof ApiError ? error.message : 'The action failed', 'error'),
  });

  if (list.isLoading) return <Skeleton height={72} />;
  if (list.isError) {
    return (
      <p className="text-sm text-[var(--danger)]">
        {list.error instanceof ApiError ? list.error.message : 'Could not load attention items.'}
      </p>
    );
  }

  const items = list.data?.attention ?? [];
  if (items.length === 0) {
    return (
      <EmptyState
        icon={BellOff}
        title={showResolved ? 'Nothing resolved yet' : 'Nothing needs you'}
        description={
          showResolved
            ? 'Items you resolve will be listed here.'
            : 'Gates that need a human appear here.'
        }
      />
    );
  }

  return (
    <ul aria-label="Attention items" className="grid gap-2">
      {items.map((item) => (
        <li
          key={item.id}
          className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--hairline)] bg-[var(--panel)] px-3 py-2"
        >
          <span className="mono rounded-full bg-[var(--canvas)] px-2 py-0.5 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
            {titleCase(item.kind)}
          </span>
          <span className="text-sm">{item.kind === 'QUESTION' ? 'A question needs an answer' : titleCase(item.kind)}</span>
          <span className="mono ml-auto text-[11px] text-[var(--muted)]">
            {relativeTime(item.createdAt)}
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={act.isPending}
            onClick={() => act.mutate({ id: item.id, action: showResolved ? 'undo' : 'resolve' })}
          >
            {showResolved ? (
              <>
                <RotateCcw size={13} aria-hidden="true" /> Undo
              </>
            ) : (
              <>
                <Check size={13} aria-hidden="true" /> Resolve
              </>
            )}
          </Button>
        </li>
      ))}
    </ul>
  );
}
