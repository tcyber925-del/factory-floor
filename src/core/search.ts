import { like, or } from 'drizzle-orm';
import { listFactoryAccess } from './access';
import type { Db } from '../db/client';
import { agents, workItems } from '../db/schema';

export interface SearchResult {
  type: 'factory' | 'work_item' | 'agent';
  id: string;
  uid: string;
  title: string;
  subtitle: string;
  href: string;
}

const TYPE_ORDER: Record<SearchResult['type'], number> = { factory: 0, work_item: 1, agent: 2 };

export function searchFactoryData(db: Db, userId: string, q: string, limit = 10): SearchResult[] {
  const query = q.trim();
  if (!query) return [];
  const pattern = `%${query}%`;
  const access = listFactoryAccess(db, userId);
  const byId = new Map(access.map((entry) => [entry.factory.id, entry.factory]));
  const results: SearchResult[] = [];

  for (const { factory } of access) {
    if (
      factory.name.toLowerCase().includes(query.toLowerCase()) ||
      factory.alias.toLowerCase().includes(query.toLowerCase()) ||
      factory.description.toLowerCase().includes(query.toLowerCase())
    ) {
      results.push({
        type: 'factory',
        id: factory.id,
        uid: factory.uid,
        title: factory.name,
        subtitle: factory.alias,
        href: `/factories/${factory.uid}`,
      });
    }
  }

  const factoryIds = [...byId.keys()];
  if (factoryIds.length) {
    for (const row of db
      .select()
      .from(workItems)
      .where(or(like(workItems.title, pattern), like(workItems.prompt, pattern))!)
      .all()) {
      const factory = byId.get(row.factoryId);
      if (!factory) continue;
      results.push({
        type: 'work_item',
        id: row.id,
        uid: row.uid,
        title: row.title,
        subtitle: factory.name,
        href: `/work-items/${row.uid}`,
      });
    }
    for (const row of db
      .select()
      .from(agents)
      .where(
        or(
          like(agents.name, pattern),
          like(agents.displayName, pattern),
          like(agents.description, pattern),
        )!,
      )
      .all()) {
      const factory = byId.get(row.factoryId);
      if (!factory) continue;
      results.push({
        type: 'agent',
        id: row.id,
        uid: row.uid,
        title: row.displayName,
        subtitle: factory.name,
        href: `/factories/${factory.uid}/agents/${row.name}`,
      });
    }
  }

  const seen = new Set<string>();
  return results
    .filter((row) => {
      const key = `${row.type}:${row.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || a.title.localeCompare(b.title))
    .slice(0, limit);
}
