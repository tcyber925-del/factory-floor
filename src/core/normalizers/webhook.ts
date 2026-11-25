import { compact, type Fields } from './shared';

/**
 * Custom webhook. The payload is passed through verbatim so `payload`
 * patterns can match it; `webhook_ids` identifies the source endpoint.
 */
export function normalizeWebhook(
  payload: unknown,
  options: { webhookId?: string } = {},
): Fields {
  return compact({
    webhook_ids: options.webhookId === undefined ? [] : [options.webhookId],
    payload: payload === undefined ? undefined : payload,
  });
}
