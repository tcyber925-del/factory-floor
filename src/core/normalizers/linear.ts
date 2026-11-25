import { at, compact, type Fields, pluck, str, strings } from './shared';

/** Linear. Keys: assignee_ids, creator_ids, labels, project_ids, state_ids, team_ids, issue_ids. */
export function normalizeLinear(event: string, payload: unknown): Fields {
  const data = at(payload, 'data');

  const base = compact({
    assignee_ids: strings(at(data, 'assigneeId')),
    creator_ids: strings(at(data, 'creatorId')),
    labels: pluck(at(data, 'labels'), 'name'),
    project_ids: strings(at(data, 'projectId')),
    state_ids: strings(at(data, 'stateId')),
    team_ids: strings(at(data, 'teamId')),
    issue_ids: strings(at(data, 'id')),
    keywords: strings(at(data, 'title')),
  });

  return base;
}

/** Linear comment payloads carry the issue on the comment, not the data root. */
export function linearIssueIds(payload: unknown): string[] {
  const issue = at(payload, 'data', 'issueId') ?? at(payload, 'data', 'issue', 'id');
  return strings(issue);
}

export function linearIdentifier(payload: unknown): string | undefined {
  return str(at(payload, 'data', 'identifier'));
}
