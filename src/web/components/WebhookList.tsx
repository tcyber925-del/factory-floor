import { Link } from 'react-router-dom';
import Badge from './ui/Badge';
import type { WebhookEndpointSummary } from '../lib/types';

const AUTH_LABEL: Record<string, string> = {
  BEARER: 'Bearer token',
  URL_TOKEN: 'URL token',
  GITHUB_SIGNATURE: 'GitHub signature',
  SLACK_SIGNATURE: 'Slack signature',
  NONE: 'No auth',
};

export function authLabel(mode: string): string {
  return AUTH_LABEL[mode] ?? mode;
}

export default function WebhookList({
  uid,
  endpoints,
}: {
  uid: string;
  endpoints: WebhookEndpointSummary[];
}) {
  return (
    <ul className="grid gap-3" aria-label="Webhook endpoints">
      {endpoints.map((endpoint) => (
        <li
          key={endpoint.id}
          className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <Link
                to={`/factories/${uid}/webhooks/${endpoint.uid}`}
                className="font-medium hover:underline"
              >
                {endpoint.name}
              </Link>
              <p className="mono mt-1 text-xs text-[var(--muted)]">
                {authLabel(endpoint.authMode)}
              </p>
            </div>
            <Badge>{endpoint.enabled ? 'Enabled' : 'Disabled'}</Badge>
          </div>
        </li>
      ))}
    </ul>
  );
}
