import type { Headers } from './webhook-auth';

/**
 * §11.1 provider event names. A provider names an event its own way, and the
 * schema names it another, so ingress translates between the two. Returning
 * undefined means "no schema event matches this delivery", which stops it
 * before normalization instead of firing an automation that cannot exist.
 *
 * Every value below must be an event the vendored `automation.schema.json`
 * declares for that provider; `provider-events.test.ts` asserts exactly that.
 */
export type ProviderName =
  | 'github'
  | 'slack'
  | 'linear'
  | 'jira'
  | 'gitlab'
  | 'azure_devops'
  | 'teams';

function header(headers: Headers, name: string): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * GitHub sends `X-GitHub-Event` plus an `action`. An action with no entry maps
 * to undefined rather than to a guessed name.
 */
export const GITHUB_EVENTS: Record<string, Record<string, string>> = {
  issues: {
    opened: 'issue_created',
    labeled: 'issue_labeled',
    assigned: 'issue_assigned',
  },
  // `issue_comment` fires for both issues and PRs; `githubEventName` picks the
  // PR variant when the payload carries `issue.pull_request`.
  issue_comment: { created: 'issue_commented' },
  pull_request: {
    opened: 'pull_request_opened',
    closed: 'pull_request_closed',
    reopened: 'pull_request_reopened',
    labeled: 'pull_request_labeled',
    synchronize: 'pull_request_synchronized',
    ready_for_review: 'pull_request_ready',
    assigned: 'pull_request_assigned',
    review_requested: 'pull_request_review_requested',
    enqueued: 'pull_request_enqueued',
    dequeued: 'pull_request_dequeued',
  },
  pull_request_review: { submitted: 'pull_request_review_submitted' },
  pull_request_review_comment: { created: 'pull_request_commented' },
  push: { '': 'push' },
  workflow_run: { completed: 'workflow_run_completed' },
  check_suite: { completed: 'check_suite_completed', rerequested: 'check_suite_rerequested' },
  check_run: { rerequested: 'check_run_rerequested' },
  status: { '': 'commit_status' },
};

/** A merged pull request closes with `merged: true`, and the schema names that separately. */
export function githubEventName(headers: Headers, body: Record<string, unknown>): string | undefined {
  const kind = header(headers, 'x-github-event');
  if (kind === undefined) return undefined;

  if (
    kind === 'pull_request' &&
    body.action === 'closed' &&
    record(body.pull_request)?.merged === true
  ) {
    return 'pull_request_merged';
  }

  // The schema declares `issue_mentioned`/`pull_request_mentioned` alongside
  // the `*_commented` events, so a comment that @-mentions someone is the
  // mention event and a plain comment is the commented one. Without this the
  // mention events could never fire.
  if (body.action === 'created' && (kind === 'issue_comment' || kind === 'pull_request_review_comment')) {
    const text = str(record(body.comment)?.body);
    // Same leading boundary as the normalizer's extraction: without it an email
    // address classified as a mention while yielding no `mentioned` value, so a
    // plain comment neither fired `*_commented` nor matched a mention filter.
    // A comment on a pull request is a PR comment, not an issue comment; the
    // `issue_comment` payload marks it with `issue.pull_request`.
    const onPullRequest =
      kind === 'pull_request_review_comment' || record(body.issue)?.pull_request !== undefined;
    if (text !== undefined && /(?:^|[^A-Za-z0-9])@[A-Za-z0-9-]+/.test(text)) {
      return onPullRequest ? 'pull_request_mentioned' : 'issue_mentioned';
    }
    if (onPullRequest && kind === 'issue_comment') return 'pull_request_commented';
  }

  const events = GITHUB_EVENTS[kind];
  if (events === undefined) return undefined;
  return events[str(body.action) ?? ''] ?? events[''];
}

/**
 * Slack nests the type under `event.type`. A plain message is one of four
 * schema names depending on the channel kind; a message with a subtype (edit,
 * join, bot_message) is not a posted message and maps to nothing.
 */
export function slackEventName(body: Record<string, unknown>): string | undefined {
  const event = record(body.event);
  const type = str(event?.type);
  if (type === undefined) return undefined;

  if (type === 'message') {
    if (event?.subtype !== undefined) return undefined;
    switch (str(event?.channel_type)) {
      case 'im':
        return 'message_im';
      case 'mpim':
        return 'message_mpim';
      case 'group':
      case 'channel':
        return 'message_posted';
      default:
        return undefined;
    }
  }

  switch (type) {
    case 'app_mention':
    case 'reaction_added':
    case 'member_joined_channel':
      return type;
    default:
      return undefined;
  }
}

/**
 * Linear sends `type` (`Issue`, `Comment`, `AgentSession`) plus `action`
 * (`create`, `update`, `remove`). An `Issue` update is disambiguated by the
 * fields it touched, which Linear reports under `updatedFrom`.
 */
