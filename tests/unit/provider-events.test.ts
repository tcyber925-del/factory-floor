import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  GITHUB_EVENTS,
  azureEventName,
  gitlabEventName,
  jiraEventName,
  linearEventName,
  providerEventName,
  slackEventName,
  teamsEventName,
} from '../../src/core/provider-events';

/**
 * The review found that provider events only mapped for GitHub and Slack, so
 * most providers never fired. These tests hold the mapping to the schema: a
 * name that is not declared for the provider is a name no automation can use.
 */
const schema = JSON.parse(
  readFileSync(new URL('../../schemas/warp/v1alpha1/automation.schema.json', import.meta.url), 'utf8'),
) as {
  $defs: {
    trigger: {
      allOf: Array<{
        if?: { properties?: { provider?: { const?: string } } };
        then?: { properties?: { event?: { enum?: string[] } } };
      }>;
    };
  };
};

function declaredEvents(provider: string): Set<string> {
  for (const branch of schema.$defs.trigger.allOf) {
    const name = branch.if?.properties?.provider?.const;
    const events = branch.then?.properties?.event?.enum;
    if (name === provider && events !== undefined) return new Set(events);
  }
  throw new Error(`no declared events for provider ${provider}`);
}

describe('provider event names are schema events', () => {
  it('GitHub emits only declared events', () => {
    const declared = declaredEvents('github');
    for (const [kind, actions] of Object.entries(GITHUB_EVENTS)) {
      for (const name of Object.values(actions)) {
        expect(declared, `${kind} -> ${name}`).toContain(name);
      }
    }
    expect(declared).toContain('pull_request_merged');
  });

  it('each provider maps a representative delivery to a declared event', () => {
    const cases: Array<[string, string, () => string | undefined]> = [
      [
        'slack',
        'message_posted',
        () => slackEventName({ event: { type: 'message', channel_type: 'channel' } }),
      ],
      [
        'linear',
        'issue_created',
        () => linearEventName({ type: 'Issue', action: 'create', data: { id: 'i1' } }),
      ],
      [
        'jira',
        'issue_created',
        () => jiraEventName({ webhookEvent: 'jira:issue_created', issue: { key: 'ENG-1' } }),
      ],
      ['gitlab', 'push', () => gitlabEventName({ object_kind: 'push' })],
      [
        'azure_devops',
        'pull_request_created',
        () => azureEventName({ eventType: 'git.pullrequest.created' }),
      ],
      ['teams', 'message_posted', () => teamsEventName({ type: 'message', text: 'hi' })],
    ];

    for (const [provider, expected, run] of cases) {
      const name = run();
      expect(name, `${provider} produced no event`).toBe(expected);
      expect(declaredEvents(provider), `${provider}: ${name}`).toContain(name);
    }
  });

  it('GitHub distinguishes a merged pull request from a closed one', () => {
    const merged = providerEventName(
      'github',
      { 'x-github-event': 'pull_request' },
      { action: 'closed', pull_request: { merged: true } },
    );
    const closed = providerEventName(
      'github',
      { 'x-github-event': 'pull_request' },
      { action: 'closed', pull_request: { merged: false } },
    );
    expect(merged).toBe('pull_request_merged');
    expect(closed).toBe('pull_request_closed');
  });

  it('Linear splits an issue update by the field that changed', () => {
    const state = linearEventName({
      type: 'Issue',
      action: 'update',
      data: { updatedFrom: { stateId: 's2' } },
    });
    const assigned = linearEventName({
      type: 'Issue',
      action: 'update',
      data: { updatedFrom: { assigneeId: 'u1' } },
    });
    expect(state).toBe('issue_state_changed');
    expect(assigned).toBe('issue_assigned');
  });

  it('Jira splits an issue update by the changelog', () => {
    expect(
      jiraEventName({
        webhookEvent: 'jira:issue_updated',
        changelog: { items: [{ field: 'status' }] },
      }),
    ).toBe('status_changed');
    expect(
      jiraEventName({
        webhookEvent: 'jira:issue_updated',
        changelog: { items: [{ field: 'summary' }] },
      }),
    ).toBeUndefined();
  });

  it('Slack maps the message subtypes by channel kind', () => {
    expect(slackEventName({ event: { type: 'message', channel_type: 'im' } })).toBe('message_im');
    expect(slackEventName({ event: { type: 'message', channel_type: 'mpim' } })).toBe(
      'message_mpim',
    );
    // A bot message is not a posted message, so it cannot loop.
    expect(slackEventName({ event: { type: 'message', subtype: 'bot_message' } })).toBeUndefined();
  });

  it('Teams only treats a message with a mention entity as an app mention', () => {
    expect(teamsEventName({ type: 'message', entities: [{ type: 'mention' }] })).toBe('app_mention');
    expect(teamsEventName({ type: 'conversationUpdate' })).toBeUndefined();
  });

  it('every declared event is reachable from some delivery', () => {
    // The mirror of the subset check above. Asserting only emitted ⊆ declared
    // lets a declared event sit unreachable forever, because an automation on
    // it can never fire and no test notices. Each provider is driven with the
    // deliveries it actually sends, and every name they produce is collected.
    const reachable = new Map<string, Set<string>>();
    const note = (provider: string, name: string | undefined) => {
      if (name === undefined) return;
      const set = reachable.get(provider) ?? new Set<string>();
      set.add(name);
      reachable.set(provider, set);
    };

    for (const [kind, actions] of Object.entries(GITHUB_EVENTS)) {
      for (const action of Object.keys(actions)) {
        note('github', providerEventName('github', { 'x-github-event': kind }, { action }));
      }
    }
    note(
      'github',
      providerEventName('github', { 'x-github-event': 'pull_request' }, {
        action: 'closed',
        pull_request: { merged: true },
      }),
    );
    // A comment mentioning someone is the `*_mentioned` event, not `*_commented`.
    note(
      'github',
      providerEventName('github', { 'x-github-event': 'issue_comment' }, {
        action: 'created',
        comment: { body: 'ping @openhands' },
      }),
    );
    note(
      'github',
      providerEventName('github', { 'x-github-event': 'pull_request_review_comment' }, {
        action: 'created',
        comment: { body: 'ping @openhands' },
      }),
    );

    for (const channelType of ['im', 'mpim', 'group', 'channel']) {
      note('slack', slackEventName({ event: { type: 'message', channel_type: channelType } }));
    }
    note('slack', slackEventName({ event: { type: 'reaction_added' } }));
    note('slack', slackEventName({ event: { type: 'member_joined_channel' } }));
    note('slack', slackEventName({ event: { type: 'app_mention' } }));

    note('linear', linearEventName({ type: 'Issue', action: 'create', data: { id: 'i1' } }));
    note('linear', linearEventName({ type: 'Comment', action: 'create', data: { id: 'c1' } }));
    note('linear', linearEventName({ type: 'AgentSession', action: 'create', data: { id: 'a1' } }));
    note('linear', linearEventName({ type: 'Issue', action: 'update', data: { updatedFrom: { stateId: 's' } } }));
    note('linear', linearEventName({ type: 'Issue', action: 'update', data: { updatedFrom: { assigneeId: 'u' } } }));
    note('linear', linearEventName({ type: 'Issue', action: 'update', data: { updatedFrom: { labelIds: ['l'] } } }));

    note('jira', jiraEventName({ webhookEvent: 'jira:issue_created' }));
    note('jira', jiraEventName({ webhookEvent: 'jira:comment_created' }));
    note('jira', jiraEventName({ webhookEvent: 'jira:issue_updated', changelog: { items: [{ field: 'status' }] } }));
    note('jira', jiraEventName({ webhookEvent: 'jira:issue_updated', changelog: { items: [{ field: 'labels' }] } }));

    for (const objectKind of ['push', 'merge_request', 'note']) {
      note('gitlab', gitlabEventName({ object_kind: objectKind }));
    }
    // A note that @-mentions the bot is `bot_mentioned`; the note text lives
    // under `object_attributes.note`.
    note(
      'gitlab',
      gitlabEventName({ object_kind: 'note', object_attributes: { note: 'ping @openhands' } }),
    );

    for (const eventType of [
      'git.push',
      'git.pullrequest.created',
      'git.pullrequest.updated',
      'git.pullrequest.merged',
      'ms.vss-code.git.pull-request-comment-event',
      'workitem.created',
      'workitem.commented',
    ]) {
      note('azure_devops', azureEventName({ eventType }));
    }
    // Azure's terminal PR statuses are `completed` and `abandoned`.
    note('azure_devops', azureEventName({ eventType: 'git.pullrequest.updated', resource: { status: 'completed' } }));
    note(
      'azure_devops',
      azureEventName({
        eventType: 'ms.vss-code.git.pull-request-comment-event',
        resource: { comment: 'ping @openhands' },
      }),
    );
    note('azure_devops', azureEventName({ eventType: 'workitem.updated', resource: { fields: { 'System.AssignedTo': 'a' } } }));
    note('azure_devops', azureEventName({ eventType: 'workitem.updated', resource: { fields: { 'System.Tags': 't' } } }));

    note('teams', teamsEventName({ type: 'message', text: 'hi' }));
    note('teams', teamsEventName({ type: 'message', entities: [{ type: 'mention' }] }));

    // `message_dm` and `message_im` are two schema names for one Slack signal:
    // a direct message arrives with `channel_type: 'im'`, and Slack sends no
    // field that separates a "dm" from an "im". Mapping one is the whole
    // choice available, so this pair is exempt from the reachability rule
    // rather than split on a distinction the payload does not carry.
    const AMBIGUOUS = new Set(['slack.message_dm']);
    // Jira publishes no `agent_session_created` webhook event. The schema
    // lists the name for both Jira and Linear because it is a Linear concept;
    // for Jira nothing can produce it, so it is exempt rather than faked.
    const NOT_SENT_BY_PROVIDER = new Set(['jira.agent_session_created']);

    const unreachable: string[] = [];
    for (const provider of ['github', 'slack', 'linear', 'jira', 'gitlab', 'azure_devops', 'teams']) {
      const emitted = reachable.get(provider) ?? new Set<string>();
      for (const declared of declaredEvents(provider)) {
        const name = `${provider}.${declared}`;
        if (!emitted.has(declared) && !AMBIGUOUS.has(name) && !NOT_SENT_BY_PROVIDER.has(name)) {
          unreachable.push(name);
        }
      }
    }
    expect(unreachable, 'declared events no delivery can produce').toEqual([]);
  });

  it('maps both Azure terminal statuses to pull_request_closed', () => {
    // Azure never sends `closed`; its terminal PR statuses are `completed`
    // (merged) and `abandoned` (declined).
    for (const status of ['completed', 'abandoned']) {
      expect(
        azureEventName({ eventType: 'git.pullrequest.updated', resource: { status } }),
      ).toBe('pull_request_closed');
    }
    expect(
      azureEventName({ eventType: 'git.pullrequest.updated', resource: { status: 'active' } }),
    ).toBe('pull_request_updated');
  });

  it('never invents a Jira event the provider does not send', () => {
    // `agent_session_created` is a Linear concept the schema lists for Jira
    // too; Jira publishes no such webhook event.
    expect(jiraEventName({ webhookEvent: 'jira:agent_session_created' })).toBeUndefined();
  });

  it('an unknown delivery maps to undefined instead of a guessed name', () => {
    expect(gitlabEventName({ object_kind: 'pipeline' })).toBeUndefined();
    expect(azureEventName({ eventType: 'ms.vss-release.deployment-completed-event' })).toBeUndefined();
    expect(providerEventName('jira', {}, { webhookEvent: 'jira:worklog_updated' })).toBeUndefined();
    expect(providerEventName('github', { 'x-github-event': 'fork' }, {})).toBeUndefined();
  });
});

