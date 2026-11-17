import { Boxes, Inbox, Plus } from 'lucide-react';
import { Link, NavLink } from 'react-router-dom';
import { roleLabel, type FactoryWithRole, type User } from '../lib/api';
import { atLeast } from '../lib/permissions';

interface Props {
  user: User | undefined;
  role: string;
  factories: FactoryWithRole[];
  onNewFactory: () => void;
  onNavigate?: () => void;
}

export default function Sidebar({ user, role, factories, onNewFactory, onNavigate }: Props) {
  return (
    <aside className="flex h-full flex-col border-r border-[var(--hairline)] bg-[var(--panel)]">
      <div className="flex h-14 items-center gap-2 border-b border-[var(--hairline)] px-4">
        <Boxes size={18} />
        <span className="font-semibold tracking-tight">Factory</span>
      </div>
      <nav aria-label="Primary" className="flex-1 overflow-y-auto p-3">
        <NavLink
          to="/"
          end
          onClick={onNavigate}
          className={({ isActive }) =>
            `flex items-center gap-2 rounded-lg px-3 py-2 text-sm ${
              isActive
                ? 'bg-[var(--canvas)] font-medium'
                : 'text-[var(--muted)] hover:bg-[var(--canvas)]'
            }`
          }
        >
          <Inbox size={16} /> Inbox
        </NavLink>
        <p className="mono mt-6 px-3 text-[10px] uppercase tracking-[0.18em] text-[var(--muted)]">
          Factories
        </p>
        <nav aria-label="Factories" className="mt-2 grid gap-1">
          {factories.map((factory) => (
            <NavLink
              key={factory.id}
              to={`/factories/${factory.uid}`}
              onClick={onNavigate}
              className={({ isActive }) =>
                `flex items-center justify-between rounded-lg px-3 py-2 text-sm ${
                  isActive
                    ? 'bg-[var(--canvas)] font-medium'
                    : 'text-[var(--muted)] hover:bg-[var(--canvas)]'
                }`
              }
            >
              <span className="truncate">{factory.name}</span>
              <span className="mono text-[10px] uppercase text-[var(--muted)]">
                {roleLabel(factory.role)}
              </span>
            </NavLink>
          ))}
        </nav>
        {atLeast(role, 'EDITOR') && (
          <Link
            to="/factories/new"
            onClick={() => {
              onNewFactory();
              onNavigate?.();
            }}
            className="mt-3 flex w-full items-center gap-2 rounded-lg border border-dashed border-[var(--hairline)] px-3 py-2 text-sm text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
          >
            <Plus size={16} /> New factory
          </Link>
        )}
      </nav>
      {user && (
        <div className="border-t border-[var(--hairline)] p-4 text-xs">
          <p className="font-medium">{user.name}</p>
          <p className="mono mt-1 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
            {roleLabel(role)}
          </p>
        </div>
      )}
    </aside>
  );
}