export function linearEventName(body: Record<string, unknown>): string | undefined {
  const type = str(body.type);
  const action = str(body.action);
  if (type === undefined || action === undefined) return undefined;

  if (type === 'AgentSession') {
    return action === 'create' ? 'agent_session_created' : undefined;
  }
  if (type === 'Comment') {
    return action === 'create' ? 'comment_created' : undefined;
  }
  if (type !== 'Issue') return undefined;

  if (action === 'create') return 'issue_created';
  if (action !== 'update') return undefined;

  // Linear sends `updatedFrom` as a top-level sibling of `data`, not inside it.
  // Reading only `data.updatedFrom` left every issue update unrecognized, so
  // `issue_assigned`/`issue_labeled`/`issue_state_changed` never fired.
  const updated = record(body.updatedFrom ?? record(body.data)?.updatedFrom);
  if (updated === undefined) return undefined;
  if (updated.stateId !== undefined) return 'issue_state_changed';
  if (updated.assigneeId !== undefined) return 'issue_assigned';
  if (updated.labelIds !== undefined) return 'issue_labeled';
  return undefined;
}

/**
 * Jira sends `webhookEvent` such as `jira:issue_created`. An issue update is
 * disambiguated by the changelog: only a status change is `status_changed`, and
 * a label change is `issue_labeled`.
 */
export function jiraEventName(body: Record<string, unknown>): string | undefined {
  const event = str(body.webhookEvent);
  if (event === undefined) return undefined;
  if (event === 'jira:issue_created') return 'issue_created';
  if (event === 'jira:comment_created') return 'app_mentioned';
  // Jira publishes no webhook event named `agent_session_created`; the name is
  // a Linear concept the schema lists for both providers. Nothing maps to it
  // here rather than inventing an event Jira never sends.
  if (event !== 'jira:issue_updated') return undefined;

  const items = record(body.changelog)?.items;
  if (!Array.isArray(items)) return undefined;
  const fields = items.map((item) => str(record(item)?.field));
  if (fields.includes('status')) return 'status_changed';
  if (fields.includes('labels')) return 'issue_labeled';
  return undefined;
}

/**
 * GitLab sends `object_kind`. A note is only `bot_mentioned` when it actually
 * mentions someone, so the note text is checked rather than assumed.
 */
export function gitlabEventName(body: Record<string, unknown>): string | undefined {
  const kind = str(body.object_kind);
  switch (kind) {
    case 'push':
    case 'tag_push':
      return 'push';
    case 'merge_request':
      return 'merge_request';
    case 'note': {
      const note = str(record(body.object_attributes)?.note) ?? '';
      return note.includes('@') ? 'bot_mentioned' : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * Azure DevOps sends `eventType`. A work item update is disambiguated by which
 * fields changed, which Azure reports under `resource.fields`.
 */
export function azureEventName(body: Record<string, unknown>): string | undefined {
  const event = str(body.eventType);
  if (event === undefined) return undefined;

  switch (event) {
    case 'git.push':
      return 'push';
    case 'git.pullrequest.created':
      return 'pull_request_created';
    case 'git.pullrequest.updated': {
      // The schema names `pull_request_closed` separately from `updated`, and
      // Azure reports both through this one event, so the status decides.
      // Azure's terminal statuses are `completed` and `abandoned`; it never
      // sends `closed`, so testing for that would make the event unreachable.
      const status = str(record(body.resource)?.status);
      return status === 'completed' || status === 'abandoned'
        ? 'pull_request_closed'
        : 'pull_request_updated';
    }
    case 'git.pullrequest.merged':
      return 'pull_request_merged';
    case 'ms.vss-code.git.pull-request-comment-event': {
      // The real payload nests the text under `resource.comment.content`; the
      // string form only appears in hand-written fixtures.
      const resource = record(body.resource);
      const text =
        str(resource?.comment) ??
        str(record(resource?.comment)?.content);
      return text !== undefined && /@[A-Za-z0-9_.-]+/.test(text)
        ? 'pull_request_mentioned'
        : 'pull_request_commented';
    }
    case 'workitem.created':
      return 'work_item_created';
    case 'workitem.updated': {
      const changed = record(record(body.resource)?.fields);
      if (changed === undefined) return undefined;
      if (changed['System.AssignedTo'] !== undefined) return 'work_item_assigned';
      if (changed['System.Tags'] !== undefined) return 'work_item_labeled';
      return undefined;
    }
    case 'workitem.commented':
      return 'work_item_mentioned';
    default:
      return undefined;
  }
}

/**
 * Teams sends `type`. A message whose text carries a mention entity is the
 * schema's `app_mention`; any other message is `message_posted`. Teams declares
 * no other event, so conversation updates map to nothing.
 */
export function teamsEventName(body: Record<string, unknown>): string | undefined {
  if (str(body.type) !== 'message') return undefined;
  const entities = body.entities;
  const mentioned =
    Array.isArray(entities) && entities.some((entity) => record(entity)?.type === 'mention');
  return mentioned ? 'app_mention' : 'message_posted';
}

export function providerEventName(
  provider: ProviderName,
  headers: Headers,
  body: Record<string, unknown>,
): string | undefined {
  switch (provider) {
    case 'github':
      return githubEventName(headers, body);
    case 'slack':
      return slackEventName(body);
    case 'linear':
      return linearEventName(body);
    case 'jira':
      return jiraEventName(body);
    case 'gitlab':
      return gitlabEventName(body);
    case 'azure_devops':
      return azureEventName(body);
    case 'teams':
      return teamsEventName(body);
    default:
      return undefined;
  }
}
