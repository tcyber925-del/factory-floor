import * as Dialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { Factory, ListTodo, Search, UserRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import type { SearchResult } from '../lib/types';

const icons = { factory: Factory, work_item: ListTodo, agent: UserRound };

export default function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        onOpenChange(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onOpenChange]);

  const results = useQuery({
    queryKey: ['search', debounced],
    queryFn: () =>
      api<{ results: SearchResult[] }>(`/api/app/search?q=${encodeURIComponent(debounced)}`),
    enabled: open && debounced.length >= 2,
  });

  const choose = (result: SearchResult) => {
    onOpenChange(false);
    setQuery('');
    navigate(result.href);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/30" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-24 z-50 w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 rounded-2xl border border-[var(--hairline)] bg-[var(--panel)] p-3 shadow-xl"
        >
          <Dialog.Title className="sr-only">Command palette</Dialog.Title>
          <div className="flex items-center gap-2 border-b border-[var(--hairline)] px-2 pb-3">
            <Search size={16} className="text-[var(--muted)]" />
            <input
              role="combobox"
              aria-label="Search"
              aria-expanded={Boolean(results.data?.results.length)}
              aria-controls="command-results"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search factories, work items, agents…"
              className="w-full bg-transparent text-sm outline-none"
              autoFocus
            />
            <kbd className="mono rounded border border-[var(--hairline)] px-1.5 py-0.5 text-[10px] text-[var(--muted)]">
              Esc
            </kbd>
          </div>
          <div
            id="command-results"
            role="listbox"
            aria-label="Search results"
            className="mt-2 max-h-80 overflow-y-auto"
          >
            {results.isFetching && <p className="p-3 text-sm text-[var(--muted)]">Searching…</p>}
            {!results.isFetching && debounced.length < 2 && (
              <p className="p-3 text-sm text-[var(--muted)]">Type at least two characters.</p>
            )}
            {results.data?.results.map((result) => {
              const Icon = icons[result.type];
              return (
                <button
                  key={`${result.type}:${result.id}`}
                  type="button"
                  role="option"
                  aria-selected={false}
                  onClick={() => choose(result)}
                  className="flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left hover:bg-[var(--canvas)]"
                >
                  <Icon size={16} className="mt-0.5 text-[var(--muted)]" />
                  <span>
                    <span className="block text-sm font-medium">{result.title}</span>
                    <span className="block text-xs text-[var(--muted)]">{result.subtitle}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
