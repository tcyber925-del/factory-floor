import type { AutomationProvider, FactoryEvent } from '../../shared/types';
import { newId } from '../ids';
import { isRecord } from './shared';
import { normalizeAzureDevops } from './azure-devops';
import { DECLARED_FILTER_KEYS } from './declared-keys';
import { normalizeGithub } from './github';
import { normalizeGitlab } from './gitlab';
import { normalizeJira } from './jira';
import { normalizeLinear } from './linear';
import type { Fields } from './shared';
import { normalizeSlack } from './slack';
import { normalizeTeams } from './teams';
import { normalizeWebhook } from './webhook';

export type { Fields } from './shared';

export interface NormalizeOptions {
  webhookId?: string;
  factoryId?: string;
  deliveryId?: string;
  headers?: Record<string, string>;
  now?: () => string;
  id?: string;
}

export interface NormalizedEvent {
  event: FactoryEvent;
  fields: Fields;
  /**
   * §11.1 provider defaults, applied before user filters. `skip_bots` is a
   * policy on the trigger, not a payload field, so the bot decision travels
   * beside `fields` instead of inside the matcher's input.
   */
  bot?: { isBot: boolean; isSelf: boolean };
}

function botSignal(provider: AutomationProvider, payload: unknown): NormalizedEvent['bot'] {
  if (provider === 'slack') {
    // A bot's own message would otherwise re-trigger the automation forever.
    const event = isRecord(payload) && isRecord(payload.event) ? payload.event : undefined;
    if (event === undefined) return undefined;
    const isBot = event.bot_id !== undefined || event.subtype === 'bot_message';
    const isSelf = event.bot_id !== undefined;
    return { isBot, isSelf };
  }

  if (provider !== 'github') return undefined;

  // A comment event fires because of its commenter, so `comment.user` decides
  // `skip_bots` when present; the issue or PR author only applies when the
  // event has no comment.
  const comment =
    isRecord(payload) && isRecord(payload.comment) ? payload.comment : undefined;
  const subject =
    isRecord(payload) && isRecord(payload.pull_request)
      ? payload.pull_request
      : isRecord(payload) && isRecord(payload.issue)
        ? payload.issue
        : undefined;
  const user = isRecord(comment) && isRecord(comment.user)
    ? comment.user
    : isRecord(subject) && isRecord(subject.user)
      ? subject.user
      : undefined;
  if (user === undefined) return undefined;
  const login = typeof user.login === 'string' ? user.login : undefined;
  const type = typeof user.type === 'string' ? user.type : undefined;
  const isBot = type === 'Bot' || (login !== undefined && login.endsWith('[bot]'));
  return { isBot, isSelf: isBot && login !== undefined && login.endsWith('[openhands]') };
}

function fieldsFor(
  provider: AutomationProvider,
  event: string,
  payload: unknown,
  options: NormalizeOptions,
): Fields {
  switch (provider) {
    case 'github':
      return normalizeGithub(event, payload);
    case 'slack':
      return normalizeSlack(event, payload);
    case 'linear':
      return normalizeLinear(event, payload);
    case 'jira':
      return normalizeJira(event, payload);
    case 'gitlab':
      return normalizeGitlab(event, payload);
    case 'azure_devops':
      return normalizeAzureDevops(event, payload);
    case 'teams':
      return normalizeTeams(event, payload);
    case 'webhook':
      return normalizeWebhook(payload, { webhookId: options.webhookId });
    case 'factory':
      return normalizeFactory(event, payload);
    case 'schedule':
      return normalizeSchedule(event, payload);
    default:
      return {};
  }
}

function normalizeFactory(event: string, payload: unknown): Fields {
  if (event !== 'work_item_stage_changed') return {};
  const to = typeof payload === 'object' && payload !== null
    ? (payload as Record<string, unknown>).to
    : undefined;
  return typeof to === 'string' ? { stages: [to] } : {};
}

function normalizeSchedule(event: string, payload: unknown): Fields {
  if (event !== 'cron_fired') return {};
  const scheduleId =
    typeof payload === 'object' && payload !== null
      ? (payload as Record<string, unknown>).scheduleId
      : undefined;
  const ids = typeof scheduleId === 'string' ? [scheduleId] : [];
  return { schedule_ids: ids };
}

/**
 * Keeps only the keys the schema declares for this (provider, event) pair. A
 * normalizer may compute more (a head branch, a PR number) but emitting an
 * undeclared key would be unreachable from any filter, so it is dropped here
 * rather than silently implying support.
 */
function restrictToDeclared(provider: AutomationProvider, event: string, fields: Fields): Fields {
  const declared = DECLARED_FILTER_KEYS[provider]?.[event];
  if (declared === undefined) return fields;
  const allowed = new Set(declared);
  const out: Fields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (allowed.has(key)) out[key] = value;
  }
  return out;
}

/**
 * Normalizes a provider payload into the §11.2 envelope plus the filter fields
 * §11.3 matches. Never throws: an unrecognized payload yields no fields, so the
 * automation simply does not fire rather than failing the delivery.
 */
export function normalize(
  provider: AutomationProvider,
  event: string,
  payload: unknown,
  options: NormalizeOptions = {},
): NormalizedEvent {
  let fields: Fields = {};
  try {
    fields = restrictToDeclared(provider, event, fieldsFor(provider, event, payload, options));
  } catch {
    fields = {};
  }

  const envelope: FactoryEvent = {
    id: options.id ?? options.deliveryId ?? newId.factoryEvent(),
    provider,
    event,
    payload,
    receivedAt: options.now ? options.now() : new Date().toISOString(),
  };
  if (options.deliveryId !== undefined) envelope.deliveryId = options.deliveryId;
  if (options.factoryId !== undefined) envelope.factoryId = options.factoryId;
  if (options.headers !== undefined) envelope.headers = options.headers;

  const bot = botSignal(provider, payload);
  return bot === undefined ? { event: envelope, fields } : { event: envelope, fields, bot };
}
