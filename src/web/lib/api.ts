export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface ErrorEnvelope {
  error?: { code?: string; message?: string; details?: unknown };
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');

  const response = await fetch(path, { ...init, credentials: 'include', headers });
  const body = (await response.json().catch(() => null)) as ErrorEnvelope | T | null;

  if (!response.ok) {
    const error = (body as ErrorEnvelope | null)?.error;
    throw new ApiError(
      response.status,
      error?.code ?? 'internal_error',
      error?.message ?? `Request failed: ${response.status}`,
      error?.details ?? {},
    );
  }
  return body as T;
}

/** True when the failure is an authentication failure (HTTP 401). */
export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export function roleLabel(role: string): string {
  const labels: Record<string, string> = {
    ADMIN: 'Admin',
    EDITOR: 'Editor',
    FACTORY_USER: 'Factory user',
    VIEWER: 'Viewer',
  };
  return labels[role] ?? role;
}

export interface User {
  id: string;
  name: string;
  email: string;
  isAgent: boolean;
  actorType: 'USER' | 'AGENT';
  roles: string[];
}

export interface Factory {
  id: string;
  uid: string;
  teamId: string;
  name: string;
  alias: string;
  description: string;
  avatar: string;
  definitionMode: string;
}

export interface FactoryWithRole extends Factory {
  role: string;
}
