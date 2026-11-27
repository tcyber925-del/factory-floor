import { Link } from 'react-router-dom';
import Badge from './ui/Badge';
import type { AutomationSummary } from '../lib/types';

const PROVIDER_LABEL: Record<string, string> = {
  github: 'GitHub',
  slack: 'Slack',
  linear: 'Linear',
  jira: 'Jira',
  gitlab: 'GitLab',
  azure_devops: 'Azure DevOps',
  teams: 'Teams',
  webhook: 'Webhook',
  schedule: 'Schedule',
  factory: 'Factory',
};

export function providerLabel(provider: string): string {
  return PROVIDER_LABEL[provider] ?? provider;
}

export default function AutomationList({
  uid,
  automations,
}: {
  uid: string;
  automations: AutomationSummary[];
}) {
  return (
    <ul className="grid gap-3" aria-label="Automations">
      {automations.map((automation) => (
        <li
          key={automation.id}
          className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <Link
                to={`/factories/${uid}/automations/${automation.uid}`}
                className="font-medium hover:underline"
              >
                {automation.name}
              </Link>
              <p className="mono mt-1 text-xs text-[var(--muted)]">
                {providerLabel(automation.provider)} · {automation.event}
              </p>
              <p className="mt-2 line-clamp-2 text-sm text-[var(--muted)]">{automation.prompt}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge>{automation.enabled ? 'Enabled' : 'Disabled'}</Badge>
              {automation.source !== 'UI' && <Badge>{automation.source}</Badge>}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
