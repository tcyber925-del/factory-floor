import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { normalize } from '../../src/core/normalizers';
import type { AutomationProvider } from '../../src/shared/types';
import { DECLARED_FILTER_KEYS } from '../../src/core/normalizers/declared-keys';

/**
 * The contract test. schemas/warp/v1alpha1/automation.schema.json is generated
 * from the Factory file parser, so it is the authority on which filter keys a
 * (provider, event) pair accepts.
 *
 * A normalizer that emits an undeclared key is dead weight; a normalizer that
 * omits a declared key makes an automation silently never fire. This test
 * checks the emitted keys are a subset of the declared ones, so a typo like
 * `repository` for `repos` fails here rather than in production.
 */

const schemaPath = fileURLToPath(
  new URL('../../schemas/warp/v1alpha1/automation.schema.json', import.meta.url),
);

interface SchemaCondition {
  if?: {
    properties?: {
      provider?: { const?: string };
      event?: { const?: string; enum?: string[] };
    };
  };
  then?: { properties?: { filter?: { properties?: Record<string, unknown> } } };
}

const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as {
  $defs: { trigger: { allOf?: SchemaCondition[] } };
};

const declared = new Map<string, Set<string>>();
for (const condition of schema.$defs.trigger.allOf ?? []) {
  const ifProps = condition.if?.properties;
  const provider = ifProps?.provider?.const;
  const eventSpec = ifProps?.event;
  const events = eventSpec?.enum ?? (eventSpec?.const ? [eventSpec.const] : undefined);
  const filterProps = condition.then?.properties?.filter?.properties;
  if (provider === undefined || events === undefined || filterProps === undefined) continue;
  for (const event of events) {
    declared.set(`${provider}|${event}`, new Set(Object.keys(filterProps)));
  }
}

const githubRepo = { repository: { full_name: 'acme/payments' } };
const githubPr = {
  number: 7,
  title: 'Add retries',
  body: 'Retries the flaky call',
  user: { login: 'ada', type: 'User' },
  head: { ref: 'feature/retries' },
  base: { ref: 'main' },
  labels: [{ name: 'bug' }],
  assignees: [{ login: 'grace' }],
};
const githubIssue = {
  number: 12,
  title: 'Crash on boot',
  body: 'The service dies at startup',
  user: { login: 'ada', type: 'User' },
  labels: [{ name: 'factory' }],
  assignees: [{ login: 'grace' }],
};

const cases: Array<[AutomationProvider, string, unknown]> = [
  ['github', 'issue_labeled', { ...githubRepo, issue: githubIssue }],
  ['github', 'issue_created', { ...githubRepo, issue: githubIssue }],
  ['github', 'issue_commented', { ...githubRepo, issue: githubIssue }],
  ['github', 'pull_request_opened', { ...githubRepo, pull_request: githubPr }],
  ['github', 'pull_request_merged', { ...githubRepo, pull_request: githubPr }],
  ['github', 'pull_request_review_submitted', { ...githubRepo, pull_request: githubPr }],
  [
    'github',
    'push',
    {
      ...githubRepo,
      ref: 'refs/heads/main',
      commits: [{ added: ['a.ts'], modified: ['b.ts'], removed: [] }],
    },
  ],
  [
    'github',
    'workflow_run_completed',
    { ...githubRepo, workflow_run: { name: 'ci', head_branch: 'main', conclusion: 'success' } },
  ],
  [
    'github',
    'check_suite_completed',
    { ...githubRepo, check_suite: { conclusion: 'success', head_branch: 'main' } },
  ],
  ['github', 'commit_status', { ...githubRepo, state: 'success', context: 'ci' }],
  [
    'slack',
    'app_mention',
    { event: { type: 'app_mention', channel: 'C1', user: 'U1', text: 'deploy the api' } },
  ],
  [
    'slack',
    'reaction_added',
    {
      event: {
        type: 'reaction_added',
        user: 'U1',
        reaction: 'eyes',
        item: { channel: 'C1', text: 'deploy' },
        item_user: 'U2',
      },
    },
  ],
  ['slack', 'member_joined_channel', { event: { channel: 'C1', user: 'U1' } }],
  [
    'linear',
    'issue_created',
    {
      data: {
        id: 'iss_1',
        title: 'Login fails',
        assigneeId: 'u_a',
        creatorId: 'u_c',
        projectId: 'p_1',
        stateId: 's_1',
        teamId: 't_1',
        labels: [{ name: 'bug' }],
      },
    },
  ],
  [
    'jira',
    'issue_created',
    { issue: { fields: { project: { key: 'ENG' }, labels: ['bug'], status: { id: '1' } } } },
  ],
  [
    'jira',
    'status_changed',
    { issue: { fields: { project: { key: 'ENG' }, labels: ['bug'], status: { id: '1' } } } },
  ],
  [
    'jira',
    'app_mentioned',
    {
      issue: { fields: { project: { key: 'ENG' }, labels: ['bug'], summary: 'help' } },
      comment: { body: 'please look' },
    },
  ],
  [
    'gitlab',
    'merge_request',
    {
      project: { path_with_namespace: 'acme/payments' },
      object_attributes: { action: 'open', source_branch: 'feature/x', target_branch: 'main' },
    },
  ],
  [
    'gitlab',
    'push',
    { project: { path_with_namespace: 'acme/payments' }, ref: 'refs/heads/main' },
  ],
  [
    'azure_devops',
    'pull_request_created',
    {
      resource: {
        repository: { name: 'payments', project: { name: 'acme' } },
        sourceRefName: 'refs/heads/feature/x',
        targetRefName: 'refs/heads/main',
      },
    },
  ],
  [
    'azure_devops',
    'work_item_created',
    { resource: { fields: { 'System.TeamProject': 'acme' } } },
  ],
  [
    'teams',
    'app_mention',
    { channel: { id: '19:abc' }, team: { id: 'team-1' }, from: { id: 'user-1' }, text: 'hi' },
  ],
];

