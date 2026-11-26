import { at, compact, type Fields, keywordsFrom, pluck, str, strings } from './shared';

/** @handles in comment text, used for `mentioned_user_ids` matching by name. */
function mentionedIn(value: unknown): string[] {
  const text = str(value);
  if (text === undefined) return [];
  return (text.match(/@([A-Za-z0-9_.-]+)/g) ?? []).map((handle) => handle.slice(1));
}

/**
 * Linear. Keys: assignee_ids, creator_ids, labels, project_ids, projects,
 * state_ids, states, team_ids, teams, issue_ids, issues, keywords,
 * mentioned_user_ids.
 *
 * A comment carries the issue under `data.issueId`, not `data.id`; reading the
 * comment's own id left `issue_ids` pointing at the comment.
 */
export function normalizeLinear(event: string, payload: unknown): Fields {
  const data = at(payload, 'data');

  if (event === 'comment_created') {
    const issue = at(data, 'issue');
    return compact({
      creator_ids: strings(at(data, 'userId') ?? at(data, 'creatorId')),
      issue_ids: strings(at(data, 'issueId') ?? at(issue, 'id')),
      issues: strings(at(issue, 'identifier') ?? at(data, 'issueIdentifier')),
      labels: pluck(at(issue, 'labels'), 'name'),
      project_ids: strings(at(issue, 'projectId')),
      projects: strings(at(issue, 'project', 'name')),
      state_ids: strings(at(issue, 'stateId')),
      states: strings(at(issue, 'state', 'name')),
      team_ids: strings(at(issue, 'teamId')),
      teams: strings(at(issue, 'team', 'name')),
      mentioned_user_ids: mentionedIn(at(data, 'body')),
    });
  }

  if (event === 'agent_session_created') {
    // A session started from an issue carries that issue's labels; one started
    // without an issue carries its own on `data`.
    const issue = at(data, 'issue');
    return compact({
      creator_ids: strings(at(data, 'creatorId')),
      labels: pluck(at(issue, 'labels') ?? at(data, 'labels'), 'name'),
      project_ids: strings(at(data, 'projectId')),
      projects: strings(at(data, 'project', 'name')),
      team_ids: strings(at(data, 'teamId')),
      teams: strings(at(data, 'team', 'name')),
      keywords: keywordsFrom(str(at(data, 'title'))),
    });
  }

  return compact({
    assignee_ids: strings(at(data, 'assigneeId')),
    creator_ids: strings(at(data, 'creatorId')),
    labels: pluck(at(data, 'labels'), 'name'),
    project_ids: strings(at(data, 'projectId')),
    projects: strings(at(data, 'project', 'name')),
    state_ids: strings(at(data, 'stateId')),
    states: strings(at(data, 'state', 'name')),
    team_ids: strings(at(data, 'teamId')),
    teams: strings(at(data, 'team', 'name')),
    keywords: keywordsFrom(str(at(data, 'title'))),
    mentioned_user_ids: mentionedIn(at(data, 'description')),
  });
}
