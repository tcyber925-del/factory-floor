import { Link } from 'react-router-dom';
import Badge from './ui/Badge';
import type { WebhookEndpointSummary } from '../lib/types';

const AUTH_LABEL: Record<string, string> = {
  token: 'Bearer token',
  url_token: 'URL token',
  signature: 'Signature',
};

/** Names the scheme when there is one, so a signature endpoint is not just "Signature". */
export function authLabel(mode: string, scheme?: string | null): string {
  if (mode === 'signature' && scheme) return `${AUTH_LABEL[mode]} (${scheme.replaceAll('_', ' ')})`;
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
                {authLabel(endpoint.authMode, endpoint.signatureScheme)}
              </p>
            </div>
            <Badge>{endpoint.enabled ? 'Enabled' : 'Disabled'}</Badge>
          </div>
        </li>
      ))}
    </ul>
  );
}
