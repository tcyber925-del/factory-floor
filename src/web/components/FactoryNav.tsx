import { NavLink } from 'react-router-dom';

const links = [
  ['', 'Overview'],
  ['agents', 'Agents'],
  ['automations', 'Automations'],
  ['webhooks', 'Webhooks'],
  ['scorers', 'Scorers'],
  ['benchmarks', 'Benchmarks'],
  ['self-improvement', 'Self-improvement'],
  ['skills', 'Skills'],
  ['routers', 'Routers'],
  ['runners', 'Runners'],
  ['environments', 'Environments'],
  ['secrets', 'Secrets'],
  ['mcp', 'MCP'],
  ['integrations', 'Integrations'],
  ['definition', 'Definition'],
  ['settings', 'Settings'],
] as const;

export default function FactoryNav({ uid }: { uid: string }) {
  return (
    <nav
      aria-label="Factory sections"
      className="flex gap-1 overflow-x-auto border-b border-[var(--hairline)] bg-[var(--panel)] px-4 py-2"
    >
      {links.map(([path, label]) => (
        <NavLink
          key={path}
          to={`/factories/${uid}${path ? `/${path}` : ''}`}
          end={path === ''}
          className={({ isActive }) =>
            `whitespace-nowrap rounded-lg px-3 py-1.5 text-sm ${
              isActive
                ? 'bg-[var(--canvas)] font-medium'
                : 'text-[var(--muted)] hover:bg-[var(--canvas)]'
            }`
          }
        >
          {label}
        </NavLink>
      ))}
    </nav>
  );
}
