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

  it('an unknown delivery maps to undefined instead of a guessed name', () => {
    expect(gitlabEventName({ object_kind: 'pipeline' })).toBeUndefined();
    expect(azureEventName({ eventType: 'ms.vss-release.deployment-completed-event' })).toBeUndefined();
    expect(providerEventName('jira', {}, { webhookEvent: 'jira:worklog_updated' })).toBeUndefined();
    expect(providerEventName('github', { 'x-github-event': 'fork' }, {})).toBeUndefined();
  });
});
