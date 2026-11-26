import {
  at,
  branchFromRef,
  compact,
  type Fields,
  isRecord,
  keywordsFrom,
  list,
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

/** Title and body text, split into words so `keywords` matches any of them. */
function keywordsOf(payload: unknown): string[] {
  const subject = subjectOf(payload);
  return keywordsFrom(str(at(subject, 'title')), str(at(subject, 'body')));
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

/** Reads one nested key across a list, e.g. `pull_requests[].user.login`. */
function nested(value: unknown, ...path: string[]): string[] {
  return strings(
    list(value).map((item) => path.reduce<unknown>((node, key) => at(node, key), item)),
  );
}

/** @openhands mentions, used for the `mentioned` field. */
function mentionedInText(body: string | undefined): string[] {
  if (body === undefined) return [];
  // A leading boundary keeps `foo@bar.com` from reading as a mention of `bar`.
  return (body.match(/(?:^|[^A-Za-z0-9])@([A-Za-z0-9-]+)/g) ?? []).map((match) =>
    match.slice(match.indexOf('@') + 1),
  );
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
  // An `issue_comment` on a pull request carries the PR under `issue`, not
  // `pull_request`; without this fallback the PR fields (repos, labels,
  // skip_bots) were absent and those filters could never match.
  const pr = at(payload, 'pull_request') ?? at(payload, 'issue');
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
    keywords: keywordsFrom(str(at(pr, 'title')), str(at(review, 'body'))),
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

/**
 * A comment's author, body, and mentions are what the `*_commented` and
 * `*_mentioned` events filter on. Reading the parent issue instead would make
 * `mentioned` name whoever the issue body mentions, never the comment that
 * actually fired the event.
 */
function commentFields(payload: unknown, parent: (payload: unknown) => Fields): Fields {
  const comment = at(payload, 'comment');
  if (!isRecord(comment)) return parent(payload);
  const body = str(at(comment, 'body'));
  return compact({
    ...parent(payload),
    authors: authorOf(comment),
    keywords: keywordsFrom(body),
    mentioned: mentionedInText(body),
  });
}

export function normalizeGithub(event: string, payload: unknown): Fields {
  if (event === 'issue_commented' || event === 'issue_mentioned') {
    return commentFields(payload, issueFields);
  }

  if (event === 'pull_request_commented' || event === 'pull_request_mentioned') {
    return commentFields(payload, pullRequestFields);
  }

  if (event.startsWith('issue_')) {
    return issueFields(payload);
  }

  if (event === 'pull_request_review_submitted') {
    return reviewFields(payload);
  }

  if (event === 'pull_request_review_requested') {
    return reviewRequestedFields(payload);
  }

  if (event.startsWith('pull_request_')) {
    return pullRequestFields(payload);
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
        // A run carries `actor`/`triggering_actor`, not `user`; its
        // `pull_requests` entries are references with no labels, so labels come
        // from the PR objects GitHub embeds when it has them.
        authors: strings(at(run, 'actor', 'login')) ?? authorOf(run),
        labels: nested(at(run, 'pull_requests'), 'labels', 'name'),
      });
    }
    case 'check_suite_completed': {
      const suite = at(payload, 'check_suite');
      const pr = at(suite, 'pull_requests');
      return compact({
        repos: reposOf(payload),
        conclusions: strings(at(suite, 'conclusion')),
        branches: strings(at(suite, 'head_branch')),
        // The suite's `pull_requests` entries are references with no `user` or
        // `labels`, so an author is only available from the head commit's
        // sender. Labels are not carried at all, and emitting a wrong path
        // would make those filters look matchable when they never are.
        authors: strings(at(suite, 'head_commit', 'author', 'name')),
        labels: nested(pr, 'labels', 'name'),
      });
    }
    // Both rerequest events declare `repos`, so an empty object would make
    // every `repos` filter on them unmatchable.
    case 'check_suite_rerequested': {
      return compact({ repos: reposOf(payload), skip_bots: DEFAULT_SKIP_BOTS });
    }
    case 'check_run_rerequested': {
      return compact({ repos: reposOf(payload), skip_bots: DEFAULT_SKIP_BOTS });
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
