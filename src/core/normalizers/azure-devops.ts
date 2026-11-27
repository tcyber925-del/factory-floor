import { at, branchFromRef, compact, type Fields, isRecord, keywordsFrom, str, strings } from './shared';

function repoName(payload: unknown): string[] {
  const name = strings(at(payload, 'resource', 'repository', 'name'));
  const project = strings(at(payload, 'resource', 'repository', 'project', 'name'));
  if (name.length === 0) return [];
  return [project[0] === undefined ? name[0]! : `${project[0]}/${name[0]}`];
}

/**
 * A PR comment's text. The real payload nests it under `comment.content`; the
 * bare-string form only appears in hand-written fixtures, so both are read.
 */
function commentText(resource: unknown): string | undefined {
  return str(at(resource, 'comment')) ?? str(at(resource, 'comment', 'content'));
}

/** @handles in free text, used for the `mentioned` field. */
function mentionedIn(value: unknown): string[] {
  const text = str(value);
  if (text === undefined) return [];
  return (text.match(/@([A-Za-z0-9_.-]+)/g) ?? []).map((handle) => handle.slice(1));
}

/**
 * Work item fields, as Azure names them under `resource.fields`. The schema
 * declares these only for the `work_item_*` events, and restrictToDeclared
 * drops them elsewhere.
 */
function workItemFields(payload: unknown): Fields {
  const fields = at(payload, 'resource', 'fields');
  if (!isRecord(fields)) return {};
  return compact({
    assignees: strings(at(fields, 'System.AssignedTo', 'uniqueName')),
    authors: strings(at(fields, 'System.CreatedBy', 'uniqueName')),
    // Azure stores tags as one semicolon-delimited string, not a list.
    labels: strings(at(fields, 'System.Tags'))
      .flatMap((tags) => tags.split(';'))
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0),
    work_item_types: strings(at(fields, 'System.WorkItemType')),
    mentioned: mentionedIn(at(fields, 'System.Description')),
  });
}

/**
 * Azure DevOps. Keys: repos, source_repos, branches, base_branches, and the
 * work item fields for the `work_item_*` events.
 */
export function normalizeAzureDevops(event: string, payload: unknown): Fields {
  const resource = at(payload, 'resource');

  if (event === 'work_item_mentioned') {
    // A work item comment arrives under `resource.fields['System.History']`;
    // `System.Description` is the work item body, so reading it would never
    // name whoever the comment mentioned.
    const comment = str(at(resource, 'fields', 'System.History'));
    return compact({ ...workItemFields(payload), mentioned: mentionedIn(comment) });
  }

  if (event.startsWith('work_item_')) {
    return workItemFields(payload);
  }

  const repo = repoName(payload);

  if (event === 'pull_request_commented' || event === 'pull_request_mentioned') {
    // The comment event carries the text under `resource.comment`; reading
    // `description` would name whoever the PR body mentions, never the comment
    // that fired the event.
    const comment = commentText(resource);
    return compact({
      repos: repo,
      source_repos: repo,
      branches: strings(branchFromRef(at(resource, 'sourceRefName'))),
      base_branches: strings(branchFromRef(at(resource, 'targetRefName'))),
      keywords: keywordsFrom(comment),
      mentioned: mentionedIn(comment),
    });
  }

  if (event.startsWith('pull_request_')) {
    return compact({
      repos: repo,
      source_repos: repo,
      branches: strings(branchFromRef(at(resource, 'sourceRefName'))),
      base_branches: strings(branchFromRef(at(resource, 'targetRefName'))),
      mentioned: mentionedIn(at(resource, 'description')),
    });
  }

  return compact({
    repos: repo,
    branches: strings(branchFromRef(at(resource, 'refName'))),
  });
}
