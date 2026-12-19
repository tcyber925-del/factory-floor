import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { createWorkItem } from '../../src/core/work-items';
import { newId, uuid } from '../../src/core/ids';
import {
  getPr,
  openLocalPr,
  openPr,
  publishForgePr,
  refreshForgeChecks,
  updatePrStatus,
} from '../../src/core/pull-requests';
import {
  fetchForgeChecks,
  fetchForgePr,
  forgePrEnabled,
  graphqlEndpoint,
  markForgePrReady,
  openForgePr,
} from '../../src/core/live/forge';
import { pushBranch } from '../../src/core/git';
import { auditLog, pullRequests } from '../../src/db/schema';
import { EventBus } from '../../src/server/events';

const START = '2026-01-01T00:00:00.000Z';
const GITHUB_CLONE = 'https://github.com/acme/payments.git';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

const dirs: string[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** A bare repository to stand in for the forge's remote. */
function bareRemote(): string {
  const path = join(tempDir('wf-forge-remote-'), 'remote.git');
  git(tempDir('wf-forge-init-'), ['init', '--bare', path]);
  return path;
}

/** A working clone with `feature` ahead of `main`. */
function sourceRepo(): { path: string; branch: string } {
  const path = tempDir('wf-forge-source-');
  git(path, ['init', '--initial-branch', 'main']);
  git(path, ['config', 'user.name', 'Test']);
  git(path, ['config', 'user.email', 'test@example.invalid']);
  writeFileSync(join(path, 'README.md'), '# payments\n');
  git(path, ['add', '-A']);
  git(path, ['commit', '-m', 'chore: init']);
  git(path, ['checkout', '-b', 'feature']);
  writeFileSync(join(path, 'change.txt'), 'refund\n');
  git(path, ['add', '-A']);
  git(path, ['commit', '-m', 'feat: refund']);
  git(path, ['checkout', 'main']);
  return { path, branch: 'feature' };
}

/** Rewrites the GitHub clone URL to a local bare repo so pushes stay offline. */
function routeGithubTo(sourcePath: string, target: string): void {
  git(sourcePath, ['config', `url.file://${target}.insteadOf`, GITHUB_CLONE]);
}

/** A fake `git` that records the push environment instead of touching a remote. */
function fakeGit(bin: string, log: string): void {
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh
if [ "$1" = "rev-parse" ] && [ "$2" = "--show-toplevel" ]; then
  pwd -P
  exit 0
fi
printf '%s\\n%s\\n%s\\n' "$1" "$GIT_CONFIG_KEY_0" "$GIT_CONFIG_VALUE_0" > "${log}"
exit 0
`,
    { mode: 0o755 },
  );
}

function fixture(cloneUrl: string | null) {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  sqlite.exec(`
    insert into teams (id,name,slug,created_at) values ('team_demo','Acme','acme','${START}');
    insert into users (id,name,email,password_hash,avatar_color,created_at)
      values ('usr_1','Ada','ada@acme.dev','x','#000','${START}');
    insert into factories (id,uid,team_id,name,alias,created_at,updated_at)
      values ('fac_1','factory-1','team_demo','Payments','payments','${START}','${START}');
  `);
  sqlite
    .prepare(
      `insert into repositories (id,factory_id,owner,name,code_forge,default_branch,clone_url,is_primary,created_at)
       values (?,?,?,?,?,?,?,?,?)`,
    )
    .run('repo_1', 'fac_1', 'acme', 'payments', 'GITHUB', 'main', cloneUrl, 1, START);
  const item = createWorkItem(db, {
    factoryId: 'fac_1',
    requesterUserId: 'usr_1',
    title: 'Ship it',
    prompt: 'Ship the thing',
  });
  return { sqlite, db, events: new EventBus(), item };
}

interface Recorded {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

interface StubServer {
  baseUrl: string;
  requests: Recorded[];
  close: () => Promise<void>;
}

async function stubServer(
  handler: (request: Recorded, response: ServerResponse) => void,
): Promise<StubServer> {
  const requests: Recorded[] = [];
  const server: Server = createServer((incoming, response) => {
    let body = '';
    incoming.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    incoming.on('end', () => {
      const record: Recorded = {
        method: incoming.method ?? 'GET',
        url: incoming.url ?? '/',
        headers: incoming.headers,
        body,
      };
      requests.push(record);
      handler(record, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

function forgeResponse(number: number): Response {
  return new Response(
    JSON.stringify({ number, html_url: `https://github.com/acme/payments/pull/${number}` }),
    { status: 201, headers: { 'content-type': 'application/json' } },
  );
}

function prInput(branch: string) {
  return {
    factoryId: 'fac_1',
    workItemId: 'wi',
    runId: null,
    repositoryId: 'repo_1',
    title: 'Add refunds',
    body: 'Refunds.',
    branch,
    baseBranch: 'main',
  };
}

describe('forge gate', () => {
  it('requires live mode, a token, a clone URL, and GitHub', () => {
    const base = {
      liveMode: true,
      token: 'ghp-test',
      cloneUrl: GITHUB_CLONE,
      codeForge: 'GITHUB',
    };
    expect(forgePrEnabled(base)).toBe(true);
    expect(forgePrEnabled({ ...base, liveMode: false })).toBe(false);
    expect(forgePrEnabled({ ...base, token: '' })).toBe(false);
    expect(forgePrEnabled({ ...base, token: undefined })).toBe(false);
    expect(forgePrEnabled({ ...base, cloneUrl: null })).toBe(false);
    expect(forgePrEnabled({ ...base, cloneUrl: '   ' })).toBe(false);
    expect(forgePrEnabled({ ...base, codeForge: 'GITLAB' })).toBe(false);
  });

  it('rejects a clone URL that is not https on github.com', () => {
    const base = {
      liveMode: true,
      token: 'ghp-test',
      cloneUrl: GITHUB_CLONE,
      codeForge: 'GITHUB',
    };
    expect(forgePrEnabled({ ...base, cloneUrl: 'http://github.com/acme/payments.git' })).toBe(false);
    expect(forgePrEnabled({ ...base, cloneUrl: 'https://gitlab.com/acme/payments.git' })).toBe(false);
    expect(
      forgePrEnabled({ ...base, cloneUrl: 'https://github.com.evil.test/acme/payments.git' }),
    ).toBe(false);
    expect(forgePrEnabled({ ...base, cloneUrl: 'https://gist.github.com/acme/payments.git' })).toBe(
      false,
    );
    expect(forgePrEnabled({ ...base, cloneUrl: '/tmp/remote.git' })).toBe(false);
    expect(forgePrEnabled({ ...base, cloneUrl: 'not a url' })).toBe(false);
    expect(
      forgePrEnabled({
        ...base,
        cloneUrl: 'https://user:pass@github.com/acme/payments.git',
      }),
    ).toBe(false);
    expect(
      forgePrEnabled({ ...base, cloneUrl: 'https://github.com/acme/payments.git?x=1' }),
    ).toBe(false);
    expect(
      forgePrEnabled({ ...base, cloneUrl: 'https://github.com/acme/payments.git#x' }),
    ).toBe(false);
  });
});

