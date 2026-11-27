import { AppError } from '../shared/errors';
import type { Role } from '../shared/types';
import { atLeast } from './rbac';

/** Names a provider route resolves to; owning one captures that provider's ingress. */
const PROVIDER_ENDPOINT_NAMES = new Set([
  'github',
  'slack',
  'linear',
  'jira',
  'gitlab',
  'azure_devops',
  'teams',
]);

/**
 * Provider ingress is deployment-wide: a provider posts to a fixed path, so
 * whichever factory owns the `github`/`slack`/... endpoint receives that
 * traffic. Letting any factory editor claim the name would let them take
 * another factory's ingress, so only an admin may take it — on create, on
 * rename, and through a definition edit alike.
 */
export function assertProviderNameAllowed(name: string, role: Role): void {
  if (!PROVIDER_ENDPOINT_NAMES.has(name.trim().toLowerCase())) return;
  if (atLeast(role, 'ADMIN')) return;
  throw new AppError(
    'not_authorized',
    'Only a factory admin may own a provider webhook endpoint',
    403,
  );
}
