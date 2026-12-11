import { expect, test, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';

const API = 'http://127.0.0.1:3001';
const E2E_HUMAN_EMAIL = 'operator@e2e.local';

async function loginAs(page: Page, name: RegExp) {
  // /login redirects a signed-in visitor, so switching users needs a clean jar.
  await page.context().clearCookies();
  await page.goto('/login');
  await page.getByRole('button', { name }).click();
  await page.waitForURL(/\/$/);
}

/**
 * Inserts a real (non-synthetic) human into the E2E database.
 *
 * Seeded demo users are synthetic and the server refuses them at a human-only
 * gate, so the approve/merge flow needs an identity that represents a person.
 * The password hash is borrowed from a demo user, whose password is `factory`.
 */
function ensureRealHuman(): void {
  const db = new Database(join(process.cwd(), 'data/e2e/factory.db'));
  try {
    db.pragma('busy_timeout = 5000');
    if (db.prepare('select 1 from users where email = ?').get(E2E_HUMAN_EMAIL)) return;
    const demo = db
      .prepare("select password_hash from users where email = 'ada@acme.dev'")
      .get() as { password_hash: string };
    const team = db.prepare('select id from teams limit 1').get() as { id: string };
    const now = new Date().toISOString();
    db.prepare(
      `insert into users (id, name, email, password_hash, avatar_color, is_agent, is_synthetic, created_at)
       values (?, ?, ?, ?, ?, 0, 0, ?)`,
    ).run('usr_e2e_operator', 'E2E Operator', E2E_HUMAN_EMAIL, demo.password_hash, '#111111', now);
    db.prepare('insert into team_memberships (team_id, user_id, role) values (?, ?, ?)').run(
      team.id,
      'usr_e2e_operator',
      'ADMIN',
    );
  } finally {
    db.close();
  }
}

async function loginAsRealHuman(page: Page) {
  ensureRealHuman();
  await page.context().clearCookies();
  // The login form lists demo users only; a real operator signs in by email.
  // Go through the web origin (and its proxy) so the session cookie is scoped
  // to the origin the browser then uses.
  const response = await page.request.post('/api/app/login', {
    data: { email: E2E_HUMAN_EMAIL, password: 'factory' },
  });
  expect(response.ok()).toBeTruthy();
  await page.goto('/');
  await page.waitForURL(/\/$/);
}

async function createWorkItemAtGate(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: 'New work item' }).click();
  await page.getByLabel('Factory').selectOption({ label: 'Payments' });
  await page.getByLabel('Title').fill(title);
  await page
    .getByLabel('Prompt')
    .fill('Reject a duplicate idempotency key on the refund endpoint with a clear error.');
  await page.getByLabel('Priority').selectOption('MEDIUM');
  await page.getByRole('button', { name: 'Create work item' }).click();
  await page.getByRole('link', { name: new RegExp(title) }).click();
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
  await expect(page.getByText('Checkpoint: Spec approval')).toBeVisible({
    timeout: 60_000,
  });
}

test('approving the spec advances the item and opens a pull request', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const title = `Approve spec ${suffix}`;

  await loginAsRealHuman(page);
  await createWorkItemAtGate(page, title);

  await page.getByRole('button', { name: 'Approve spec' }).click();
  await expect(page.getByText('Implement', { exact: false }).first()).toBeVisible({
    timeout: 60_000,
  });

  // The demo implementer opens a PR, which the gate action bar then offers to merge.
  await expect(page.getByRole('button', { name: 'Merge pull request' })).toBeVisible({
    timeout: 90_000,
  });
});

test('a viewer sees no gate controls', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const title = `Viewer gate ${suffix}`;

  await loginAs(page, /Ada Lovelace/);
  await createWorkItemAtGate(page, title);
  const url = page.url();

  await loginAs(page, /Vic Owen/);
  await page.goto(url);
  await expect(page.getByText('Checkpoint: Spec approval')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve spec' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Request changes' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Merge pull request' })).toHaveCount(0);
});

test('the gate endpoints require a session, not just a request', async ({ request }) => {
  // Agent prohibition itself is proved in tests/api/gates.test.ts with a real
  // agent API key (the demo seed issues none). What the browser can prove is
  // that an unauthenticated call never reaches a gate handler.
  const attempt = await request.post(`${API}/api/app/work-items/anything/merge`, { data: {} });
  expect(attempt.status()).toBe(401);
  const approve = await request.post(`${API}/api/app/work-items/anything/approve-spec`, {
    data: {},
  });
  expect(approve.status()).toBe(401);
});
