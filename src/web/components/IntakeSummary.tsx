import { Link } from 'react-router-dom';
import { Inbox, Webhook } from 'lucide-react';
import Badge from './ui/Badge';
import { providerLabel } from './AutomationList';

/**
 * The Home page intake group: what can start work automatically, and whether
 * anything is currently listening. Read-only; editing lives on its own page.
 */
export default function IntakeSummary({
  uid,
  automations,
  endpoints,
}: {
  uid: string;
  automations: Array<{ id: string; name: string; provider: string; enabled: boolean }>;
  endpoints: Array<{ id: string; name: string; authMode: string; enabled: boolean }>;
}) {
  const activeAutomations = automations.filter((automation) => automation.enabled);
  const activeEndpoints = endpoints.filter((endpoint) => endpoint.enabled);

  return (
    <section aria-labelledby="intake-heading" className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="intake-heading" className="text-lg font-semibold tracking-tight">
          Intake
        </h2>
        <div className="flex flex-wrap gap-2">
          <Link
            to={`/factories/${uid}/automations`}
            className="text-sm text-[var(--accent)] hover:underline"
          >
            Automations
          </Link>
          <Link
            to={`/factories/${uid}/webhooks`}
            className="text-sm text-[var(--accent)] hover:underline"
          >
            Webhooks
          </Link>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
          <div className="flex items-center gap-2">
            <Inbox size={16} aria-hidden="true" className="text-[var(--muted)]" />
            <h3 className="text-sm font-medium">Automations</h3>
            <Badge>
              {activeAutomations.length} of {automations.length} on
            </Badge>
          </div>
          {automations.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--muted)]">
              Nothing starts work automatically yet.
            </p>
          ) : (
            <ul className="mt-2 grid gap-1 text-sm">
              {automations.slice(0, 4).map((automation) => (
                <li key={automation.id} className="flex items-center justify-between gap-2">
                  <span className="truncate">{automation.name}</span>
                  <span className="mono shrink-0 text-xs text-[var(--muted)]">
                    {providerLabel(automation.provider)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
          <div className="flex items-center gap-2">
            <Webhook size={16} aria-hidden="true" className="text-[var(--muted)]" />
            <h3 className="text-sm font-medium">Webhooks</h3>
            <Badge>
              {activeEndpoints.length} of {endpoints.length} on
            </Badge>
          </div>
          {endpoints.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--muted)]">
              No endpoint is listening for deliveries.
            </p>
          ) : (
            <ul className="mt-2 grid gap-1 text-sm">
              {endpoints.slice(0, 4).map((endpoint) => (
                <li key={endpoint.id} className="flex items-center justify-between gap-2">
                  <span className="truncate">{endpoint.name}</span>
                  <span className="mono shrink-0 text-xs text-[var(--muted)]">
                    {endpoint.authMode}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