describe('openForgePr', () => {
  it('posts the pull request and returns the provider number and URL', async () => {
    const server = await stubServer((_request, response) => {
      response.writeHead(201, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ number: 7, html_url: 'https://github.com/acme/payments/pull/7' }));
    });
    try {
      const opened = await openForgePr({
        owner: 'acme',
        repo: 'payments',
        branch: 'factory/abc-refunds',
        baseBranch: 'main',
        title: 'Add refunds',
        body: 'Refunds.',
        draft: true,
        token: 'ghp-test',
        baseUrl: server.baseUrl,
      });

      expect(opened).toEqual({ number: 7, url: 'https://github.com/acme/payments/pull/7', draft: true });
      expect(server.requests).toHaveLength(1);
      const request = server.requests[0]!;
      expect(request.method).toBe('POST');
      expect(request.url).toBe('/repos/acme/payments/pulls');
      expect(request.headers.authorization).toBe('Bearer ghp-test');
      expect(JSON.parse(request.body)).toEqual({
        title: 'Add refunds',
        body: 'Refunds.',
        head: 'factory/abc-refunds',
        base: 'main',
        draft: true,
      });
    } finally {
      await server.close();
    }
  });

  it('surfaces the provider message without the token', async () => {
    const server = await stubServer((_request, response) => {
      response.writeHead(422, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          message: 'Validation Failed',
          errors: [{ message: 'token ghp-secret is not allowed' }],
        }),
      );
    });
    try {
      await expect(
        openForgePr({
          owner: 'acme',
          repo: 'payments',
          branch: 'feature',
          baseBranch: 'main',
          title: 'Add refunds',
          body: '',
          draft: true,
          token: 'ghp-secret',
          baseUrl: server.baseUrl,
        }),
      ).rejects.toThrow(/422.*Validation Failed/);
      await expect(
        openForgePr({
          owner: 'acme',
          repo: 'payments',
          branch: 'feature',
          baseBranch: 'main',
          title: 'Add refunds',
          body: '',
          draft: true,
          token: 'ghp-secret',
          baseUrl: server.baseUrl,
        }),
      ).rejects.not.toThrow(/ghp-secret/);
    } finally {
      await server.close();
    }
  });

  it('does not adopt a closed PR when no open candidate exists', async () => {
    const server = await stubServer((request, response) => {
      if (request.method === 'POST') {
        response.writeHead(422, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            message: 'Validation Failed',
            errors: [
              {
                resource: 'PullRequest',
                code: 'custom',
                field: 'head',
                message: 'A pull request already exists for acme:feature.',
              },
            ],
          }),
        );
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify([
          {
            number: 4,
            html_url: 'https://github.com/acme/payments/pull/4',
            state: 'closed',
            draft: false,
          },
        ]),
      );
    });
    try {
      await expect(
        openForgePr({
          owner: 'acme',
          repo: 'payments',
          branch: 'feature',
          baseBranch: 'main',
          title: 'Add refunds',
          body: '',
          draft: true,
          token: 'ghp-test',
          baseUrl: server.baseUrl,
        }),
      ).rejects.toThrow(/422.*Validation Failed/);
      expect(server.requests.map((request) => request.method)).toEqual(['POST', 'GET']);
    } finally {
      await server.close();
    }
  });

  it('skips a wrong-base 422 candidate and adopts the matching one', async () => {
    const server = await stubServer((request, response) => {
      if (request.method === 'POST') {
        response.writeHead(422, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            message: 'Validation Failed',
            errors: [
              {
                resource: 'PullRequest',
                code: 'custom',
                field: 'head',
                message: 'A pull request already exists for acme:feature.',
              },
            ],
          }),
        );
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify([
          {
            number: 4,
            html_url: 'https://github.com/acme/payments/pull/4',
            state: 'open',
            base: { ref: 'develop' },
            draft: true,
          },
          {
            number: 5,
            html_url: 'https://github.com/acme/payments/pull/5',
            state: 'open',
            base: { ref: 'main' },
            draft: true,
          },
        ]),
      );
    });
    try {
      const opened = await openForgePr({
        owner: 'acme',
        repo: 'payments',
        branch: 'feature',
        baseBranch: 'main',
        title: 'Add refunds',
        body: '',
        draft: true,
        token: 'ghp-test',
        baseUrl: server.baseUrl,
      });

      expect(opened).toEqual({
        number: 5,
        url: 'https://github.com/acme/payments/pull/5',
        draft: true,
        adopted: true,
      });
      expect(server.requests.map((request) => request.method)).toEqual(['POST', 'GET']);
    } finally {
      await server.close();
    }
  });

  it('adopts a 422 candidate with a different draft state and reports it', async () => {
    const server = await stubServer((request, response) => {
      if (request.method === 'POST') {
        response.writeHead(422, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            message: 'Validation Failed',
            errors: [
              {
                resource: 'PullRequest',
                code: 'custom',
                field: 'head',
                message: 'A pull request already exists for acme:feature.',
              },
            ],
          }),
        );
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify([
          {
            number: 4,
            html_url: 'https://github.com/acme/payments/pull/4',
            state: 'open',
            base: { ref: 'main' },
            draft: false,
          },
        ]),
      );
    });
    try {
      const opened = await openForgePr({
        owner: 'acme',
        repo: 'payments',
        branch: 'feature',
        baseBranch: 'main',
        title: 'Add refunds',
        body: '',
        draft: true,
        token: 'ghp-test',
        baseUrl: server.baseUrl,
      });

      expect(opened).toEqual({
        number: 4,
        url: 'https://github.com/acme/payments/pull/4',
        draft: false,
        adopted: true,
      });
    } finally {
      await server.close();
    }
  });

  it('rejects a 2xx body that is not a pull request object', async () => {
    const server = await stubServer((_request, response) => {
      response.writeHead(201, { 'content-type': 'application/json' });
      response.end('null');
    });
    try {
      await expect(
        openForgePr({
          owner: 'acme',
          repo: 'payments',
          branch: 'feature',
          baseBranch: 'main',
          title: 'Add refunds',
          body: '',
          draft: true,
          token: 'ghp-test',
          baseUrl: server.baseUrl,
        }),
      ).rejects.toThrow(/unexpected pull request payload/);
    } finally {
      await server.close();
    }
  });
});

describe('markForgePrReady', () => {
  function graphqlReply(body: unknown, status = 200): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify(body), {
            status,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
  }

  it('resolves the GraphQL endpoint for github.com and an Enterprise REST root', () => {
    expect(graphqlEndpoint('https://github.com')).toBe('https://github.com/graphql');
    expect(graphqlEndpoint('https://github.com/')).toBe('https://github.com/graphql');
    expect(graphqlEndpoint('https://ghe.example.com/api/v3')).toBe(
      'https://ghe.example.com/api/graphql',
    );
    expect(graphqlEndpoint('https://ghe.example.com/api/v3/')).toBe(
      'https://ghe.example.com/api/graphql',
    );
  });

  it('posts the ready mutation to an Enterprise GraphQL root', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return new Response(
          JSON.stringify({
            data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    await markForgePrReady({
      number: 16,
      nodeId: 'PR_node16',
      token: 'ghp-test',
      baseUrl: 'https://ghe.example.com/api/v3',
    });

    expect(urls).toEqual(['https://ghe.example.com/api/graphql']);
  });

  it('rejects a 200 response that carries GraphQL errors', async () => {
    graphqlReply({ errors: [{ message: 'boom' }], data: null });

    await expect(
      markForgePrReady({ number: 16, nodeId: 'PR_node16', token: 'ghp-test' }),
    ).rejects.toThrow('GitHub rejected marking pull request #16 ready');
  });

  it('rejects a 200 response that does not confirm isDraft false', async () => {
    graphqlReply({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: true } } } });

    await expect(
      markForgePrReady({ number: 16, nodeId: 'PR_node16', token: 'ghp-test' }),
    ).rejects.toThrow('did not confirm pull request #16 as ready');
  });
});

describe('fetchForgeChecks', () => {
  it('resolves the head SHA and normalizes each check run', async () => {
    const server = await stubServer((request, response) => {
      if (request.url === '/repos/acme/payments/pulls/7') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ number: 7, head: { sha: 'abc123' } }));
        return;
      }
      if (request.url === '/repos/acme/payments/commits/abc123/check-runs?per_page=100') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            check_runs: [
              {
                name: 'build',
                status: 'completed',
                conclusion: 'success',
                details_url: 'https://ci.example/build',
              },
              { name: 'lint', status: 'in_progress', conclusion: null, details_url: null },
              { name: 'unit', status: 'completed', conclusion: 'failure' },
            ],
          }),
        );
        return;
      }
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ message: 'Not Found' }));
    });
    try {
      const checks = await fetchForgeChecks({
        owner: 'acme',
        repo: 'payments',
        number: 7,
        token: 'ghp-test',
        baseUrl: server.baseUrl,
      });

      expect(checks).toEqual([
        {
          name: 'github:build',
          status: 'completed',
          conclusion: 'success',
          detailsUrl: 'https://ci.example/build',
        },
        { name: 'github:lint', status: 'in_progress', conclusion: null, detailsUrl: null },
        { name: 'github:unit', status: 'completed', conclusion: 'failure', detailsUrl: null },
      ]);
      expect(server.requests.map((request) => request.url)).toEqual([
        '/repos/acme/payments/pulls/7',
        '/repos/acme/payments/commits/abc123/check-runs?per_page=100',
      ]);
      for (const request of server.requests) {
        expect(request.method).toBe('GET');
        expect(request.headers.authorization).toBe('Bearer ghp-test');
        expect(request.headers.accept).toBe('application/vnd.github+json');
        expect(request.headers['x-github-api-version']).toBe('2022-11-28');
        expect(request.headers['user-agent']).toBe('factory-floor');
      }
    } finally {
      await server.close();
    }
  });

  it('fails a non-2xx check runs response with a redacted 502', async () => {
    const server = await stubServer((request, response) => {
      if (request.url === '/repos/acme/payments/pulls/7') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ head: { sha: 'abc123' } }));
        return;
      }
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ message: 'token ghp-secret failed' }));
    });
    try {
      await expect(
        fetchForgeChecks({
          owner: 'acme',
          repo: 'payments',
          number: 7,
          token: 'ghp-secret',
          baseUrl: server.baseUrl,
        }),
      ).rejects.toMatchObject({ statusCode: 502 });
      await expect(
        fetchForgeChecks({
          owner: 'acme',
          repo: 'payments',
          number: 7,
          token: 'ghp-secret',
          baseUrl: server.baseUrl,
        }),
      ).rejects.not.toThrow(/ghp-secret/);
    } finally {
      await server.close();
    }
  });

  it('rejects a payload without a check_runs array', async () => {
    const server = await stubServer((request, response) => {
      if (request.url === '/repos/acme/payments/pulls/7') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ head: { sha: 'abc123' } }));
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ total_count: 0 }));
    });
    try {
      await expect(
        fetchForgeChecks({
          owner: 'acme',
          repo: 'payments',
          number: 7,
          token: 'ghp-test',
          baseUrl: server.baseUrl,
        }),
      ).rejects.toMatchObject({ statusCode: 502 });
    } finally {
      await server.close();
    }
  });
});

