import { Bot, ClipboardList, Code2, Crown, Eye, Search, ShieldCheck } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { titleCase } from '../lib/format';
import type { Agent, AgentType } from '../lib/types';
import Badge from './ui/Badge';

const AGENT_STYLE: Record<AgentType, { icon: LucideIcon; className: string }> = {
  FOREMAN: { icon: Crown, className: 'bg-[var(--violet-bg)] text-[var(--accent)]' },
  TRIAGE: { icon: Search, className: 'bg-[var(--triage-bg)] text-[var(--muted)]' },
  SPEC: { icon: ClipboardList, className: 'bg-[var(--spec-bg)] text-[var(--amber)]' },
  IMPLEMENT: { icon: Code2, className: 'bg-[var(--implement-bg)] text-[#1d4ed8]' },
  REVIEW: { icon: Eye, className: 'bg-[var(--review-bg)] text-[#be185d]' },
  VERIFY: { icon: ShieldCheck, className: 'bg-[var(--verify-bg)] text-[var(--success)]' },
  CUSTOM: { icon: Bot, className: 'bg-[var(--triage-bg)] text-[var(--muted)]' },
};

export default function AgentTile({ agent, factoryUid }: { agent: Agent; factoryUid: string }) {
  const style = AGENT_STYLE[agent.agentType] ?? AGENT_STYLE.CUSTOM;
  const Icon = style.icon;

  return (
    <Link
      to={`/factories/${factoryUid}/agents/${agent.name}`}
      className="flex items-start gap-3 rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-4 hover:border-[var(--accent)]"
    >
      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${style.className}`}>
        <Icon size={16} aria-hidden="true" />
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-2">
          <span className="truncate font-medium">{agent.displayName || agent.name}</span>
          {!agent.enabled && <Badge>Disabled</Badge>}
        </span>
        <span className="mt-1 block text-xs text-[var(--muted)]">{titleCase(agent.agentType)}</span>
        {agent.description && (
          <span className="mt-1 block text-sm text-[var(--muted)]">{agent.description}</span>
        )}
      </span>
    </Link>
  );
}
