import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Menu, Plus, Search, X } from 'lucide-react';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { api } from '../lib/api';
import { titleCase } from '../lib/format';
import { atLeast, highestRole } from '../lib/permissions';
import { useFactories, useFactory } from '../lib/queries';
import { clearSession, useSession } from '../lib/session';
import Button from './ui/Button';
import CommandPalette from './CommandPalette';
import DemoBanner from './DemoBanner';
import FactoryNav from './FactoryNav';
import NewWorkItemDialog from './NewWorkItemDialog';
import Sidebar from './Sidebar';
import UserMenu from './UserMenu';

const ComposerContext = createContext<{ open: () => void }>({ open: () => {} });

/** Lets a page open the shared new-work-item composer without owning it. */
export function useComposer() {
  return useContext(ComposerContext);
}

/** The factory uid in the URL, or null when the route is not factory-scoped. */
function factoryUidFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/factories\/([^/]+)/);
  if (!match || !match[1] || match[1] === 'new') return null;
  return match[1];
}

function pageTitle(pathname: string): string {
  if (pathname === '/') return 'Inbox';
  const segments = pathname.split('/').filter(Boolean);
  if (segments[0] === 'work-items') return 'Work item';
  if (segments[0] === 'factories' && segments.length === 2) return 'Overview';
  return titleCase(segments[segments.length - 1] ?? '');
}

export default function AppShell({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const location = useLocation();
  const me = useSession();
  const factories = useFactories();
  const factoryUid = factoryUidFromPath(location.pathname);
  const factory = useFactory(factoryUid ?? undefined);

  const [navOpen, setNavOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);

  const role = highestRole(me.user?.roles);
  const logout = useMutation({
    mutationFn: () => api<{ ok: boolean }>('/api/app/logout', { method: 'POST' }),
    onSuccess: () => clearSession(queryClient),
  });

  const sidebar = (
    <Sidebar
      user={me.user}
      role={role}
      factories={factories.data?.factories ?? []}
      onNewFactory={() => setNavOpen(false)}
      onNavigate={() => setNavOpen(false)}
    />
  );

  return (
    <ComposerContext.Provider value={{ open: () => setComposerOpen(true) }}>
      <div className="min-h-screen">
        <DemoBanner />
        <div className="lg:grid lg:grid-cols-[240px_1fr]">
          <div className="hidden lg:sticky lg:top-0 lg:block lg:h-screen lg:overflow-y-auto">
            {sidebar}
          </div>
          <div className="min-w-0">
            <header
              role="banner"
              className="flex h-14 items-center gap-3 border-b border-[var(--hairline)] bg-[var(--panel)] px-4"
            >
              <button
                type="button"
                aria-label="Open navigation"
                onClick={() => setNavOpen(true)}
                className="rounded-lg p-2 text-[var(--muted)] hover:bg-[var(--canvas)] lg:hidden"
              >
                <Menu size={18} />
              </button>
              <p className="truncate text-sm font-medium">{pageTitle(location.pathname)}</p>
              <div className="ml-auto flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPaletteOpen(true)}
                  aria-label="Search ⌘K"
                  className="flex items-center gap-2 rounded-lg border border-[var(--hairline)] px-2.5 py-1.5 text-sm text-[var(--muted)] hover:bg-[var(--canvas)]"
                >
                  <Search size={14} aria-hidden="true" />
                  <span className="hidden sm:inline">Search</span>
                  <kbd className="mono hidden rounded border border-[var(--hairline)] px-1.5 py-0.5 text-[10px] sm:inline">
                    ⌘K
                  </kbd>
                </button>
                {atLeast(role, 'FACTORY_USER') && (
                  <Button
                    variant="primary"
                    onClick={() => setComposerOpen(true)}
                    aria-label="New work item"
                  >
                    <Plus size={16} aria-hidden="true" className="sm:hidden" />
                    <span className="hidden sm:inline">New work item</span>
                  </Button>
                )}
                {me.user && (
                  <UserMenu user={me.user} role={role} onLogout={() => logout.mutate()} />
                )}
              </div>
            </header>
            {factoryUid && factory.data && <FactoryNav uid={factoryUid} />}
            {children}
          </div>
        </div>

        {navOpen && (
          <div data-testid="nav-drawer" className="fixed inset-0 z-40 lg:hidden">
            <button
              type="button"
              aria-label="Close navigation"
              onClick={() => setNavOpen(false)}
              className="absolute inset-0 bg-black/30"
            />
            <div className="absolute inset-y-0 left-0 flex w-64 flex-col">
              <div className="relative h-full">
                <button
                  type="button"
                  aria-label="Close navigation"
                  onClick={() => setNavOpen(false)}
                  className="absolute right-3 top-3.5 z-10 rounded-lg p-1.5 text-[var(--muted)] hover:bg-[var(--canvas)]"
                >
                  <X size={16} />
                </button>
                {sidebar}
              </div>
            </div>
          </div>
        )}

        <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
        <NewWorkItemDialog
          open={composerOpen}
          onOpenChange={setComposerOpen}
          defaultFactoryUid={factoryUid ?? undefined}
        />
      </div>
    </ComposerContext.Provider>
  );
}