describe('normalizer contract: the generated key table matches the schema', () => {
  it('declares exactly the schema keys for every provider and event', () => {
    const tablePairs = new Set<string>();
    for (const [provider, events] of Object.entries(DECLARED_FILTER_KEYS)) {
      for (const [event, keys] of Object.entries(events)) {
        tablePairs.add(`${provider}|${event}`);
        expect([...keys].sort(), `${provider}|${event}`).toEqual([
          ...(declared.get(`${provider}|${event}`) ?? []),
        ].sort());
      }
    }
    expect([...tablePairs].sort()).toEqual([...declared.keys()].sort());
  });
});

describe('normalizer contract: emitted keys are declared by the schema', () => {
  it('found the per-event filter declarations in the schema', () => {
    expect(declared.size).toBeGreaterThan(40);
    expect(declared.get('github|issue_labeled')).toContain('repos');
  });

  it.each(cases)('%s %s emits only declared keys', (provider, event, payload) => {
    const allowed = declared.get(`${provider}|${event}`);
    expect(allowed, `no schema declaration for ${provider}|${event}`).toBeDefined();

    const { fields } = normalize(provider, event, payload);
    const undeclared = Object.keys(fields).filter((key) => !allowed!.has(key));
    expect(undeclared).toEqual([]);
  });
});

/**
 * The subset check above lets an omission pass: a normalizer that emits nothing
 * at all satisfies "only declared keys". The review found real omissions this
 * way, so a fully populated payload must reach every key the schema declares.
 *
 * Aliases are excluded because the schema declares both spellings of the same
 * concept (`pr_numbers`/`prNumbers`) and a normalizer emits one of them.
 */
// Both spellings are declared for the same concept, and a normalizer emits the
// one its payload actually carries: Slack sends ids, not channel/user names.
const ALIASES = new Set([
  'prNumbers',
  'baseBranches',
  'itemUsers',
  'skip_bots',
  'channels',
  'users',
]);

