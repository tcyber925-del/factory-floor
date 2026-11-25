import { at, compact, type Fields, strings } from './shared';

/** Microsoft Teams. Keys: channel_ids, team_ids, user_ids, keywords. */
export function normalizeTeams(event: string, payload: unknown): Fields {
  return compact({
    channel_ids: strings(at(payload, 'channel', 'id')),
    team_ids: strings(at(payload, 'team', 'id')),
    user_ids: strings(at(payload, 'from', 'id')),
    keywords: strings(at(payload, 'text')),
  });
}
