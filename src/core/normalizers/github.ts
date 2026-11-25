import {
  at,
  branchFromRef,
  compact,
  type Fields,
  isRecord,
  pluck,
  str,
  strings,
} from './shared';

/**
 * GitHub. Keys follow the automation schema: repos, labels, branches,
 * base_branches, authors, assignees, keywords, mentioned, pr_numbers, paths,
 * states, conclusions, workflows, contexts, reviewers, review_states.
 */

/** The schema default: skip every bot unless the trigger opts in. */
const DEFAULT_SKIP_BOTS = 'all';

function reposOf(payload: unknown): string[] {
  return strings(at(payload, 'repository', 'full_name'));
}

function labelsOf(subject: unknown): string[] {
  return pluck(at(subject, 'labels'), 'name');
}

function authorOf(subject: unknown): string[] {
  return strings(at(subject, 'user', 'login'));
}

function assigneesOf(subject: unknown): string[] {
  return pluck(at(subject, 'assignees'), 'login');
}

/** The issue or PR body, used to build the `keywords` field. */
function subjectOf(payload: unknown): unknown {
  return at(payload, 'pull_request') ?? at(payload, 'issue');
}

/** Title and body text, which is what the schema's `keywords` filter matches. */
function keywordsOf(payload: unknown): string[] {
  const subject = subjectOf(payload);
  const title = str(at(subject, 'title'));
  const body = str(at(subject, 'body'));
  return [title, body].filter((value): value is string => value !== undefined);
}

function pathsOf(payload: unknown): string[] {
  const paths: string[] = [];
  for (const commit of Array.isArray(at(payload, 'commits')) ? (at(payload, 'commits') as unknown[]) : []) {
    if (!isRecord(commit)) continue;
    for (const key of ['added', 'modified', 'removed']) {
      paths.push(...strings(commit[key]));
    }
  }
  return paths;
}

/** @openhands mentions, used for the `mentioned` field. */
function mentionedInText(body: string | undefined): string[] {
  if (body === undefined) return [];
  return (body.match(/@([A-Za-z0-9-]+)/g) ?? []).map((handle) => handle.slice(1));
}

/** @openhands mentions, used for the `mentioned` field. */
function mentionedOf(payload: unknown): string[] {
  return mentionedInText(str(at(subjectOf(payload), 'body')));
}

function issueFields(payload: unknown): Fields {
  const issue = at(payload, 'issue');
  // An unrecognized payload yields no fields; the default bot policy must not
  // make an empty payload look recognized.
  if (!isRecord(issue)) return {};
  return compact({
    repos: reposOf(payload),
    labels: labelsOf(issue),
    authors: authorOf(issue),
    assignees: assigneesOf(issue),
    keywords: keywordsOf(payload),
    skip_bots: DEFAULT_SKIP_BOTS,
  });
}

function pullRequestFields(payload: unknown): Fields {
  const pr = at(payload, 'pull_request');
  if (!isRecord(pr)) return {};
  return compact({
    skip_bots: DEFAULT_SKIP_BOTS,
    repos: reposOf(payload),
    labels: labelsOf(pr),
    authors: authorOf(pr),
    assignees: assigneesOf(pr),
    keywords: keywordsOf(payload),
    pr_numbers: numberList(at(pr, 'number')),
    branches: strings(at(pr, 'head', 'ref')),
    base_branches: strings(at(pr, 'base', 'ref')),
    paths: pathsOf(payload),
  });
}

/** A review names its state and its reviewer, and mentions in its body. */
function reviewFields(payload: unknown): Fields {
  const review = at(payload, 'review');
  if (!isRecord(review)) return {};
  const pr = at(payload, 'pull_request');
  return compact({
    skip_bots: DEFAULT_SKIP_BOTS,
    repos: reposOf(payload),
    authors: authorOf(pr),
    labels: labelsOf(pr),
    review_states: strings(at(review, 'state')),
    reviewers: strings(at(review, 'user', 'login')),
    mentioned: mentionedInText(str(at(review, 'body'))),
    keywords: [str(at(pr, 'title')), str(at(review, 'body'))].filter(
      (value): value is string => value !== undefined,
    ),
  });
}

/** A review request names the reviewers and teams asked to look. */
function reviewRequestedFields(payload: unknown): Fields {
  return compact({
    skip_bots: DEFAULT_SKIP_BOTS,
    repos: reposOf(payload),
    authors: authorOf(at(payload, 'pull_request')),
    reviewers: pluck(at(payload, 'requested_reviewers'), 'login'),
    reviewer_teams: pluck(at(payload, 'requested_teams'), 'slug'),
  });
}

function numberList(value: unknown): number[] {
  const raw = Array.isArray(value) ? value : [value];
  return raw.filter((item): item is number => typeof item === 'number');
}


/** `mentioned` is declared only on the mention events, so add it only there. */
function withMentioned(event: string, fields: Fields, payload: unknown): Fields {
  if (event !== 'issue_mentioned' && event !== 'pull_request_mentioned') return fields;
  return compact({ ...fields, mentioned: mentionedOf(payload) });
}

export function normalizeGithub(event: string, payload: unknown): Fields {
  if (event.startsWith('issue_')) {
    return withMentioned(event, issueFields(payload), payload);
  }

  if (event === 'pull_request_review_submitted') {
    return reviewFields(payload);
  }

  if (event === 'pull_request_review_requested') {
    return reviewRequestedFields(payload);
  }

  if (event.startsWith('pull_request_')) {
    return withMentioned(event, pullRequestFields(payload), payload);
  }

  switch (event) {
    case 'push': {
      return compact({
        skip_bots: DEFAULT_SKIP_BOTS,
        repos: reposOf(payload),
        branches: strings(branchFromRef(at(payload, 'ref'))),
        paths: pathsOf(payload),
      });
    }
    case 'workflow_run_completed': {
      const run = at(payload, 'workflow_run');
      return compact({
        repos: reposOf(payload),
        workflows: strings(at(run, 'name')),
        branches: strings(at(run, 'head_branch')),
        conclusions: strings(at(run, 'conclusion')),
      });
    }
    case 'check_suite_completed': {
      const suite = at(payload, 'check_suite');
      return compact({
        repos: reposOf(payload),
        conclusions: strings(at(suite, 'conclusion')),
        branches: strings(at(suite, 'head_branch')),
      });
    }
    case 'commit_status': {
      return compact({
        repos: reposOf(payload),
        states: strings(at(payload, 'state')),
        contexts: strings(at(payload, 'context')),
      });
    }
    default:
      return {};
  }
}

/** Exported for the `mentioned` field, which only some events carry. */
export { mentionedOf };
