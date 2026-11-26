import { describe, expect, it } from 'vitest';
import { matchesFilters } from '../../src/core/matcher';
import { normalize } from '../../src/core/normalizers';

/**
 * The key names here are the contract. The matcher matches `repos`; if a
 * normalizer emits `repository` instead, the automation silently never fires.
 * Keys come from schemas/warp/v1alpha1/automation.schema.json, which is
 * generated from the Factory file parser and is authoritative.
 */
function keysOf(fields: Record<string, unknown>): string[] {
  return Object.keys(fields).sort();
}

describe('normalizer: github', () => {
  const issueLabeled = {
    action: 'labeled',
    label: { name: 'factory' },
    issue: {
      number: 12,
      title: 'Crash on boot',
      body: 'The service dies at startup',
      user: { login: 'ada', type: 'User' },
      assignees: [{ login: 'grace' }],
      labels: [{ name: 'factory' }, { name: 'bug' }],
    },
    repository: { full_name: 'acme/payments', default_branch: 'main' },
  };

  const commentMention = {
    action: 'created',
    issue: {
      number: 12,
      title: 'Crash on boot',
      body: 'Ping @ada about this',
      user: { login: 'ada', type: 'User' },
      assignees: [],
      labels: [],
    },
    comment: { body: 'hey @grace can you look?', user: { login: 'linus', type: 'User' } },
    repository: { full_name: 'acme/payments', default_branch: 'main' },
  };

  it('reads authors, keywords, and mentions from the comment, not the issue', () => {
    // The comment is what fired the event. Reading the issue would name
    // `ada` (the issue author, mentioned in its body) and never `grace`.
    const { fields } = normalize('github', 'issue_mentioned', commentMention);
    expect(fields.authors).toEqual(['linus']);
    expect(fields.mentioned).toEqual(['grace']);
    expect(fields.keywords).toEqual(['hey', 'grace', 'can', 'you', 'look']);
  });

  it('does not read an email address in the comment as a mention', () => {
    const payload = {
      ...commentMention,
      comment: { body: 'mail me at foo@bar.com', user: { login: 'linus', type: 'User' } },
    };
    const { fields } = normalize('github', 'issue_mentioned', payload);
    // Absent proves the comment was read: the issue body still mentions @ada.
    expect(fields.mentioned ?? []).toEqual([]);
  });

  it('still fires issue_commented for a comment that mentions someone', () => {
    // A comment with an `@` is both a comment and a mention; neither event
    // should swallow the other.
    const { fields } = normalize('github', 'issue_commented', commentMention);
    expect(fields.authors).toEqual(['linus']);
    expect(fields.keywords).toEqual(['hey', 'grace', 'can', 'you', 'look']);
  });

  it('emits the documented filter keys for issue_labeled', () => {
    const { fields } = normalize('github', 'issue_labeled', issueLabeled);
    expect(keysOf(fields)).toEqual(['assignees', 'authors', 'labels', 'repos', 'skip_bots']);
  });

  it('maps repository.full_name to repos', () => {
    const { fields } = normalize('github', 'issue_labeled', issueLabeled);
    expect(fields.repos).toEqual(['acme/payments']);
  });

  it('maps label names to labels', () => {
    const { fields } = normalize('github', 'issue_labeled', issueLabeled);
    expect(fields.labels).toEqual(['factory', 'bug']);
  });

  it('maps the issue author to authors', () => {
    const { fields } = normalize('github', 'issue_labeled', issueLabeled);
    expect(fields.authors).toEqual(['ada']);
  });

  it('maps assignees to logins', () => {
    const { fields } = normalize('github', 'issue_labeled', issueLabeled);
    expect(fields.assignees).toEqual(['grace']);
  });

  it('reports a bot author beside the fields so skip_bots can drop it', () => {
    const botPayload = {
      ...issueLabeled,
      issue: { ...issueLabeled.issue, user: { login: 'dependabot[bot]', type: 'Bot' } },
    };
    const { bot } = normalize('github', 'issue_labeled', botPayload);
    expect(bot).toEqual({ isBot: true, isSelf: false });
  });

  it('reports a human author as not a bot', () => {
    const { bot } = normalize('github', 'issue_labeled', issueLabeled);
    expect(bot).toEqual({ isBot: false, isSelf: false });
  });

  it('emits pr_numbers and base_branches for pull_request_opened', () => {
    const prPayload = {
      action: 'opened',
      pull_request: {
        number: 7,
        title: 'Add retries',
        body: 'Retries the flaky call',
        user: { login: 'ada', type: 'User' },
        head: { ref: 'feature/retries' },
        base: { ref: 'main' },
        labels: [{ name: 'bug' }],
        assignees: [],
      },
      repository: { full_name: 'acme/payments' },
    };
    const { fields } = normalize('github', 'pull_request_opened', prPayload);
    expect(fields.pr_numbers).toEqual([7]);
    // PR events declare base_branches but not branches: the head branch is not
    // a filter key, so it must not be emitted as one.
    expect(fields.base_branches).toEqual(['main']);
    expect(fields.branches).toBeUndefined();
    expect(fields.repos).toEqual(['acme/payments']);
  });

  it('emits branches and paths for push', () => {
    const pushPayload = {
      ref: 'refs/heads/main',
      commits: [{ added: ['src/a.ts'], modified: ['src/b.ts'], removed: [] }],
      repository: { full_name: 'acme/payments' },
      pusher: { name: 'ada' },
    };
    const { fields } = normalize('github', 'push', pushPayload);
    expect(fields.branches).toEqual(['main']);
    expect(fields.paths).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('returns no fields for an unrecognized payload', () => {
    const { fields } = normalize('github', 'issue_labeled', {});
    expect(fields).toEqual({});
  });
});

describe('normalizer: slack', () => {
  it('emits channel_ids, user_ids, and keywords for app_mention', () => {
    const payload = {
      type: 'event_callback',
      event: {
        type: 'app_mention',
        channel: 'C123',
        user: 'U456',
        text: 'hey <@UBOT> please deploy the api',
      },
    };
    const { fields } = normalize('slack', 'app_mention', payload);
    expect(fields.channel_ids).toEqual(['C123']);
    expect(fields.user_ids).toEqual(['U456']);
    expect(keysOf(fields)).toEqual(['channel_ids', 'keywords', 'user_ids']);
  });

  it('emits emojis and item_user_ids for reaction_added', () => {
    const payload = {
      event: {
        type: 'reaction_added',
        user: 'U456',
        reaction: 'eyes',
        item: { channel: 'C123', ts: '1.2' },
        item_user: 'U789',
      },
    };
    const { fields } = normalize('slack', 'reaction_added', payload);
    expect(fields.emojis).toEqual(['eyes']);
    expect(fields.item_user_ids).toEqual(['U789']);
    expect(fields.channel_ids).toEqual(['C123']);
  });
});

describe('normalizer: linear', () => {
  it('emits the documented keys for issue_created', () => {
    const payload = {
      action: 'create',
      type: 'Issue',
      data: {
        id: 'iss_1',
        identifier: 'ENG-12',
        title: 'Login fails',
        assigneeId: 'u_assignee',
        creatorId: 'u_creator',
        projectId: 'p_1',
        stateId: 's_1',
        teamId: 't_1',
        labels: [{ name: 'bug' }],
      },
    };
    const { fields } = normalize('linear', 'issue_created', payload);
    expect(keysOf(fields)).toEqual([
      'assignee_ids',
      'creator_ids',
      'labels',
      'project_ids',
      'state_ids',
      'team_ids',
    ]);
    expect(fields.assignee_ids).toEqual(['u_assignee']);
    expect(fields.labels).toEqual(['bug']);
    expect(fields.team_ids).toEqual(['t_1']);
  });
});

describe('normalizer: jira', () => {
  it('emits project_keys, labels, and status_ids', () => {
    const payload = {
      webhookEvent: 'jira:issue_created',
      issue: {
        key: 'ENG-7',
        fields: {
          summary: 'Payment retry loop',
          description: 'Retries never stop',
          labels: ['bug'],
          project: { key: 'ENG' },
          status: { id: '10001' },
        },
      },
    };
    const { fields } = normalize('jira', 'issue_created', payload);
    expect(fields.project_keys).toEqual(['ENG']);
    expect(fields.labels).toEqual(['bug']);
    // issue_created declares only labels and project_keys; status_ids belongs
    // to status_changed and keywords to the mention events.
    expect(keysOf(fields)).toEqual(['labels', 'project_keys']);
  });
});

describe('normalizer: gitlab', () => {
  it('emits repos and base_branches for merge_request', () => {
    const payload = {
      object_kind: 'merge_request',
      project: { path_with_namespace: 'acme/payments' },
      object_attributes: {
        action: 'open',
        source_branch: 'feature/x',
        target_branch: 'main',
        iid: 3,
      },
    };
    const { fields } = normalize('gitlab', 'merge_request', payload);
    expect(fields.repos).toEqual(['acme/payments']);
    expect(fields.base_branches).toEqual(['main']);
    expect(fields.branches).toBeUndefined();
  });

  it('emits actions for merge_request', () => {
    const payload = {
      object_kind: 'merge_request',
      project: { path_with_namespace: 'acme/payments' },
      object_attributes: { action: 'merge', source_branch: 'a', target_branch: 'main', iid: 3 },
    };
    const { fields } = normalize('gitlab', 'merge_request', payload);
    expect(fields.actions).toEqual(['merge']);
  });
});

describe('normalizer: azure_devops', () => {
  it('emits repos and source_repos for pull_request_created', () => {
    const payload = {
      eventType: 'git.pullrequest.created',
      resource: {
        pullRequestId: 5,
        sourceRefName: 'refs/heads/feature/x',
        targetRefName: 'refs/heads/main',
        repository: { name: 'payments', project: { name: 'acme' } },
        createdBy: { uniqueName: 'ada@acme.test' },
      },
    };
    const { fields } = normalize('azure_devops', 'pull_request_created', payload);
    expect(fields.repos).toEqual(['acme/payments']);
    expect(fields.base_branches).toEqual(['main']);
    expect(fields.source_repos).toEqual(['acme/payments']);
  });
});

describe('normalizer: teams', () => {
  it('emits channel_ids, team_ids, and user_ids for app_mention', () => {
    const payload = {
      type: 'message',
      channel: { id: '19:abc' },
      team: { id: 'team-1' },
      from: { id: 'user-1', name: 'Ada' },
      text: '<at>Factory</at> deploy please',
    };
    const { fields } = normalize('teams', 'app_mention', payload);
    expect(fields.channel_ids).toEqual(['19:abc']);
    expect(fields.team_ids).toEqual(['team-1']);
    expect(fields.user_ids).toEqual(['user-1']);
  });
});

describe('normalizer: webhook and factory', () => {
  it('passes the raw payload through for webhook received', () => {
    const payload = { level: 'fatal', message: 'db down' };
    const { fields } = normalize('webhook', 'received', payload, { webhookId: 'wh_1' });
    expect(fields.webhook_ids).toEqual(['wh_1']);
    expect(fields.payload).toEqual(payload);
  });

  it('emits stages for factory work_item_stage_changed', () => {
    const { fields } = normalize('factory', 'work_item_stage_changed', { to: 'REVIEW' });
    expect(fields.stages).toEqual(['REVIEW']);
  });
});

describe('normalizer: envelope', () => {
  it('builds a FactoryEvent with provider, event, and receivedAt', () => {
    const { event } = normalize('slack', 'app_mention', {
      event: { type: 'app_mention', channel: 'C1', user: 'U1', text: 'hi' },
    });
    expect(event.provider).toBe('slack');
    expect(event.event).toBe('app_mention');
    expect(typeof event.receivedAt).toBe('string');
    expect(event.id).toBeTruthy();
  });

  it('never throws on a malformed payload', () => {
    expect(() => normalize('github', 'issue_labeled', null)).not.toThrow();
    expect(() => normalize('slack', 'app_mention', 'not-an-object')).not.toThrow();
    expect(normalize('github', 'issue_labeled', null).fields).toEqual({});
  });
});

describe('keywords are words, and a comment bot is the commenter', () => {
  it('a single keyword matches text containing it', () => {
    // `keywords` is a stringMatcher, and `in` compares whole values. Emitting
    // the raw sentence made a one-word filter match nothing.
    const { fields } = normalize('github', 'issue_commented', {
      repository: { full_name: 'acme/payments' },
      issue: { number: 1, title: 'deploy is broken', body: '', labels: [], user: { login: 'ada', type: 'User' } },
      comment: { body: 'please deploy this', user: { login: 'linus', type: 'User' } },
    });
    expect(fields.keywords).toContain('deploy');
    expect(matchesFilters({ keywords: ['deploy'] }, fields)).toBe(true);
  });

  it('skip_bots sees a bot commenter, not the human issue author', () => {
    const payload = {
      repository: { full_name: 'acme/payments' },
      issue: { number: 1, title: 't', body: '', labels: [], user: { login: 'ada', type: 'User' } },
      comment: { body: 'automated', user: { login: 'renovate[bot]', type: 'Bot' } },
    };
    const event = normalize('github', 'issue_commented', payload);
    expect(event.bot).toEqual({ isBot: true, isSelf: false });
  });
});

describe('azure work item tags', () => {
  it('splits System.Tags into separate labels', () => {
    const { fields } = normalize('azure_devops', 'work_item_created', {
      resource: { id: 7, fields: { 'System.Tags': 'bug; urgent ; ' } },
    });
    expect(fields.labels).toEqual(['bug', 'urgent']);
  });
});

describe('payload paths the providers actually use', () => {
  it('reads Teams ids from channelData', () => {
    const { fields } = normalize('teams', 'message_posted', {
      text: 'deploy please',
      channelData: { channel: { id: '19:chan' }, team: { id: '19:team' } },
      from: { id: '29:user' },
    });
    expect(fields.channel_ids).toEqual(['19:chan']);
    expect(fields.team_ids).toEqual(['19:team']);
  });

  it('reads a workflow run author from actor', () => {
    const { fields } = normalize('github', 'workflow_run_completed', {
      repository: { full_name: 'acme/payments' },
      workflow_run: { name: 'ci', head_branch: 'main', conclusion: 'success', actor: { login: 'ada' } },
    });
    expect(fields.authors).toEqual(['ada']);
  });

  it('treats a PR conversation comment as a pull-request comment with PR fields', () => {
    const payload = {
      repository: { full_name: 'acme/payments' },
      issue: { number: 3, title: 'x', labels: [{ name: 'bug' }], user: { login: 'ada' }, pull_request: { url: 'u' } },
      comment: { body: 'plain note', user: { login: 'linus' } },
    };
    const { fields } = normalize('github', 'pull_request_commented', payload);
    expect(fields.repos).toEqual(['acme/payments']);
    expect(fields.labels).toEqual(['bug']);
  });
});
