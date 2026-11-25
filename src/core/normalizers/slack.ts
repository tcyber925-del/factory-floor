import { at, compact, type Fields, str, strings } from './shared';

/** Splits message text into words so `keywords` can match any of them. */
function keywordsOf(text: unknown): string[] {
  const value = str(text);
  if (value === undefined) return [];
  return value.split(/[^A-Za-z0-9_-]+/).filter((word) => word.length > 0);
}

/** Slack. Keys: channel_ids, user_ids, emojis, item_user_ids, keywords. */
export function normalizeSlack(event: string, payload: unknown): Fields {
  const inner = at(payload, 'event');
  // reaction_added carries the channel on item.channel, not on event.channel.
  const channel = at(inner, 'channel') ?? at(inner, 'item', 'channel');

  const base = compact({
    channel_ids: strings(channel),
    user_ids: strings(at(inner, 'user')),
  });

  switch (event) {
    case 'reaction_added': {
      return compact({
        ...base,
        emojis: strings(at(inner, 'reaction')),
        item_user_ids: strings(at(inner, 'item_user')),
        keywords: keywordsOf(at(inner, 'item', 'text')),
      });
    }
    case 'member_joined_channel': {
      return base;
    }
    default: {
      // app_mention and the message_* kinds carry the text for `keywords`.
      return compact({ ...base, keywords: keywordsOf(at(inner, 'text')) });
    }
  }
}