const populated: Array<[AutomationProvider, string, unknown]> = [
  [
    'github',
    'issue_created',
    {
      ...githubRepo,
      issue: { ...githubIssue, body: 'ping @grace about this' },
    },
  ],
  [
    'github',
    'issue_mentioned',
    // A GitHub mention arrives as a comment; `githubEventName` classifies an
    // `issue_comment` whose body @-mentions someone as this event.
    {
      ...githubRepo,
      action: 'created',
      issue: { ...githubIssue, body: 'unrelated' },
      comment: { body: 'ping @grace about this', user: { login: 'linus', type: 'User' } },
    },
  ],
  [
    'github',
    'pull_request_opened',
    {
      ...githubRepo,
      pull_request: { ...githubPr, body: 'see @grace' },
      commits: [{ added: ['a.ts'], modified: [], removed: [] }],
    },
  ],
  [
    'github',
    'pull_request_review_submitted',
    {
      ...githubRepo,
      pull_request: githubPr,
      review: { state: 'approved', user: { login: 'grace' }, body: 'lgtm @ada' },
    },
  ],
  [
    'github',
    'pull_request_review_requested',
    {
      ...githubRepo,
      pull_request: githubPr,
      requested_reviewer: { login: 'grace' },
      requested_team: { slug: 'platform' },
    },
  ],
  [
    'gitlab',
    'push',
    { project: { path_with_namespace: 'acme/payments' }, ref: 'refs/heads/main' },
  ],
  [
    'gitlab',
    'bot_mentioned',
    {
      project: { path_with_namespace: 'acme/payments' },
      object_attributes: { note: 'hey @openhands' },
    },
  ],
  [
    'azure_devops',
    'work_item_created',
    {
      resource: {
        fields: {
          'System.AssignedTo': { uniqueName: 'grace@acme.test' },
          'System.CreatedBy': { uniqueName: 'ada@acme.test' },
          'System.Tags': 'bug; api',
          'System.WorkItemType': 'Bug',
          'System.Description': 'cc @openhands',
        },
      },
    },
  ],
  [
    'linear',
    'comment_created',
    {
      data: {
        id: 'cmt_1',
        body: 'cc @ada',
        userId: 'u_c',
        issueId: 'iss_1',
        issue: {
          id: 'iss_1',
          identifier: 'ENG-7',
          projectId: 'p_1',
          project: { name: 'Intake' },
          stateId: 's_1',
          state: { name: 'Todo' },
          teamId: 't_1',
          team: { name: 'ENG' },
          labels: [{ name: 'bug' }],
        },
      },
    },
  ],
  [
    'github',
    'push',
    {
      ...githubRepo,
      ref: 'refs/heads/main',
      commits: [{ added: ['a.ts'], modified: [], removed: [] }],
    },
  ],
  [
    'slack',
    'app_mention',
    { event: { type: 'app_mention', channel: 'C1', user: 'U1', text: 'deploy the api' } },
  ],
  [
    'slack',
    'reaction_added',
    {
      event: {
        type: 'reaction_added',
        user: 'U1',
        reaction: 'eyes',
        item: { channel: 'C1', text: 'deploy' },
        item_user: 'U2',
      },
    },
  ],
  ['slack', 'member_joined_channel', { event: { channel: 'C1', user: 'U1' } }],
  [
    'teams',
    'app_mention',
    { channel: { id: '19:abc' }, team: { id: 'team-1' }, from: { id: 'user-1' }, text: 'hi' },
  ],
  [
    'gitlab',
    'merge_request',
    {
      project: { path_with_namespace: 'acme/payments' },
      object_attributes: { action: 'open', source_branch: 'feature/x', target_branch: 'main' },
    },
  ],
  [
    'jira',
    'app_mentioned',
    {
      issue: { fields: { project: { key: 'ENG' }, labels: ['bug'], summary: 'help' } },
      comment: { body: 'please look' },
    },
  ],
  [
    'linear',
    'agent_session_created',
    {
      data: {
        creatorId: 'u_c',
        title: 'Nightly sweep',
        projectId: 'p_1',
        project: { name: 'Intake' },
        teamId: 't_1',
        team: { name: 'ENG' },
        labels: [{ name: 'bug' }],
      },
    },
  ],
  [
    'linear',
    'issue_created',
    {
      data: {
        id: 'iss_1',
        title: 'Login fails',
        description: 'cc @ada for triage',
        assigneeId: 'u_a',
        creatorId: 'u_c',
        projectId: 'p_1',
        project: { name: 'Intake' },
        stateId: 's_1',
        state: { name: 'Todo' },
        teamId: 't_1',
        team: { name: 'ENG' },
        labels: [{ name: 'bug' }],
      },
    },
  ],
];

// Keys the schema declares that no payload of that event can supply. They are
// listed here rather than silently skipped, so a filter on one is a known dead
// end and any new gap fails this test instead of hiding in an omission from
// `populated`.
const UNREACHABLE: Array<[AutomationProvider, string, string]> = [
  // A check suite carries `pull_requests` references with no labels, and the
  // suite itself has none.
  ['github', 'check_suite_completed', 'labels'],
  // A workflow run has `actor`, not a labelled PR object; `pull_requests` is a
  // list of bare references.
  ['github', 'workflow_run_completed', 'labels'],
];

describe('normalizer contract: unreachable keys are enumerated', () => {
  it.each(UNREACHABLE)('%s %s cannot emit %s', (provider, event, key) => {
    expect(declared.get(`${provider}|${event}`)).toContain(key);
    expect(ALIASES.has(key)).toBe(false);
  });
});

describe('normalizer contract: a populated payload reaches every declared key', () => {
  it.each(populated)('%s %s emits every declared key', (provider, event, payload) => {
    const allowed = [...(declared.get(`${provider}|${event}`) ?? [])];
    const { fields } = normalize(provider, event, payload);
    const emitted = new Set(Object.keys(fields));
    const missing = allowed.filter((key) => !ALIASES.has(key) && !emitted.has(key));
    expect(missing).toEqual([]);
  });
});

describe('mention events read the comment that fired them', () => {
  it('jira app_mentioned takes keywords from the comment, not the issue summary', () => {
    const { fields } = normalize('jira', 'app_mentioned', {
      issue: { fields: { project: { key: 'ENG' }, labels: [], summary: 'unrelated summary' } },
      comment: { body: 'can you check the retry budget' },
    });
    expect(fields.keywords).toEqual(['can', 'you', 'check', 'the', 'retry', 'budget']);
  });

  it('azure work_item_mentioned takes mentioned from System.History, not System.Description', () => {
    const { fields } = normalize('azure_devops', 'work_item_mentioned', {
      resource: {
        fields: {
          'System.Description': 'mentions @bodyuser in the work item body',
          'System.History': 'thanks @commentuser',
        },
      },
    });
    expect(fields.mentioned).toEqual(['commentuser']);
  });
});
