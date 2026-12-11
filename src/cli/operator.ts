#!/usr/bin/env tsx
import { Command } from 'commander';
import { and, eq } from 'drizzle-orm';
import { mkdirSync, realpathSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { hashUserPassword } from '../core/auth';
import { writeAudit } from '../core/audit';
import { isPrefixedUlid, newId } from '../core/ids';
import { parseRole } from '../core/rbac';
import { isDemoUserId } from '../core/seed';
import { createDb, type Db } from '../db/client';
import { migrate } from '../db/migrate';
import { auditLog, teamMemberships, teams, users } from '../db/schema';
import { loadConfig } from '../shared/config';
import type { Role } from '../shared/types';

export interface OperatorInput {
  email: string;
  name: string;
  role: Role;
  /** Omitted: join `acme`, the only team, or a new `default` team. */
  teamSlug?: string;
  password: string;
}

export interface OperatorResult {
  userId: string;
  teamId: string;
  teamSlug: string;
  teamCreated: boolean;
}

function teamName(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Creates a real human operator and a team membership. Live mode needs an
 * `is_synthetic=0` user, and a fresh live deployment has no users at all, so
 * this is the supported bootstrap path rather than a test-only SQL insert.
 */
export function provisionOperator(db: Db, input: OperatorInput): OperatorResult {
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const requestedTeam = input.teamSlug?.trim() ?? '';

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(`Invalid email: ${input.email}`);
  }
  if (!name) throw new Error('Name is required');
  if (requestedTeam && !/^[a-z0-9][a-z0-9-]*$/.test(requestedTeam)) {
    throw new Error(`Invalid team slug: ${input.teamSlug}`);
  }
  if (input.password.length < 8) {
    throw new Error('Password must be at least 8 characters');
  }

  return db.transaction((tx) => {
    const existing = tx.select().from(users).where(eq(users.email, email)).get();
    if (existing) throw new Error(`A user with email ${email} already exists`);

    const now = new Date().toISOString();
    let team = requestedTeam
      ? tx.select().from(teams).where(eq(teams.slug, requestedTeam)).get()
      : tx.select().from(teams).where(eq(teams.slug, 'acme')).get();
    if (!team && !requestedTeam) {
      const existing = tx.select().from(teams).all();
      if (existing.length === 1) {
        const only = existing[0];
        if (only) team = only;
      }
    }

    let teamCreated = false;
    if (!team) {
      const slug = requestedTeam || 'default';
      team = tx.select().from(teams).where(eq(teams.slug, slug)).get();
      if (!team) {
        const teamId = newId.team();
        const nameForTeam = teamName(slug) || slug;
        tx.insert(teams)
          .values({ id: teamId, name: nameForTeam, slug, createdAt: now })
          .run();
        team = { id: teamId, name: nameForTeam, slug, createdAt: now };
        teamCreated = true;
        writeAudit(tx, {
          actorUserId: null,
          action: 'operator.team.created',
          subjectType: 'team',
          subjectId: teamId,
          detail: { slug },
        });
      }
    }

    const userId = newId.user();
    tx.insert(users)
      .values({
        id: userId,
        name,
        email,
        passwordHash: hashUserPassword(input.password),
        avatarColor: '#111827',
        isAgent: false,
        isSynthetic: false,
        createdAt: now,
      })
      .run();
    tx.insert(teamMemberships).values({ teamId: team.id, userId, role: input.role }).run();
    writeAudit(tx, {
      actorUserId: null,
      action: 'operator.team_membership.created',
      subjectType: 'team_membership',
      subjectId: `${team.id}:${userId}`,
      detail: { teamId: team.id, teamSlug: team.slug, userId, role: input.role },
    });
    writeAudit(tx, {
      actorUserId: null,
      action: 'operator.user.created',
      subjectType: 'user',
      subjectId: userId,
      detail: { email, name, role: input.role, teamSlug: team.slug, teamCreated },
    });

    return { userId, teamId: team.id, teamSlug: team.slug, teamCreated };
  });
}

export interface MarkRealResult {
  userId: string;
  email: string;
  wasSynthetic: boolean;
}

/**
 * Recovery path for a real human that the demo-email fallback classified as
 * synthetic. It only covers the legacy case: a synthetic row whose id is not a
 * prefixed ULID and that the seed does not own. It changes provenance only: the
 * password, roles, and memberships are left exactly as they are, and an agent
 * row is refused outright.
 */
export function markUserReal(db: Db, emailInput: string): MarkRealResult {
  const email = emailInput.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(`Invalid email: ${emailInput}`);
  }

  return db.transaction((tx) => {
    const user = tx.select().from(users).where(eq(users.email, email)).get();
    if (!user) throw new Error(`No user with email ${email}`);
    if (user.isAgent) throw new Error(`Refusing to mark an agent row real: ${email}`);
    // Only a legacy row is eligible. Check this before the already-real branch so
    // an already-real canonical, seed-owned, or ULID row is refused, not
    // reported as a successful no-op.
    if (isDemoUserId(user.id)) {
      throw new Error(`Refusing to mark a canonical demo identity real: ${email}`);
    }
    if (isPrefixedUlid(user.id, 'usr_')) {
      throw new Error(`Refusing to mark a non-legacy account real: ${email}`);
    }
    const seedOwned = tx
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'seed.user.created'),
          eq(auditLog.subjectType, 'user'),
          eq(auditLog.subjectId, user.id),
        ),
      )
      .get();
    if (seedOwned) throw new Error(`Refusing to mark a seed-owned user real: ${email}`);

    if (!user.isSynthetic) {
      // Already real and eligible: record a protection marker so a later demo
      // seed's legacy-id heuristic does not demote it. The account itself is
      // unchanged.
      writeAudit(tx, {
        actorUserId: null,
        action: 'operator.user.protected_real',
        subjectType: 'user',
        subjectId: user.id,
        detail: { email, name: user.name, wasSynthetic: false },
      });
      return { userId: user.id, email, wasSynthetic: false };
    }

    tx.update(users).set({ isSynthetic: false }).where(eq(users.id, user.id)).run();
    writeAudit(tx, {
      actorUserId: null,
      action: 'operator.user.marked_real',
      subjectType: 'user',
      subjectId: user.id,
      detail: { email, name: user.name, wasSynthetic: true },
    });
    return { userId: user.id, email, wasSynthetic: true };
  });
}

