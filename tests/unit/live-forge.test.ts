import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { createWorkItem } from '../../src/core/work-items';
import { newId, uuid } from '../../src/core/ids';
import { openPr } from '../../src/core/pull-requests';
import { forgePrEnabled, openForgePr } from '../../src/core/live/forge';
import { pushBranch } from '../../src/core/git';
import { auditLog, pullRequests } from '../../src/db/schema';
import { EventBus } from '../../src/server/events';

const START = '2026-01-01T00:00:00.000Z';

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
      cloneUrl: 'https://github.com/acme/payments.git',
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

      expect(opened).toEqual({ number: 7, url: 'https://github.com/acme/payments/pull/7' });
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

describe('pushBranch', () => {
  it('pushes the branch to the remote', async () => {
    const remote = bareRemote();
    const source = sourceRepo();

    await pushBranch(source.path, source.branch, { remoteUrl: remote, token: 'ghp-test' });

    expect(git(remote, ['rev-parse', '--verify', 'refs/heads/feature']).trim()).toHaveLength(40);
  });

  it('throws a diagnosable error when the push fails', async () => {
    const source = sourceRepo();
    const missing = join(tempDir('wf-forge-missing-'), 'gone.git');

    await expect(
      pushBranch(source.path, source.branch, { remoteUrl: missing, token: 'ghp-test' }),
    ).rejects.toThrow(/git push of feature failed/);
  });
});

describe('openPr', () => {
  it('leaves local numbering and the audit row unchanged when live mode is off', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    const fetchStub = vi.fn(async () => forgeResponse(7));
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(remote);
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

  it('pushes before it opens the PR and records the forge number', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    const { sqlite, db, events } = fixture(remote);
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
    const { sqlite, db, events } = fixture(remote);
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
    const { sqlite, db, events } = fixture(remote);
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
    const fetchStub = vi.fn(async () => forgeResponse(7));
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(missing);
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

  it('records a provider failure without fabricating a number', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ message: 'Validation Failed' }), {
        status: 422,
        headers: { 'content-type': 'application/json' },
      })),
    );
    const { sqlite, db, events } = fixture(remote);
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

  it('does not open a second PR for a row that already has a forge URL', async () => {
    const source = sourceRepo();
    const remote = bareRemote();
    const fetchStub = vi.fn(async () => forgeResponse(7));
    vi.stubGlobal('fetch', fetchStub);
    const { sqlite, db, events } = fixture(remote);
    const item = createWorkItem(db, {
      factoryId: 'fac_1',
      requesterUserId: 'usr_1',
      title: 'Ship it',
      prompt: 'Ship the thing',
    });
    const forge = { liveMode: true, githubToken: 'ghp-test', repoDir: source.path };

    await openPr(db, events, { ...prInput(source.branch), workItemId: item.id }, forge);
    const updated = await openPr(
      db,
      events,
      { ...prInput(source.branch), workItemId: item.id, title: 'Add refunds (final)' },
      forge,
    );

    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(updated.url).toBe('https://github.com/acme/payments/pull/7');
    expect(updated.title).toBe('Add refunds (final)');
    sqlite.close();
  });
});
