import { at, compact, type Fields, strings } from './shared';

/** GitLab. Keys: repos, branches, base_branches, actions, mentioned. */
export function normalizeGitlab(event: string, payload: unknown): Fields {
  const attrs = at(payload, 'object_attributes');

  return compact({
    repos: strings(at(payload, 'project', 'path_with_namespace')),
    branches: strings(at(attrs, 'source_branch')),
    base_branches: strings(at(attrs, 'target_branch')),
    actions: strings(at(attrs, 'action')),
  });
}
