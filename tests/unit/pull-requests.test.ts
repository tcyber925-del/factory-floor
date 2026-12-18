import { describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { createWorkItem } from '../../src/core/work-items';
import {
  openLocalPr,
  publishForgePr,
  recordHumanPush,
  updatePrStatus,
} from '../../src/core/pull-requests';
import { auditLog, pullRequests } from '../../src/db/schema';
import { EventBus } from '../../src/server/events';
import type { DomainEvent } from '../../src/shared/types';

function fixture() {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  sqlite
    .prepare(
      "insert into teams (id,name,slug,created_at) values ('team_demo','Acme','acme','2026-01-01T00:00:00.000Z')",
    )
    .run();
  sqlite
    .prepare(
      "insert into users (id,name,email,password_hash,avatar_color,created_at) values ('usr_1','Ada','ada@acme.dev','x','#000','2026-01-01T00:00:00.000Z')",
    )
    .run();
  sqlite
    .prepare(
      `insert into factories (id,uid,team_id,name,alias,created_at,updated_at)
       values ('fac_1','factory-1','team_demo','Payments','payments','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
    )
    .run();
  sqlite
    .prepare(
      `insert into repositories (id,factory_id,owner,name,code_forge,default_branch,is_primary,created_at)
       values ('repo_1','fac_1','acme','payments','GITHUB','main',1,'2026-01-01T00:00:00.000Z')`,
    )
    .run();
  const item = createWorkItem(db, {
    factoryId: 'fac_1',
    requesterUserId: 'usr_1',
    title: 'Ship it',
    prompt: 'Ship the thing',
  });
  return { sqlite, db, events: new EventBus(), item };
}

describe('pull requests', () => {
  it('records a human push as authorType HUMAN without throwing', () => {
    const { sqlite, db, events, item } = fixture();
    const pr = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    expect(pr.authorType).toBe('AGENT');
    const pushed = recordHumanPush(db, pr.id);
    expect(pushed.authorType).toBe('HUMAN');
    expect(pushed.humanPushCount).toBe(1);
    sqlite.close();
  });

  it('numbers PRs per repository and creates them as DRAFT', () => {
    const { sqlite, db, events, item } = fixture();
    const first = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'First',
      branch: 'factory/first',
      baseBranch: 'main',
    });
    const second = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Second',
      branch: 'factory/second',
      baseBranch: 'main',
    });
    expect(first.number).toBe(1);
    expect(second.number).toBe(2);
    expect(first.status).toBe('DRAFT');
    expect(second.status).toBe('DRAFT');
    sqlite.close();
  });

  it('creates a non-draft local PR as OPEN', () => {
    const { sqlite, db, events, item } = fixture();
    const pr = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
      draft: false,
    });

    expect(pr.status).toBe('OPEN');
    expect(pr.url).toBeNull();
    const opened = db
      .select()
      .from(auditLog)
      .all()
      .find((row) => row.action === 'pull_request.opened' && row.subjectId === pr.id);
    expect(JSON.parse(opened!.detail)).toMatchObject({ status: 'OPEN', draft: false });
    sqlite.close();
  });

  it('adopts a forge PR URL and number as an OPEN row', () => {
    const { sqlite, db, events, item } = fixture();
    const pr = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
      draft: false,
    });
    expect(pr.status).toBe('OPEN');
    expect(pr.firstReviewAt).not.toBeNull();
    expect(pr.url).toBe('https://github.com/acme/payments/pull/16');
    expect(pr.number).toBe(16);
    expect(pr.checks).toContainEqual({
      name: 'forge',
      status: 'success',
      summary: 'adopted #16',
    });
    const opened = db
      .select()
      .from(auditLog)
      .all()
      .find((row) => row.action === 'pull_request.opened' && row.subjectId === pr.id);
    expect(opened).toBeDefined();
    expect(JSON.parse(opened!.detail)).toMatchObject({
      number: 16,
      forgeNumber: 16,
      url: 'https://github.com/acme/payments/pull/16',
      status: 'OPEN',
      draft: false,
    });
    sqlite.close();
  });

  it('keeps an adopted draft PR as DRAFT', () => {
    const { sqlite, db, events, item } = fixture();
    const pr = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
      draft: true,
    });
    expect(pr.status).toBe('DRAFT');
    expect(pr.url).toBe('https://github.com/acme/payments/pull/16');
    expect(pr.number).toBe(16);
    expect(pr.checks).toContainEqual({
      name: 'forge',
      status: 'success',
      summary: 'adopted #16',
    });
    const opened = db
      .select()
      .from(auditLog)
      .all()
      .find((row) => row.action === 'pull_request.opened' && row.subjectId === pr.id);
    expect(JSON.parse(opened!.detail)).toMatchObject({ status: 'DRAFT', draft: true });
    sqlite.close();
  });

  it('does not reuse a CLOSED spec PR for the implementation branch', () => {
    const { sqlite, db, events, item } = fixture();
    const specPr = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Spec: Ship it',
      branch: 'factory/ship-it',
      baseBranch: 'main',
    });
    updatePrStatus(db, events, specPr.id, 'CLOSED');

    const implementationPr = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Ship it',
      branch: 'factory/ship-it',
      baseBranch: 'main',
      draft: false,
    });

    expect(implementationPr.id).not.toBe(specPr.id);
    expect(implementationPr.status).toBe('OPEN');
    expect(implementationPr.number).toBe(2);
    sqlite.close();
  });

  it('keeps an adopted PR with an unknown draft state as DRAFT', () => {
    const { sqlite, db, events, item } = fixture();
    const pr = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
    });

    expect(pr.status).toBe('DRAFT');
    const opened = db
      .select()
      .from(auditLog)
      .all()
      .find((row) => row.action === 'pull_request.opened' && row.subjectId === pr.id);
    expect(JSON.parse(opened!.detail)).toMatchObject({ status: 'DRAFT', draft: null });

    const retried = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
    });
    expect(retried.status).toBe('DRAFT');
    sqlite.close();
  });

  it('keeps an adopted draft PR as DRAFT when a later call omits the URL', () => {
    const { sqlite, db, events, item } = fixture();
    openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
      draft: true,
    });

    const retried = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });

    expect(retried.status).toBe('DRAFT');
    expect(retried.url).toBe('https://github.com/acme/payments/pull/16');
    expect(retried.number).toBe(16);
    sqlite.close();
  });

  it('adopts a forge PR onto an existing DRAFT row and clears the forge failure', () => {
    const { sqlite, db, events, item } = fixture();
    const draft = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Draft spec',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    sqlite
      .prepare('update pull_requests set checks = ? where id = ?')
      .run(
        JSON.stringify([{ name: 'forge', status: 'failure', summary: 'stale failure' }]),
        draft.id,
      );

    const adopted = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
      draft: false,
    });

    expect(adopted.id).toBe(draft.id);
    expect(adopted.status).toBe('OPEN');
    expect(adopted.url).toBe('https://github.com/acme/payments/pull/16');
    expect(adopted.number).toBe(16);
    expect(adopted.checks).toContainEqual({
      name: 'forge',
      status: 'success',
      summary: 'adopted #16',
    });
    expect(
      adopted.checks.some(
        (entry) =>
          typeof entry === 'object' &&
          entry !== null &&
          (entry as { name?: unknown }).name === 'forge' &&
          (entry as { status?: unknown }).status === 'failure',
      ),
    ).toBe(false);

    const audit = db
      .select()
      .from(auditLog)
      .all()
      .find((row) => row.action === 'pull_request.updated' && row.subjectId === draft.id);
    expect(audit).toBeDefined();
    expect(JSON.parse(audit!.detail)).toMatchObject({
      number: 16,
      previousNumber: 1,
      to: 'OPEN',
      url: 'https://github.com/acme/payments/pull/16',
    });
    sqlite.close();
  });

  it('stamps first_review_at when an adopted DRAFT row enters OPEN and keeps it', () => {
    const { sqlite, db, events, item } = fixture();
    const draft = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Draft spec',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    expect(draft.firstReviewAt).toBeNull();

    const adopted = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
      draft: false,
    });
    expect(adopted.status).toBe('OPEN');
    expect(adopted.firstReviewAt).not.toBeNull();
    expect(Number.isNaN(Date.parse(adopted.firstReviewAt!))).toBe(false);

    const again = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
      url: 'https://github.com/acme/payments/pull/17',
      number: 17,
      draft: false,
    });
    expect(again.status).toBe('OPEN');
    expect(again.firstReviewAt).toBe(adopted.firstReviewAt);
    sqlite.close();
  });

  it('keeps an existing first_review_at on a later OPEN status write', () => {
    const { sqlite, db, events, item } = fixture();
    const opened = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
      draft: false,
    });
    expect(opened.firstReviewAt).not.toBeNull();

    const reopened = updatePrStatus(db, events, opened.id, 'OPEN');

    expect(reopened.firstReviewAt).toBe(opened.firstReviewAt);
    sqlite.close();
  });

  it('clears a provisional stamp when updatePrStatus demotes the row', () => {
    const { sqlite, db, events, item } = fixture();
    openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Draft spec',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    const provisional = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    expect(provisional.status).toBe('OPEN');
    const before = db.select().from(pullRequests).all().find((row) => row.id === provisional.id)!;
    expect(before.firstReviewProvisional).toBe(true);

    const demoted = updatePrStatus(db, events, provisional.id, 'DRAFT');

    expect(demoted.status).toBe('DRAFT');
    expect(demoted.firstReviewAt).toBeNull();
    const after = db.select().from(pullRequests).all().find((row) => row.id === provisional.id)!;
    expect(after.firstReviewProvisional).toBe(false);
    sqlite.close();
  });

  it('clears a provisional stamp when an adopted PR is a draft', () => {
    const { sqlite, db, events, item } = fixture();
    openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Draft spec',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    const provisional = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    expect(provisional.status).toBe('OPEN');

    const adopted = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
      draft: true,
    });

    expect(adopted.status).toBe('DRAFT');
    expect(adopted.firstReviewAt).toBeNull();
    const row = db.select().from(pullRequests).all().find((entry) => entry.id === adopted.id)!;
    expect(row.firstReviewProvisional).toBe(false);
    sqlite.close();
  });

  it('keeps a local first_review_at when a forge-skipped PR is merged', async () => {
    const { sqlite, db, events, item } = fixture();
    openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Draft spec',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    const provisional = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    expect(provisional.status).toBe('OPEN');
    const stamp = provisional.firstReviewAt;
    const before = db.select().from(pullRequests).all().find((row) => row.id === provisional.id)!;
    expect(before.firstReviewProvisional).toBe(true);

    await publishForgePr(db, events, provisional, { liveMode: false, repoDir: null });

    const after = db.select().from(pullRequests).all().find((row) => row.id === provisional.id)!;
    expect(after.firstReviewProvisional).toBe(false);
    const merged = updatePrStatus(db, events, provisional.id, 'MERGED');
    expect(merged.firstReviewAt).toBe(stamp);
    sqlite.close();
  });

  it('records the forge number when a local collision bumps the adopted number', () => {
    const { sqlite, db, events, item } = fixture();
    const draft = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Draft spec',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Other PR',
      branch: 'factory/other',
      baseBranch: 'main',
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
    });

    const adopted = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
      url: 'https://github.com/acme/payments/pull/16',
      number: 16,
    });

    expect(adopted.number).toBe(17);
    const audit = db
      .select()
      .from(auditLog)
      .all()
      .find((row) => row.action === 'pull_request.updated' && row.subjectId === draft.id);
    expect(audit).toBeDefined();
    expect(JSON.parse(audit!.detail)).toMatchObject({
      number: 17,
      previousNumber: 1,
      forgeNumber: 16,
      url: 'https://github.com/acme/payments/pull/16',
    });
    sqlite.close();
  });

  it('publishes pr.updated on create', () => {
    const { sqlite, db, events, item } = fixture();
    const seen: DomainEvent[] = [];
    events.subscribe((event) => seen.push(event));
    const pr = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    const published = seen.filter((event) => event.type === 'pr.updated');
    expect(published).toHaveLength(1);
    expect(published[0]!.data).toMatchObject({ prUid: pr.uid, number: pr.number, status: 'DRAFT' });
    sqlite.close();
  });

  it('increments human_push_count and audits each push', () => {
    const { sqlite, db, events, item } = fixture();
    const pr = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    recordHumanPush(db, pr.id);
    const pushed = recordHumanPush(db, pr.id);
    expect(pushed.humanPushCount).toBe(2);
    const audited = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'pull_request.human_push' && row.subjectId === pr.id);
    expect(audited).toHaveLength(2);
    sqlite.close();
  });

  it('audits an updatePrStatus transition in the same transaction', () => {
    const { sqlite, db, events, item } = fixture();
    const pr = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Add refunds',
      branch: 'factory/refunds',
      baseBranch: 'main',
    });
    const updated = updatePrStatus(db, events, pr.id, 'OPEN');
    expect(updated.status).toBe('OPEN');
    const audited = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'pull_request.status_changed' && row.subjectId === pr.id);
    expect(audited).toHaveLength(1);
    sqlite.close();
  });
});

describe('pull request update path', () => {
  it('audits the spec-draft to implement-update path and leaves one open PR', () => {
    const { sqlite, db, events, item } = fixture();
    const draft = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Draft spec',
      branch: 'factory/abc-implement',
      baseBranch: 'main',
    });
    expect(draft.status).toBe('DRAFT');
    const updated = openLocalPr(db, events, {
      factoryId: 'fac_1',
      workItemId: item.id,
      runId: null,
      repositoryId: 'repo_1',
      title: 'Ship it for real',
      branch: 'factory/abc-implement',
      baseBranch: 'main',
      diff: 'diff --git a/x b/x',
      additions: 3,
      deletions: 1,
      filesChanged: 1,
    });
    expect(updated.id).toBe(draft.id);
    expect(updated.status).toBe('OPEN');
    expect(updated.title).toBe('Ship it for real');
    expect(updated.additions).toBe(3);
    const audited = db
      .select()
      .from(auditLog)
      .all()
      .filter((row) => row.action === 'pull_request.updated' && row.subjectId === draft.id);
    expect(audited).toHaveLength(1);
    sqlite.close();
  });
});