function readLine(): Promise<string> {
  return new Promise((resolve, reject) => {
    const rl = createInterface({ input: process.stdin });
    let settled = false;
    rl.once('line', (line) => {
      settled = true;
      rl.close();
      resolve(line);
    });
    rl.once('close', () => {
      if (!settled) resolve('');
    });
    rl.once('error', reject);
  });
}

export async function readPassword(envName: string): Promise<string> {
  const fromEnv = process.env[envName];
  // Trim both sources: a trailing newline from a pipe or a stray space in the
  // environment variable must not become part of the stored password.
  if (fromEnv) return fromEnv.trim();
  if (process.stdin.isTTY) {
    throw new Error(
      `No password. Set ${envName} or pipe one on stdin; the interactive prompt is disabled so the password is not echoed.`,
    );
  }
  return (await readLine()).trim();
}

export async function main(argv: string[]): Promise<number> {
  const program = new Command();
  program
    .name('operator:create')
    .description('Create a real human operator with a team membership')
    .requiredOption('--email <email>', 'operator email')
    .requiredOption('--name <name>', 'operator display name')
    .requiredOption('--role <role>', 'ADMIN, EDITOR, FACTORY_USER, or VIEWER')
    .option('--team <slug>', 'team slug; defaults to acme, the only team, or default')
    .option('--password-env <name>', 'environment variable holding the password', 'OPERATOR_PASSWORD');
  program.parse(argv, { from: 'user' });
  const options = program.opts<{
    email: string;
    name: string;
    role: string;
    team?: string;
    passwordEnv: string;
  }>();

  const role = parseRole(options.role);
  if (!role) throw new Error(`Invalid role: ${options.role}`);

  try {
    loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const password = await readPassword(options.passwordEnv);
  if (!password) throw new Error(`No password. Set ${options.passwordEnv} or pipe one on stdin.`);

  const config = loadConfig();
  mkdirSync(config.dataDir, { recursive: true });
  const { sqlite, db } = createDb(config.dbPath);
  try {
    migrate(sqlite);
    const result = provisionOperator(db, {
      email: options.email,
      name: options.name,
      role,
      teamSlug: options.team,
      password,
    });
    console.log(
      `Created operator ${options.email} (${result.userId}) in team ${result.teamSlug} as ${role}.`,
    );
    return 0;
  } finally {
    sqlite.close();
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`operator:create: ${(error as Error).message}\n`);
      process.exitCode = 1;
    },
  );
}
