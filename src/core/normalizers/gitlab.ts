import { at, branchFromRef, compact, type Fields, strings } from './shared';

/**
 * GitLab. Keys: repos, branches, base_branches, actions, mentioned.
 *
 * A push carries its branch as a top-level `ref`; a merge request carries it on
 * `object_attributes`. Reading only the latter left every push filter unmatched.
 */
export function normalizeGitlab(event: string, payload: unknown): Fields {
  const attrs = at(payload, 'object_attributes');
  const repo = strings(at(payload, 'project', 'path_with_namespace'));

  if (event === 'push') {
    return compact({
      repos: repo,
      branches: strings(branchFromRef(at(payload, 'ref'))),
    });
  }

  if (event === 'merge_request') {
    return compact({
      repos: repo,
      branches: strings(at(attrs, 'source_branch')),
      base_branches: strings(at(attrs, 'target_branch')),
      actions: strings(at(attrs, 'action')),
    });
  }

  // bot_mentioned: the note names who it mentions.
  const note = at(attrs, 'note');
  const handles = typeof note === 'string' ? (note.match(/@([A-Za-z0-9_.-]+)/g) ?? []) : [];
  return compact({
    repos: repo,
    mentioned: handles.map((handle) => handle.slice(1)),
  });
}