describe('real provider payload shapes', () => {
  it('Linear sends updatedFrom beside data, not inside it', () => {
    expect(
      providerEventName('linear', {}, {
        type: 'Issue',
        action: 'update',
        data: { id: 'i1', stateId: 's2' },
        updatedFrom: { stateId: 's1' },
      }),
    ).toBe('issue_state_changed');
  });

  it('Azure PR comments carry an object with content', () => {
    expect(
      providerEventName('azure_devops', {}, {
        eventType: 'ms.vss-code.git.pull-request-comment-event',
        resource: { comment: { content: 'ping @openhands' }, pullRequest: { pullRequestId: 12 } },
      }),
    ).toBe('pull_request_mentioned');
  });

  it('an email address is not a mention, so a plain comment stays a comment', () => {
    const body = {
      action: 'created',
      issue: { number: 1 },
      comment: { body: 'mail me at foo@bar.com' },
    };
    expect(providerEventName('github', { 'x-github-event': 'issue_comment' }, body)).toBe(
      'issue_commented',
    );
  });

  it('a comment on a pull request is a pull-request mention', () => {
    const body = {
      action: 'created',
      issue: { number: 1, pull_request: { url: 'u' } },
      comment: { body: 'hey @grace can you look?' },
    };
    expect(providerEventName('github', { 'x-github-event': 'issue_comment' }, body)).toBe(
      'pull_request_mentioned',
    );
  });
});
