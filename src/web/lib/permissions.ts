const RANK: Record<string, number> = { VIEWER: 0, FACTORY_USER: 1, EDITOR: 2, ADMIN: 3 };

export function atLeast(role: string | null | undefined, minimum: string): boolean {
  return (RANK[role ?? 'VIEWER'] ?? 0) >= (RANK[minimum] ?? 0);
}

export function highestRole(roles: string[] | undefined): string {
  return (roles ?? []).reduce((best, role) => (atLeast(role, best) ? role : best), 'VIEWER');
}
