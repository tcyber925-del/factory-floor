import { at, compact, type Fields, keywordsFrom, str, strings } from './shared';

function keywordsOf(text: unknown): string[] {
  return keywordsFrom(str(text));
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
