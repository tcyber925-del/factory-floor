import { at, compact, type Fields, keywordsFrom, str, strings } from './shared';

/** Microsoft Teams. Keys: channel_ids, team_ids, user_ids, keywords. */
export function normalizeTeams(event: string, payload: unknown): Fields {
  return compact({
    // An outgoing-webhook activity nests the ids under `channelData`; the
    // top-level form only appears in hand-written fixtures.
    channel_ids: strings(at(payload, 'channelData', 'channel', 'id') ?? at(payload, 'channel', 'id')),
    team_ids: strings(at(payload, 'channelData', 'team', 'id') ?? at(payload, 'team', 'id')),
    user_ids: strings(at(payload, 'from', 'id')),
    keywords: keywordsFrom(str(at(payload, 'text'))),
  });
}