describe('refreshForgeChecks', () => {
  function localPr(
    db: ReturnType<typeof fixture>['db'],
    events: EventBus,
    itemId: string,
    url = 'https://github.com/acme/payments/pull/42',
  ) {
    const pr = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: itemId,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
      url,
      number: 42,
      draft: false,
    });
    db.update(pullRequests)
      .set({
        checks: JSON.stringify([
          { name: 'forge', status: 'success', summary: 'opened #42' },
          { name: 'github:stale', status: 'completed', conclusion: 'failure' },
          { name: 'local-lint', status: 'success' },
        ]),
      })
      .where(eq(pullRequests.id, pr.id))
      .run();
    return getPr(db, pr.id)!;
  }

  async function checkServer(): Promise<StubServer> {
    return stubServer((request, response) => {
      if (request.url === '/repos/acme/payments/pulls/42') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ head: { sha: 'abc123' } }));
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          check_runs: [
            { name: 'build', status: 'completed', conclusion: 'success', details_url: 'u' },
          ],
        }),
      );
    });
  }

  it('replaces github entries and preserves local ones', async () => {
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const pr = localPr(db, events, item.id);
    const server = await checkServer();
    try {
      const updated = await refreshForgeChecks(db, events, pr, {
        liveMode: true,
        githubToken: 'ghp-test',
        baseUrl: server.baseUrl,
      });

      expect(updated.checks).toEqual([
        { name: 'forge', status: 'success', summary: 'opened #42' },
        { name: 'local-lint', status: 'success' },
        {
          name: 'github:build',
          status: 'completed',
          conclusion: 'success',
          detailsUrl: 'u',
        },
      ]);
      const audit = db
        .select()
        .from(auditLog)
        .all()
        .filter((row) => row.action === 'pull_request.checks_refreshed');
      expect(audit).toHaveLength(1);
      expect(JSON.parse(audit[0]!.detail!)).toMatchObject({ number: 42, checks: 1 });
      expect(audit[0]!.subjectId).toBe(pr.id);
    } finally {
      await server.close();
      sqlite.close();
    }
  });

  it('accepts a pull request URL with a suffix', async () => {
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const pr = localPr(
      db,
      events,
      item.id,
      'https://github.com/acme/payments/pull/42/files?diff=split',
    );
    const server = await checkServer();
    try {
      const updated = await refreshForgeChecks(db, events, pr, {
        liveMode: true,
        githubToken: 'ghp-test',
        baseUrl: server.baseUrl,
      });
      expect(updated.checks).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'github:build' })]),
      );
    } finally {
      await server.close();
      sqlite.close();
    }
  });

  it('does not refresh checks from a pull request URL on another host', async () => {
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const pr = localPr(db, events, item.id, 'https://evil.example/acme/payments/pull/42');
    try {
      await expect(
        refreshForgeChecks(db, events, pr, {
          liveMode: true,
          githubToken: 'ghp-test',
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
    } finally {
      sqlite.close();
    }
  });

  it('does not read a pull request number from a query string', async () => {
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const pr = localPr(
      db,
      events,
      item.id,
      'https://github.com/acme/payments/issues?q=/pull/42',
    );
    try {
      await expect(
        refreshForgeChecks(db, events, pr, {
          liveMode: true,
          githubToken: 'ghp-test',
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
    } finally {
      sqlite.close();
    }
  });

  it('does not make a request when forge is disabled', async () => {
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const pr = localPr(db, events, item.id);
    const fetchStub = vi.fn();
    vi.stubGlobal('fetch', fetchStub);
    try {
      await expect(
        refreshForgeChecks(db, events, pr, { liveMode: false }),
      ).rejects.toMatchObject({ statusCode: 409 });
      expect(fetchStub).not.toHaveBeenCalled();
      const row = db.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get()!;
      expect(JSON.parse(row.checks)).toEqual(JSON.parse(JSON.stringify(pr.checks)));
    } finally {
      sqlite.close();
    }
  });

  it('leaves the row unchanged when the provider fails', async () => {
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const pr = localPr(db, events, item.id);
    const server = await stubServer((_request, response) => {
      response.writeHead(502, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ message: 'Bad Gateway' }));
    });
    try {
      await expect(
        refreshForgeChecks(db, events, pr, {
          liveMode: true,
          githubToken: 'ghp-test',
          baseUrl: server.baseUrl,
        }),
      ).rejects.toMatchObject({ statusCode: 502 });
      const row = db.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get()!;
      expect(JSON.parse(row.checks)).toEqual(JSON.parse(JSON.stringify(pr.checks)));
      const audit = db
        .select()
        .from(auditLog)
        .all()
        .filter((row) => row.action === 'pull_request.checks_refreshed');
      expect(audit).toHaveLength(0);
    } finally {
      await server.close();
      sqlite.close();
    }
  });
});

describe('pushBranch', () => {
  it('pushes the branch to the remote', async () => {
    const remote = bareRemote();
    const source = sourceRepo();
    routeGithubTo(source.path, remote);

    await pushBranch(source.path, source.branch, { remoteUrl: GITHUB_CLONE, token: 'ghp-test' });

    expect(git(remote, ['rev-parse', '--verify', 'refs/heads/feature']).trim()).toHaveLength(40);
  });

  it('throws a diagnosable error when the push fails', async () => {
    const source = sourceRepo();
    const missing = join(tempDir('wf-forge-missing-'), 'gone.git');
    routeGithubTo(source.path, missing);

    await expect(
      pushBranch(source.path, source.branch, { remoteUrl: GITHUB_CLONE, token: 'ghp-test' }),
    ).rejects.toThrow(/git push of feature failed/);
  });

  it('refuses a token push to a non-GitHub or non-HTTPS remote', async () => {
    const bin = tempDir('wf-forge-bin-');
    const log = join(tempDir('wf-forge-log-'), 'push.log');
    fakeGit(bin, log);
    const source = sourceRepo();
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath ?? ''}`;
    try {
      await expect(
        pushBranch(source.path, 'feature', {
          remoteUrl: 'http://github.com/acme/payments.git',
          token: 'ghp-test',
        }),
      ).rejects.toThrow(/not https:\/\/github\.com/);
      await expect(
        pushBranch(source.path, 'feature', {
          remoteUrl: 'https://gitlab.com/acme/payments.git',
          token: 'ghp-test',
        }),
      ).rejects.not.toThrow(/ghp-test/);
    } finally {
      process.env.PATH = oldPath;
    }
    // The rejection happens before `git push` runs, so no header is sent.
    expect(existsSync(log)).toBe(false);
  });

  it('scopes the token header to github.com', async () => {
    const bin = tempDir('wf-forge-bin-');
    const log = join(tempDir('wf-forge-log-'), 'push.log');
    fakeGit(bin, log);
    const source = sourceRepo();
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath ?? ''}`;
    try {
      await pushBranch(source.path, 'feature', { remoteUrl: GITHUB_CLONE, token: 'ghp-test' });
    } finally {
      process.env.PATH = oldPath;
    }

    const [command, key, value] = readFileSync(log, 'utf8').split('\n');
    expect(command).toBe('push');
    expect(key).toBe('http.https://github.com/.extraHeader');
    expect(value).toMatch(/^Authorization: Basic /);
    expect(value).not.toContain('ghp-test');
  });
});

describe('openPr', () => {
  it('leaves local numbering and the audit row unchanged when live mode is off', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    const fetchStub = vi.fn(async () => forgeResponse(7));
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const pr = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      { liveMode: false, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(pr.number).toBe(1);
    expect(pr.url).toBeNull();
    expect(pr.status).toBe('DRAFT');
    expect(fetchStub).not.toHaveBeenCalled();
    expect(() => git(remote, ['rev-parse', '--verify', 'refs/heads/feature'])).toThrow();
    const actions = db.select().from(auditLog).all().map((row) => row.action);
    expect(actions).toContain('pull_request.opened');
    expect(actions.some((action) => action.startsWith('pull_request.forge_'))).toBe(false);
    sqlite.close();
  });

  it('adopts a PR the live harness already opened without pushing or creating another', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/pulls/16')) {
        return new Response(
          JSON.stringify({
            number: 16,
            html_url: 'https://github.com/acme/payments/pull/16',
            state: 'open',
            base: { ref: 'main' },
            draft: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return forgeResponse(7);
    });
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const pr = await openPr(
      db,
      events,
      {
        ...prInput(source.branch),
        workItemId: item.id,
        url: 'https://github.com/acme/payments/pull/16',
        number: 16,
        draft: false,
      },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(pr.status).toBe('OPEN');
    expect(pr.url).toBe('https://github.com/acme/payments/pull/16');
    expect(pr.number).toBe(16);
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(() => git(remote, ['rev-parse', '--verify', 'refs/heads/feature'])).toThrow();
    sqlite.close();
  });

  it('stamps first_review_at when a 422 adoption takes a DRAFT row to OPEN', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const fetchStub = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: 'Validation Failed',
            errors: [
              {
                resource: 'PullRequest',
                code: 'custom',
                field: 'head',
                message: 'A pull request already exists for acme:feature.',
              },
            ],
          }),
          { status: 422, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              number: 9,
              html_url: 'https://github.com/acme/payments/pull/9',
              state: 'open',
              base: { ref: 'main' },
              draft: false,
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const pr = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(pr.status).toBe('OPEN');
    expect(pr.number).toBe(9);
    expect(pr.firstReviewAt).not.toBeNull();
    expect(Number.isNaN(Date.parse(pr.firstReviewAt!))).toBe(false);
    const row = db.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get()!;
    expect(row.firstReviewAt).toBe(pr.firstReviewAt);
    sqlite.close();
  });

  it('backfills first_review_at when re-verifying an OPEN row that lacks a stamp', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/pulls/16')) {
        return new Response(
          JSON.stringify({
            number: 16,
            html_url: 'https://github.com/acme/payments/pull/16',
            state: 'open',
            base: { ref: 'main' },
            draft: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return forgeResponse(7);
    });
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const opened = openLocalPr(db, events, {
      ...prInput(source.branch),
      workItemId: item.id,
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
      draft: false,
    });
    db.update(pullRequests)
      .set({ firstReviewAt: null })
      .where(eq(pullRequests.id, opened.id))
      .run();

    const result = await publishForgePr(db, events, getPr(db, opened.id)!, {
      liveMode: true,
      githubToken: 'ghp-test',
      repoDir: source.path,
    });

    expect(result.pr.status).toBe('OPEN');
    expect(result.pr.firstReviewAt).not.toBeNull();
    sqlite.close();
  });

  it('preserves a legitimate first_review_at when a failed forge demotes an OPEN row', async () => {
    const source = sourceRepo();
    const missing = join(tempDir('wf-forge-missing-'), 'gone.git');
    routeGithubTo(source.path, missing);
    const fetchStub = vi.fn(async () => forgeResponse(7));
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const opened = openLocalPr(db, events, {
      ...prInput(source.branch),
      workItemId: item.id,
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
      draft: false,
    });
    expect(opened.firstReviewAt).not.toBeNull();
    const stamp = opened.firstReviewAt;
    db.update(pullRequests)
      .set({ url: null, firstReviewProvisional: false })
      .where(eq(pullRequests.id, opened.id))
      .run();

    const result = await publishForgePr(db, events, getPr(db, opened.id)!, {
      liveMode: true,
      githubToken: 'ghp-test',
      repoDir: source.path,
    });

    expect(result.pr.status).toBe('DRAFT');
    expect(result.pr.firstReviewAt).toBe(stamp);
    sqlite.close();
  });

  it('does not re-mark a preserved stamp provisional when the draft is reused', async () => {
    const source = sourceRepo();
    const missing = join(tempDir('wf-forge-missing-'), 'gone.git');
    routeGithubTo(source.path, missing);
    vi.stubGlobal('fetch', vi.fn(async () => forgeResponse(7)));
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const opened = openLocalPr(db, events, {
      ...prInput(source.branch),
      workItemId: item.id,
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
      draft: false,
    });
    const stamp = opened.firstReviewAt;
    db.update(pullRequests)
      .set({ url: null, firstReviewProvisional: false })
      .where(eq(pullRequests.id, opened.id))
      .run();

    const first = await publishForgePr(db, events, getPr(db, opened.id)!, {
      liveMode: true,
      githubToken: 'ghp-test',
      repoDir: source.path,
    });
    expect(first.pr.status).toBe('DRAFT');
    expect(first.pr.firstReviewAt).toBe(stamp);

    const second = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(second.status).toBe('DRAFT');
    expect(second.firstReviewAt).toBe(stamp);
    const row = db.select().from(pullRequests).where(eq(pullRequests.id, opened.id)).get()!;
    expect(row.firstReviewProvisional).toBe(false);
    sqlite.close();
  });

  it('keeps provider checks when re-adopting the same PR URL', () => {
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const input = {
      ...prInput('factory/refunds'),
      workItemId: item.id,
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
      draft: false,
    };
    const first = openLocalPr(db, events, input);
    db.update(pullRequests)
      .set({
        checks: JSON.stringify([
          { name: 'github:keep', status: 'completed' },
          { name: 'forge', status: 'success', summary: 'adopted #16' },
        ]),
      })
      .where(eq(pullRequests.id, first.id))
      .run();

    const again = openLocalPr(db, events, input);

    expect(JSON.stringify(again.checks)).toContain('github:keep');
    expect(JSON.stringify(again.checks)).toContain('adopted #16');
    sqlite.close();
  });

  it('records a forge failure when the stored URL belongs to another repository', async () => {
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const draft = openLocalPr(db, events, { ...prInput('factory/refunds'), workItemId: item.id });
    db.update(pullRequests)
      .set({
        number: 16,
        url: 'https://github.com/other/repo/pull/16',
        status: 'OPEN',
      })
      .where(eq(pullRequests.id, draft.id))
      .run();

    const updated = await openPr(
      db,
      events,
      { ...prInput('factory/refunds'), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: null },
    );

    expect(updated.url).toBe('https://github.com/other/repo/pull/16');
    const failed = db
      .select()
      .from(auditLog)
      .all()
      .find((row) => row.action === 'pull_request.forge_failed');
    expect(failed).toBeDefined();
    sqlite.close();
  });

  it('records a forge failure and keeps the row DRAFT when the branch is missing', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const fetchStub = vi.fn(async () => forgeResponse(7));
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const pr = await openPr(
      db,
      events,
      { ...prInput('missing-branch'), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(pr.status).toBe('DRAFT');
    expect(pr.url).toBeNull();
    expect(fetchStub).not.toHaveBeenCalled();
    expect(JSON.stringify(pr.checks)).toContain('does not exist in the local checkout');
    expect(() => git(remote, ['rev-parse', '--verify', 'refs/heads/missing-branch'])).toThrow();
    const failure = db
      .select()
      .from(auditLog)
      .all()
      .find((row) => row.action === 'pull_request.forge_failed');
    expect(failure).toBeDefined();
    sqlite.close();
  });

  it('records a forge failure for an invalid branch name before it reaches git', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const fetchStub = vi.fn(async () => forgeResponse(7));
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const pr = await openPr(
      db,
      events,
      { ...prInput('bad..branch'), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(pr.status).toBe('DRAFT');
    expect(pr.url).toBeNull();
    expect(fetchStub).not.toHaveBeenCalled();
    expect(JSON.stringify(pr.checks)).toContain('not a safe local branch name');
    sqlite.close();
  });

  it('records a forge failure when the harness reports the base branch', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const fetchStub = vi.fn(async () => forgeResponse(7));
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const pr = await openPr(
      db,
      events,
      { ...prInput('main'), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(pr.status).toBe('DRAFT');
    expect(pr.url).toBeNull();
    expect(fetchStub).not.toHaveBeenCalled();
    expect(JSON.stringify(pr.checks)).toContain('is the base branch');
    sqlite.close();
  });

  it('returns a reused row to DRAFT and replaces the stale forge check when the forge fails', async () => {
    const source = sourceRepo();
    const missing = join(tempDir('wf-forge-missing-'), 'gone.git');
    routeGithubTo(source.path, missing);
    const fetchStub = vi.fn(async () => forgeResponse(7));
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const first = openLocalPr(db, events, { ...prInput(source.branch), workItemId: item.id });
    db.update(pullRequests)
      .set({
        checks: JSON.stringify([
          { name: 'forge', status: 'failure', summary: 'stale' },
          { name: 'ci', status: 'success', summary: 'ok' },
        ]),
      })
      .where(eq(pullRequests.id, first.id))
      .run();

    const pr = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(pr.status).toBe('DRAFT');
    expect(pr.url).toBeNull();
    expect(pr.firstReviewAt).toBeNull();
    expect(fetchStub).not.toHaveBeenCalled();
    const checks = pr.checks as Array<{ name: string; summary?: string }>;
    expect(checks.filter((check) => check.name === 'forge')).toHaveLength(1);
    expect(checks.find((check) => check.name === 'forge')?.summary).toContain('push failed');
    expect(checks.filter((check) => check.name === 'ci')).toHaveLength(1);
    const failures = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'pull_request.forge_failed');
    expect(failures).toHaveLength(1);
    sqlite.close();
  });

  it('stamps first_review_at when a reused DRAFT row enters OPEN locally', () => {
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const draft = openLocalPr(db, events, { ...prInput('factory/refunds'), workItemId: item.id });
    expect(draft.status).toBe('DRAFT');
    expect(draft.firstReviewAt).toBeNull();

    const reopened = openLocalPr(db, events, {
      ...prInput('factory/refunds'),
      workItemId: item.id,
    });

    expect(reopened.status).toBe('OPEN');
    expect(reopened.firstReviewAt).not.toBeNull();
    sqlite.close();
  });

  it('stamps first_review_at when a reused DRAFT row is published as a non-draft PR', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    vi.stubGlobal('fetch', vi.fn(async () => forgeResponse(7)));
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const draft = openLocalPr(db, events, { ...prInput(source.branch), workItemId: item.id });
    expect(draft.firstReviewAt).toBeNull();

    const pr = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(pr.status).toBe('OPEN');
    expect(pr.number).toBe(7);
    expect(pr.firstReviewAt).not.toBeNull();
    sqlite.close();
  });

  it('records a forge failure when the clone URL names a different repository', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    git(source.path, [
      'config',
      `url.file://${remote}.insteadOf`,
      'https://github.com/other/repo.git',
    ]);
    const fetchStub = vi.fn(async () => forgeResponse(7));
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture('https://github.com/other/repo.git');
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const pr = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(pr.status).toBe('DRAFT');
    expect(pr.url).toBeNull();
    expect(fetchStub).not.toHaveBeenCalled();
    expect(JSON.stringify(pr.checks)).toContain('does not match its owner and name');
    expect(() => git(remote, ['rev-parse', '--verify', 'refs/heads/feature'])).toThrow();
    sqlite.close();
  });

  it('pushes to the canonical github.com URL, not the raw clone URL', async () => {
    const source = sourceRepo();
    const canonical = bareRemote();
    const raw = bareRemote();
    routeGithubTo(source.path, canonical);
    git(source.path, [
      'config',
      `url.file://${raw}.insteadOf`,
      'https://github.com/Acme/Payments/',
    ]);
    vi.stubGlobal('fetch', vi.fn(async () => forgeResponse(7)));
    const { sqlite, db, events } = fixture('https://github.com/Acme/Payments/');
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const pr = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(pr.url).toBe('https://github.com/acme/payments/pull/7');
    expect(git(canonical, ['rev-parse', '--verify', 'refs/heads/feature']).trim()).toHaveLength(40);
    expect(() => git(raw, ['rev-parse', '--verify', 'refs/heads/feature'])).toThrow();
    sqlite.close();
  });

  it('clears the failed forge check after a successful retry', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    vi.stubGlobal('fetch', vi.fn(async () => forgeResponse(7)));
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const failed = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      {
        liveMode: true,
        githubToken: 'ghp-test',
        repoDir: join(tempDir('wf-forge-missing-'), 'gone'),
      },
    );
    expect(failed.status).toBe('DRAFT');
    expect(JSON.stringify(failed.checks)).toContain('push failed');

    const pr = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(pr.status).toBe('OPEN');
    expect(pr.number).toBe(7);
    expect(pr.url).toBe('https://github.com/acme/payments/pull/7');
    const checks = pr.checks as Array<{ name: string; status?: string }>;
    expect(
      checks.filter((check) => check.name === 'forge' && check.status === 'failure'),
    ).toHaveLength(0);
    expect(checks.filter((check) => check.name === 'forge')).toHaveLength(1);
    expect(checks.find((check) => check.name === 'forge')?.status).toBe('success');
    sqlite.close();
  });

  it('does not throw when recording the forge outcome fails', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    vi.stubGlobal('fetch', vi.fn(async () => forgeResponse(7)));
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const local = openLocalPr(db, events, { ...prInput(source.branch), workItemId: item.id });
    const transaction = vi.spyOn(db, 'transaction').mockImplementation(() => {
      throw new Error('audit unavailable');
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await publishForgePr(db, events, local, {
        liveMode: true,
        githubToken: 'ghp-test',
        repoDir: source.path,
      });

      expect(result.published).toBe(false);
      expect(result.pr.url).toBeNull();
      expect(consoleError).toHaveBeenCalled();
    } finally {
      transaction.mockRestore();
      consoleError.mockRestore();
    }
    const row = db.select().from(pullRequests).where(eq(pullRequests.id, local.id)).get()!;
    expect(row.status).toBe('DRAFT');
    expect(row.url).toBeNull();
    sqlite.close();
  });

  it('pushes before it opens the PR and records the forge number', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    let pushedBeforeFetch = false;
    let transactionOpenAtFetch: boolean | null = null;
    const fetchStub = vi.fn(async () => {
      pushedBeforeFetch =
        git(remote, ['rev-parse', '--verify', 'refs/heads/feature']).trim().length === 40;
      transactionOpenAtFetch = sqlite.inTransaction;
      return forgeResponse(7);
    });
    vi.stubGlobal('fetch', fetchStub);

    const pr = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(pushedBeforeFetch).toBe(true);
    expect(transactionOpenAtFetch).toBe(false);
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(pr.number).toBe(7);
    expect(pr.url).toBe('https://github.com/acme/payments/pull/7');
    expect(pr.status).toBe('DRAFT');

    const forgeAudit = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'pull_request.forge_opened');
    expect(forgeAudit).toHaveLength(1);
    expect(JSON.parse(forgeAudit[0]!.detail!)).toMatchObject({
      number: 7,
      forgeNumber: 7,
      url: 'https://github.com/acme/payments/pull/7',
    });
    sqlite.close();
  });

  it('bumps to the next free local number when the forge number collides', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    db.insert(pullRequests)
      .values({
        id: newId.pullRequest(),
        uid: uuid(),
        factoryId: 'fac_1',
        workItemId: item.id,
        runId: null,
        repositoryId: 'repo_1',
        number: 5,
        title: 'Existing',
        body: '',
        branch: 'factory/existing',
        baseBranch: 'main',
        status: 'OPEN',
        authorType: 'AGENT',
        createdAt: START,
      })
      .run();
    vi.stubGlobal('fetch', vi.fn(async () => forgeResponse(5)));

    const pr = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    // The provisional number is 6; the provider's 5 is already taken locally.
    expect(pr.number).toBe(6);
    expect(pr.url).toBe('https://github.com/acme/payments/pull/5');
    const forgeAudit = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'pull_request.forge_opened');
    expect(JSON.parse(forgeAudit[0]!.detail!)).toMatchObject({ number: 6, forgeNumber: 5 });
    sqlite.close();
  });

  it('keeps a benchmark trial local and never calls the forge', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    const fetchStub = vi.fn(async () => forgeResponse(7));
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Benchmark trial',
      prompt: 'Measure it',
      sourceRef: { benchmarkRunId: 'bm_test' },
    });

    const pr = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(fetchStub).not.toHaveBeenCalled();
    expect(pr.url).toBeNull();
    expect(pr.status).toBe('DRAFT');
    expect(() => git(remote, ['rev-parse', '--verify', 'refs/heads/feature'])).toThrow();
    const actions = db.select().from(auditLog).all().map((row) => row.action);
    expect(actions.some((action) => action.startsWith('pull_request.forge_'))).toBe(false);
    sqlite.close();
  });

  it('stops before the API call when the push fails and keeps the row DRAFT', async () => {
    const source = sourceRepo();
    const missing = join(tempDir('wf-forge-missing-'), 'gone.git');
    routeGithubTo(source.path, missing);
    const fetchStub = vi.fn(async () => forgeResponse(7));
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const pr = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(fetchStub).not.toHaveBeenCalled();
    expect(pr.status).toBe('DRAFT');
    expect(pr.number).toBe(1);
    expect(pr.url).toBeNull();
    expect(pr.checks).toEqual([
      expect.objectContaining({ name: 'forge', status: 'failure' }),
    ]);
    expect(JSON.stringify(pr.checks)).toContain('push failed');
    const failed = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'pull_request.forge_failed');
    expect(failed).toHaveLength(1);
    sqlite.close();
  });

  it('adopts the existing PR when GitHub reports it already exists', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const fetchStub = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: 'Validation Failed',
            errors: [
              {
                resource: 'PullRequest',
                code: 'custom',
                field: 'head',
                message: 'A pull request already exists for acme:feature.',
              },
            ],
          }),
          { status: 422, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            { number: 8, html_url: 'https://github.com/acme/payments/pull/8', state: 'closed' },
            {
              number: 9,
              html_url: 'https://github.com/acme/payments/pull/9',
              state: 'open',
              base: { ref: 'main' },
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const pr = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(fetchStub).toHaveBeenCalledTimes(2);
    const lookup = fetchStub.mock.calls[1]![0] as string;
    expect(lookup).toContain('/repos/acme/payments/pulls?');
    expect(lookup).toContain('head=acme%3Afeature');
    expect(lookup).toContain('state=all');
    expect(pr.number).toBe(9);
    expect(pr.url).toBe('https://github.com/acme/payments/pull/9');
    expect(pr.status).toBe('DRAFT');
    expect(JSON.stringify(pr.checks)).toContain('adopted #9');
    const forgeAudit = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'pull_request.forge_opened');
    expect(forgeAudit).toHaveLength(1);
    expect(JSON.parse(forgeAudit[0]!.detail!)).toMatchObject({
      number: 9,
      forgeNumber: 9,
      adopted: true,
    });
    sqlite.close();
  });

  it('reconciles a retry that adopts a draft PR back to DRAFT', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const failed = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      {
        liveMode: true,
        githubToken: 'ghp-test',
        repoDir: join(tempDir('wf-forge-missing-'), 'gone'),
      },
    );
    expect(failed.status).toBe('DRAFT');
    expect(failed.url).toBeNull();

    const fetchStub = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: 'Validation Failed',
            errors: [
              {
                resource: 'PullRequest',
                code: 'custom',
                field: 'head',
                message: 'A pull request already exists for acme:feature.',
              },
            ],
          }),
          { status: 422, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              number: 9,
              html_url: 'https://github.com/acme/payments/pull/9',
              state: 'open',
              base: { ref: 'main' },
              draft: true,
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    vi.stubGlobal('fetch', fetchStub);

    const pr = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    const post = fetchStub.mock.calls[0]![1] as { body?: string };
    expect(JSON.parse(post.body ?? '{}').draft).toBe(false);
    expect(pr.number).toBe(9);
    expect(pr.url).toBe('https://github.com/acme/payments/pull/9');
    expect(pr.status).toBe('DRAFT');
    const forgeAudit = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'pull_request.forge_opened');
    expect(JSON.parse(forgeAudit[0]!.detail!)).toMatchObject({
      from: 'OPEN',
      to: 'DRAFT',
      adopted: true,
    });
    sqlite.close();
  });

  it('records a provider failure without fabricating a number', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ message: 'Validation Failed' }), {
        status: 422,
        headers: { 'content-type': 'application/json' },
      })),
    );
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const pr = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(pr.status).toBe('DRAFT');
    expect(pr.number).toBe(1);
    expect(pr.url).toBeNull();
    expect(JSON.stringify(pr.checks)).toContain('Validation Failed');
    sqlite.close();
  });

  it('does not open a second PR for a row whose forge PR is still open', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/pulls/7')) {
        return new Response(
          JSON.stringify({
            number: 7,
            html_url: 'https://github.com/acme/payments/pull/7',
            state: 'open',
            base: { ref: 'main' },
            draft: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return forgeResponse(7);
    });
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const forge = { liveMode: true, githubToken: 'ghp-test', repoDir: source.path };

    const first = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      forge,
    );
    db.update(pullRequests)
      .set({ checks: JSON.stringify([{ name: 'forge', status: 'failure', summary: 'old' }]) })
      .where(eq(pullRequests.id, first.id))
      .run();
    const updated = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id, title: 'Add refunds (final)' },
      forge,
    );

    expect(fetchStub).toHaveBeenCalledTimes(2);
    expect(updated.url).toBe('https://github.com/acme/payments/pull/7');
    expect(updated.title).toBe('Add refunds (final)');
    expect(JSON.stringify(updated.checks)).not.toContain('"forge"');
    const cleared = db
      .select()
      .from(auditLog)
      .all()
      .find(
        (row) =>
          (row.action === 'pull_request.updated' || row.action === 'pull_request.status_changed') &&
          row.detail?.includes('forge link re-verified'),
      );
    expect(cleared).toBeDefined();
    sqlite.close();
  });

  it('reconciles a local DRAFT row with an open non-draft PR', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/pulls/7')) {
          return new Response(
            JSON.stringify({
              number: 7,
              html_url: 'https://github.com/acme/payments/pull/7',
              state: 'open',
              base: { ref: 'main' },
              draft: false,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return forgeResponse(7);
      }),
    );
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const input = {
      ...prInput(source.branch),
      workItemId: item.id,
      url: 'https://github.com/acme/payments/pull/7',
      number: 7,
      draft: true,
    };
    const draft = openLocalPr(db, events, input);
    expect(draft.status).toBe('DRAFT');
    db.update(pullRequests)
      .set({ checks: JSON.stringify([{ name: 'forge', status: 'failure', summary: 'old failure' }]) })
      .where(eq(pullRequests.id, draft.id))
      .run();

    const updated = await openPr(
      db,
      events,
      input,
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(updated.status).toBe('OPEN');
    expect(updated.firstReviewAt).not.toBeNull();
    expect(updated.checks).not.toContainEqual(
      expect.objectContaining({ name: 'forge', status: 'failure' }),
    );
    const audit = db
      .select()
      .from(auditLog)
      .all()
      .find((row) => row.action === 'pull_request.status_changed' && row.detail?.includes('forge link re-verified'));
    expect(JSON.parse(audit?.detail ?? '{}')).toMatchObject({ from: 'DRAFT', to: 'OPEN' });
    sqlite.close();
  });

  it('does not overwrite a terminal local PR status from the provider draft flag', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/pulls/7')) {
          return new Response(
            JSON.stringify({
              number: 7,
              html_url: 'https://github.com/acme/payments/pull/7',
              state: 'open',
              base: { ref: 'main' },
              draft: false,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return forgeResponse(7);
      }),
    );
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const local = openLocalPr(db, events, {
      ...prInput(source.branch),
      workItemId: item.id,
      url: 'https://github.com/acme/payments/pull/7',
      number: 7,
      draft: true,
    });
    db.update(pullRequests)
      .set({ status: 'MERGED' })
      .where(eq(pullRequests.id, local.id))
      .run();

    const result = await publishForgePr(
      db,
      events,
      local,
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(result.pr.status).toBe('MERGED');
    sqlite.close();
  });

  it('clears a provisional stamp when a 422 adoption returns a draft PR', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              message: 'Validation Failed',
              errors: [
                {
                  resource: 'PullRequest',
                  code: 'custom',
                  field: 'head',
                  message: 'A pull request already exists for acme:feature.',
                },
              ],
            }),
            { status: 422, headers: { 'content-type': 'application/json' } },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify([
              {
                number: 7,
                html_url: 'https://github.com/acme/payments/pull/7',
                state: 'open',
                base: { ref: 'main' },
                draft: true,
              },
            ]),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        ),
    );
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    openLocalPr(db, events, { ...prInput(source.branch), workItemId: item.id });
    const provisional = openLocalPr(db, events, {
      ...prInput(source.branch),
      workItemId: item.id,
    });
    expect(provisional.status).toBe('OPEN');

    const result = await publishForgePr(db, events, provisional, {
      liveMode: true,
      githubToken: 'ghp-test',
      repoDir: source.path,
    });

    expect(result.pr.status).toBe('DRAFT');
    expect(result.pr.firstReviewAt).toBeNull();
    const row = db.select().from(pullRequests).where(eq(pullRequests.id, provisional.id)).get()!;
    expect(row.firstReviewProvisional).toBe(false);
    sqlite.close();
  });

  it('clears the marker after a normal non-draft publication and keeps the stamp on MERGED', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    vi.stubGlobal('fetch', vi.fn(async () => forgeResponse(7)));
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    openLocalPr(db, events, { ...prInput(source.branch), workItemId: item.id });
    const provisional = openLocalPr(db, events, {
      ...prInput(source.branch),
      workItemId: item.id,
    });
    expect(provisional.status).toBe('OPEN');

    const result = await publishForgePr(db, events, provisional, {
      liveMode: true,
      githubToken: 'ghp-test',
      repoDir: source.path,
    });

    expect(result.pr.status).toBe('OPEN');
    expect(result.pr.firstReviewAt).not.toBeNull();
    const row = db.select().from(pullRequests).where(eq(pullRequests.id, provisional.id)).get()!;
    expect(row.firstReviewProvisional).toBe(false);

    const merged = updatePrStatus(db, events, provisional.id, 'MERGED');
    expect(merged.firstReviewAt).toBe(result.pr.firstReviewAt);
    sqlite.close();
  });

  it('clears the marker when an already-OPEN provisional row is re-verified', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/pulls/7')) {
          return new Response(
            JSON.stringify({
              number: 7,
              html_url: 'https://github.com/acme/payments/pull/7',
              state: 'open',
              base: { ref: 'main' },
              draft: false,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return forgeResponse(7);
      }),
    );
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    openLocalPr(db, events, { ...prInput(source.branch), workItemId: item.id });
    const provisional = openLocalPr(db, events, {
      ...prInput(source.branch),
      workItemId: item.id,
    });
    const stamp = provisional.firstReviewAt;
    db.update(pullRequests)
      .set({ url: 'https://github.com/acme/payments/pull/7' })
      .where(eq(pullRequests.id, provisional.id))
      .run();

    const result = await publishForgePr(db, events, getPr(db, provisional.id)!, {
      liveMode: true,
      githubToken: 'ghp-test',
      repoDir: source.path,
    });

    expect(result.pr.status).toBe('OPEN');
    expect(result.pr.firstReviewAt).toBe(stamp);
    const row = db.select().from(pullRequests).where(eq(pullRequests.id, provisional.id)).get()!;
    expect(row.firstReviewProvisional).toBe(false);
    sqlite.close();
  });

  it('promotes a locally ready PR when the forge still has it draft and preserves review states', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    let draft = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/graphql')) {
          return new Response(
            JSON.stringify({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (String(input).endsWith('/pulls/7')) {
          return new Response(
            JSON.stringify({
              number: 7,
              node_id: 'PR_node7',
              html_url: 'https://github.com/acme/payments/pull/7',
              state: 'open',
              base: { ref: 'main' },
              draft,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return forgeResponse(7);
      }),
    );
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const local = openLocalPr(db, events, {
      ...prInput(source.branch),
      workItemId: item.id,
      url: 'https://github.com/acme/payments/pull/7',
      number: 7,
      draft: false,
    });
    expect(local.status).toBe('OPEN');
    const stamp = local.firstReviewAt;

    const result = await publishForgePr(
      db,
      events,
      local,
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );
    expect(result.pr.status).toBe('OPEN');
    expect(result.pr.firstReviewAt).toBe(stamp);

    db.update(pullRequests)
      .set({ status: 'APPROVED' })
      .where(eq(pullRequests.id, local.id))
      .run();
    draft = false;
    const approved = await publishForgePr(
      db,
      events,
      local,
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );
    expect(approved.pr.status).toBe('APPROVED');
    sqlite.close();
  });

  it('replaces a stale closed PR link with the open PR on the same branch', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/pulls/16') && (init?.method ?? 'GET') === 'GET') {
        return new Response(
          JSON.stringify({
            number: 16,
            html_url: 'https://github.com/acme/payments/pull/16',
            state: 'closed',
            base: { ref: 'main' },
            draft: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/pulls?') && (init?.method ?? 'GET') === 'GET') {
        return new Response(
          JSON.stringify([
            {
              number: 17,
              html_url: 'https://github.com/acme/payments/pull/17',
              state: 'open',
              base: { ref: 'main' },
              draft: false,
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          message: 'Validation Failed',
          errors: [{ message: 'A pull request already exists for acme:feature.' }],
        }),
        { status: 422, headers: { 'content-type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const draft = openLocalPr(db, events, { ...prInput(source.branch), workItemId: item.id });
    db.update(pullRequests)
      .set({
        number: 16,
        url: 'https://github.com/acme/payments/pull/16',
        status: 'DRAFT',
      })
      .where(eq(pullRequests.id, draft.id))
      .run();

    const updated = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id, title: 'Add refunds (final)' },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(updated.id).toBe(draft.id);
    expect(updated.number).toBe(17);
    expect(updated.url).toBe('https://github.com/acme/payments/pull/17');
    expect(updated.status).toBe('OPEN');
    const stale = db
      .select()
      .from(auditLog)
      .all()
      .find((row) => row.action === 'pull_request.forge_link_stale');
    if (!stale) throw new Error('expected a stale-link audit row');
    expect(JSON.parse(stale.detail)).toMatchObject({
      number: 16,
      state: 'closed',
      previousUrl: 'https://github.com/acme/payments/pull/16',
    });
    sqlite.close();
  });
  it('keeps a cleared stale DRAFT link draft on a failed replacement and a retry', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const posted: Array<Record<string, unknown>> = [];
    const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/pulls/16') && (init?.method ?? 'GET') === 'GET') {
        return new Response(
          JSON.stringify({
            number: 16,
            html_url: 'https://github.com/acme/payments/pull/16',
            state: 'closed',
            base: { ref: 'main' },
            draft: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      posted.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          number: 17,
          html_url: 'https://github.com/acme/payments/pull/17',
          draft: true,
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const draft = openLocalPr(db, events, { ...prInput(source.branch), workItemId: item.id });
    db.update(pullRequests)
      .set({
        number: 16,
        url: 'https://github.com/acme/payments/pull/16',
        status: 'DRAFT',
      })
      .where(eq(pullRequests.id, draft.id))
      .run();

    const failed = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      {
        liveMode: true,
        githubToken: 'ghp-test',
        repoDir: join(tempDir('wf-forge-missing-'), 'gone'),
      },
    );
    expect(failed.status).toBe('DRAFT');
    expect(failed.url).toBeNull();
    const cleared = db.select().from(pullRequests).where(eq(pullRequests.id, draft.id)).get();
    expect(cleared?.forgeDraftIntent).toBe(true);

    const retried = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(posted).toHaveLength(1);
    expect(posted[0]?.draft).toBe(true);
    expect(retried.status).toBe('DRAFT');
    expect(retried.number).toBe(17);
    expect(retried.url).toBe('https://github.com/acme/payments/pull/17');
    const after = db.select().from(pullRequests).where(eq(pullRequests.id, draft.id)).get();
    expect(after?.forgeDraftIntent).toBe(false);
    sqlite.close();
  });

  it('keeps an open PR link when its base differs and records the mismatch', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/pulls/16')) {
        return new Response(
          JSON.stringify({
            number: 16,
            html_url: 'https://github.com/acme/payments/pull/16',
            state: 'open',
            base: { ref: 'develop' },
            draft: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return forgeResponse(17);
    });
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const draft = openLocalPr(db, events, { ...prInput(source.branch), workItemId: item.id });
    db.update(pullRequests)
      .set({ number: 16, url: 'https://github.com/acme/payments/pull/16', status: 'DRAFT' })
      .where(eq(pullRequests.id, draft.id))
      .run();

    const updated = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id, title: 'Add refunds (final)' },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(updated.url).toBe('https://github.com/acme/payments/pull/16');
    expect(JSON.stringify(updated.checks)).toContain('targets develop');
    const stale = db
      .select()
      .from(auditLog)
      .all()
      .find((row) => row.action === 'pull_request.forge_link_stale');
    expect(stale).toBeUndefined();
    sqlite.close();
  });

  it('preserves an OPEN row when replacing a closed PR link', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const posted: Array<RequestInit | undefined> = [];
    const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/pulls/16') && (init?.method ?? 'GET') === 'GET') {
        return new Response(
          JSON.stringify({
            number: 16,
            html_url: 'https://github.com/acme/payments/pull/16',
            state: 'closed',
            base: { ref: 'main' },
            draft: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/pulls?') && (init?.method ?? 'GET') === 'GET') {
        return new Response(
          JSON.stringify([
            {
              number: 17,
              html_url: 'https://github.com/acme/payments/pull/17',
              state: 'open',
              base: { ref: 'main' },
              draft: false,
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if ((init?.method ?? 'GET') === 'POST') {
        posted.push(init);
        return forgeResponse(17);
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const draft = openLocalPr(db, events, { ...prInput(source.branch), workItemId: item.id });
    db.update(pullRequests)
      .set({
        number: 16,
        url: 'https://github.com/acme/payments/pull/16',
        status: 'OPEN',
        checks: JSON.stringify([{ name: 'github:old', status: 'completed' }]),
      })
      .where(eq(pullRequests.id, draft.id))
      .run();

    const updated = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id, title: 'Add refunds (final)' },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(updated.status).toBe('OPEN');
    expect(updated.checks).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'github:old' })]),
    );
    expect(posted).toHaveLength(1);
    const [first] = posted;
    expect(JSON.parse(String(first?.body))).toMatchObject({ draft: false });
    sqlite.close();
  });

  it('marks a discovered draft PR ready when implementation adopts it', async () => {
    let patched: unknown = null;
    const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/graphql')) {
        patched = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (String(input).endsWith('/pulls/16')) {
        return new Response(
          JSON.stringify({
            number: 16,
            node_id: 'PR_node16',
            html_url: 'https://github.com/acme/payments/pull/16',
            state: 'open',
            base: { ref: 'main' },
            draft: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const updated = await openPr(
      db,
      events,
      {
        ...prInput('feature'),
        workItemId: item.id,
        url: 'https://github.com/acme/payments/pull/16',
        number: 16,
        draft: false,
      },
      { liveMode: true, githubToken: 'ghp-test', repoDir: null },
    );

    expect(updated.status).toBe('OPEN');
    expect(patched).toMatchObject({ variables: { id: 'PR_node16' } });
    sqlite.close();
  });

  it('reverts a failed draft-to-ready promotion to DRAFT without a review stamp', async () => {
    const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/graphql')) {
        return new Response('{"errors":[{"message":"boom"}]}', { status: 500 });
      }
      if (String(input).endsWith('/pulls/16')) {
        return new Response(
          JSON.stringify({
            number: 16,
            node_id: 'PR_node16',
            html_url: 'https://github.com/acme/payments/pull/16',
            state: 'open',
            base: { ref: 'main' },
            draft: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const updated = await openPr(
      db,
      events,
      {
        ...prInput('feature'),
        workItemId: item.id,
        url: 'https://github.com/acme/payments/pull/16',
        number: 16,
        draft: false,
      },
      { liveMode: true, githubToken: 'ghp-test', repoDir: null },
    );

    expect(updated.status).toBe('DRAFT');
    expect(updated.firstReviewAt).toBeNull();
    const row = db.select().from(pullRequests).where(eq(pullRequests.id, updated.id)).get()!;
    expect(row.firstReviewProvisional).toBe(false);
    expect(
      db
        .select()
        .from(auditLog)
        .all()
        .some((entry) => entry.action === 'pull_request.forge_failed' && entry.subjectId === updated.id),
    ).toBe(true);
    sqlite.close();
  });

  it('keeps a pre-existing review stamp when a failed promotion rolls back', async () => {
    const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/graphql')) {
        return new Response('{"errors":[{"message":"boom"}]}', { status: 500 });
      }
      if (String(input).endsWith('/pulls/16')) {
        return new Response(
          JSON.stringify({
            number: 16,
            node_id: 'PR_node16',
            html_url: 'https://github.com/acme/payments/pull/16',
            state: 'open',
            base: { ref: 'main' },
            draft: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const draft = openLocalPr(db, events, {
      ...prInput('feature'),
      workItemId: item.id,
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
      draft: true,
    });
    const stamp = '2026-01-02T00:00:00.000Z';
    db.update(pullRequests)
      .set({ firstReviewAt: stamp, firstReviewProvisional: false })
      .where(eq(pullRequests.id, draft.id))
      .run();

    const updated = await openPr(
      db,
      events,
      {
        ...prInput('feature'),
        workItemId: item.id,
        url: 'https://github.com/acme/payments/pull/16',
        number: 16,
        draft: false,
      },
      { liveMode: true, githubToken: 'ghp-test', repoDir: null },
    );

    expect(updated.status).toBe('DRAFT');
    expect(updated.firstReviewAt).toBe(stamp);
    sqlite.close();
  });

  it('rolls back a promotion when a 200 GraphQL response does not confirm ready', async () => {
    const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/graphql')) {
        return new Response(
          JSON.stringify({
            data: { markPullRequestReadyForReview: { pullRequest: { isDraft: true } } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (String(input).endsWith('/pulls/16')) {
        return new Response(
          JSON.stringify({
            number: 16,
            node_id: 'PR_node16',
            html_url: 'https://github.com/acme/payments/pull/16',
            state: 'open',
            base: { ref: 'main' },
            draft: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const updated = await openPr(
      db,
      events,
      {
        ...prInput('feature'),
        workItemId: item.id,
        url: 'https://github.com/acme/payments/pull/16',
        number: 16,
        draft: false,
      },
      { liveMode: true, githubToken: 'ghp-test', repoDir: null },
    );

    expect(updated.status).toBe('DRAFT');
    expect(updated.firstReviewAt).toBeNull();
    expect(updated.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'forge', summary: expect.stringContaining('did not confirm') }),
      ]),
    );
    sqlite.close();
  });

  it('demotes a no-URL promotion that fails locally without clearing a prior stamp', async () => {
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const draft = openLocalPr(db, events, {
      ...prInput('feature'),
      workItemId: item.id,
      draft: true,
    });
    const stamp = '2026-01-02T00:00:00.000Z';
    db.update(pullRequests)
      .set({ firstReviewAt: stamp, firstReviewProvisional: false })
      .where(eq(pullRequests.id, draft.id))
      .run();

    const updated = await openPr(
      db,
      events,
      { ...prInput('feature'), workItemId: item.id, draft: false },
      { liveMode: true, githubToken: 'ghp-test', repoDir: null },
    );

    expect(updated.status).toBe('DRAFT');
    expect(updated.firstReviewAt).toBe(stamp);
    sqlite.close();
  });

  it('demotes a promotion after a stale link is cleared even though status is preserved', async () => {
    const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/pulls/16')) {
        return new Response(
          JSON.stringify({
            number: 16,
            html_url: 'https://github.com/acme/payments/pull/16',
            state: 'closed',
            base: { ref: 'main' },
            draft: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    openLocalPr(db, events, {
      ...prInput('feature'),
      workItemId: item.id,
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
      draft: true,
    });

    const updated = await openPr(
      db,
      events,
      {
        ...prInput('feature'),
        workItemId: item.id,
        url: 'https://github.com/acme/payments/pull/16',
        number: 16,
        draft: false,
      },
      { liveMode: true, githubToken: 'ghp-test', repoDir: null },
    );

    expect(updated.status).toBe('DRAFT');
    expect(updated.url).toBeNull();
    sqlite.close();
  });

  it('rolls back a newly adopted OPEN row when its stale link is cleared', async () => {
    const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/pulls/16')) {
        return new Response(
          JSON.stringify({
            number: 16,
            html_url: 'https://github.com/acme/payments/pull/16',
            state: 'closed',
            base: { ref: 'main' },
            draft: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const updated = await openPr(
      db,
      events,
      {
        ...prInput('feature'),
        workItemId: item.id,
        url: 'https://github.com/acme/payments/pull/16',
        number: 16,
        draft: false,
      },
      { liveMode: true, githubToken: 'ghp-test', repoDir: null },
    );

    expect(updated.status).toBe('DRAFT');
    expect(updated.url).toBeNull();
    expect(updated.firstReviewAt).toBeNull();
    sqlite.close();
  });

  it('marks an existing draft PR ready when implementation promotes it', async () => {
    let patched: unknown = null;
    const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/graphql')) {
        patched = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (String(input).endsWith('/pulls/16')) {
        return new Response(
          JSON.stringify({
            number: 16,
            node_id: 'PR_node16',
            html_url: 'https://github.com/acme/payments/pull/16',
            state: 'open',
            base: { ref: 'main' },
            draft: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const draft = openLocalPr(db, events, {
      ...prInput('feature'),
      workItemId: item.id,
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
      draft: true,
    });
    expect(draft.status).toBe('DRAFT');

    const updated = await openPr(
      db,
      events,
      { ...prInput('feature'), workItemId: item.id, draft: false },
      { liveMode: true, githubToken: 'ghp-test', repoDir: null },
    );

    expect(updated.status).toBe('OPEN');
    expect(patched).toMatchObject({ variables: { id: 'PR_node16' } });
    sqlite.close();
  });

  it('clears a provisional stamp when a ready local PR cannot be pushed', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });

    const pr = await openPr(
      db,
      events,
      { ...prInput('missing-branch'), workItemId: item.id, draft: false },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(pr.status).toBe('DRAFT');
    expect(pr.firstReviewAt).toBeNull();
    const row = db.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get()!;
    expect(row.firstReviewProvisional).toBe(false);
    expect(
      db
        .select()
        .from(auditLog)
        .all()
        .some((entry) => entry.action === 'pull_request.forge_failed' && entry.subjectId === pr.id),
    ).toBe(true);
    sqlite.close();
  });

  it('keeps an OPEN row OPEN when replacing a closed PR link fails', async () => {
    const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/pulls/16')) {
        return new Response(
          JSON.stringify({
            number: 16,
            html_url: 'https://github.com/acme/payments/pull/16',
            state: 'closed',
            base: { ref: 'main' },
            draft: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const draft = openLocalPr(db, events, { ...prInput('factory/refunds'), workItemId: item.id });
    db.update(pullRequests)
      .set({ number: 16, url: 'https://github.com/acme/payments/pull/16', status: 'OPEN' })
      .where(eq(pullRequests.id, draft.id))
      .run();

    const updated = await openPr(
      db,
      events,
      { ...prInput('factory/refunds'), workItemId: item.id, title: 'Add refunds (final)' },
      { liveMode: true, githubToken: 'ghp-test', repoDir: null },
    );

    expect(updated.status).toBe('OPEN');
    expect(updated.url).toBeNull();
    const failed = db
      .select()
      .from(auditLog)
      .all()
      .find((row) => row.action === 'pull_request.forge_failed');
    expect(failed).toBeDefined();
    sqlite.close();
  });

  it('records a forge failure when the stored PR lookup fails', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    routeGithubTo(source.path, remote);
    const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/pulls/16')) {
        return new Response('{"message":"boom"}', {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      return forgeResponse(17);
    });
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(GITHUB_CLONE);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const draft = openLocalPr(db, events, { ...prInput(source.branch), workItemId: item.id });
    db.update(pullRequests)
      .set({ number: 16, url: 'https://github.com/acme/payments/pull/16', status: 'OPEN' })
      .where(eq(pullRequests.id, draft.id))
      .run();

    const updated = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id, title: 'Add refunds (final)' },
      { liveMode: true, githubToken: 'ghp-test', repoDir: source.path },
    );

    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(updated.url).toBe('https://github.com/acme/payments/pull/16');
    expect(JSON.stringify(updated.checks)).toContain('stored pull request lookup failed');
    const failed = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'pull_request.forge_failed');
    expect(failed).toHaveLength(1);
    sqlite.close();
  });

  it('rejects a pull request payload without a valid state', async () => {
    const fetchStub = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ number: 16, html_url: 'https://github.com/acme/payments/pull/16' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchStub);

    await expect(
      fetchForgePr({ owner: 'acme', repo: 'payments', number: 16, token: 'ghp-test' }),
    ).rejects.toMatchObject({ statusCode: 502 });
  });

  it('rejects an open pull request payload with an empty base branch', async () => {
    const fetchStub = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          number: 16,
          html_url: 'https://github.com/acme/payments/pull/16',
          state: 'open',
          base: { ref: '' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchStub);

    await expect(
      fetchForgePr({ owner: 'acme', repo: 'payments', number: 16, token: 'ghp-test' }),
    ).rejects.toMatchObject({ statusCode: 502 });
  });

  it('rejects an open pull request payload without a base branch', async () => {
    const fetchStub = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          number: 16,
          html_url: 'https://github.com/acme/payments/pull/16',
          state: 'open',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchStub);

    await expect(
      fetchForgePr({ owner: 'acme', repo: 'payments', number: 16, token: 'ghp-test' }),
    ).rejects.toMatchObject({ statusCode: 502 });
  });

  it('treats a 404 as missing only when the repository is readable', async () => {
    const fetchStub = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 404 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchStub);

    await expect(
      fetchForgePr({ owner: 'acme', repo: 'payments', number: 16, token: 'ghp-test' }),
    ).resolves.toBeNull();

    fetchStub.mockReset();
    fetchStub
      .mockResolvedValueOnce(new Response('{}', { status: 404 }))
      .mockResolvedValueOnce(new Response('{}', { status: 404 }));
    await expect(
      fetchForgePr({ owner: 'acme', repo: 'payments', number: 16, token: 'ghp-test' }),
    ).rejects.toThrow(/repository is not accessible/);
  });

});
