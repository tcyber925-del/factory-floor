import { at, branchFromRef, compact, type Fields, strings } from './shared';

function repoName(payload: unknown): string[] {
  const name = strings(at(payload, 'resource', 'repository', 'name'));
  const project = strings(at(payload, 'resource', 'repository', 'project', 'name'));
  if (name.length === 0) return [];
  return [project[0] === undefined ? name[0]! : `${project[0]}/${name[0]}`];
}

/** Azure DevOps. Keys: repos, source_repos, base_branches, branches. */
export function normalizeAzureDevops(event: string, payload: unknown): Fields {
  const resource = at(payload, 'resource');
  const repo = repoName(payload);

  if (event.startsWith('pull_request_')) {
    return compact({
      repos: repo,
      source_repos: repo,
      branches: strings(branchFromRef(at(resource, 'sourceRefName'))),
      base_branches: strings(branchFromRef(at(resource, 'targetRefName'))),
    });
  }

  return compact({ repos: repo });
}
