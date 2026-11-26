import { at, compact, type Fields, keywordsFrom, str, strings } from './shared';

/**
 * Jira. The schema narrows keys per event: issue_created/issue_labeled carry
 * labels and project_keys; status_changed adds status_ids; the mention events
 * add keywords.
 */
export function normalizeJira(event: string, payload: unknown): Fields {
  const fields = at(payload, 'issue', 'fields');

  const base = compact({
    project_keys: strings(at(fields, 'project', 'key')),
    labels: strings(at(fields, 'labels')),
  });

  switch (event) {
    case 'status_changed': {
      return compact({ ...base, status_ids: strings(at(fields, 'status', 'id')) });
    }
    case 'app_mentioned': {
      // The comment that fired the event carries the text, not the issue
      // summary; reading the summary would filter on words the caller never
      // wrote in the reply.
      return compact({ ...base, keywords: keywordsFrom(str(at(payload, 'comment', 'body'))) });
    }
    case 'agent_session_created': {
      return compact({ ...base, keywords: keywordsFrom(str(at(fields, 'summary'))) });
    }
    default:
      return base;
  }
}
