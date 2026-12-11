#!/usr/bin/env tsx
import { Command } from 'commander';
import { eq } from 'drizzle-orm';
import { mkdirSync, realpathSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { hashUserPassword } from '../core/auth';
import { writeAudit } from '../core/audit';
import { newId } from '../core/ids';
import { parseRole } from '../core/rbac';
import { createDb, type Db } from '../db/client';
import { migrate } from '../db/migrate';
import { teamMemberships, teams, users } from '../db/schema';
import { loadConfig } from '../shared/config';
import type { Role } from '../shared/types';

export interface OperatorInput {
  email: string;
  name: string;
  role: Role;
  teamSlug: string;
  password: string;
}

export interface OperatorResult {
  userId: string;
  teamId: string;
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
  const teamSlug = input.teamSlug.trim();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(`Invalid email: ${input.email}`);
  }
  if (!name) throw new Error('Name is required');
  if (!/^[a-z0-9][a-z0-9-]*$/.test(teamSlug)) {
    throw new Error(`Invalid team slug: ${input.teamSlug}`);
  }
  if (input.password.length < 8) {
    throw new Error('Password must be at least 8 characters');
  }

  return db.transaction((tx) => {
    const existing = tx.select().from(users).where(eq(users.email, email)).get();
    if (existing) throw new Error(`A user with email ${email} already exists`);

    const now = new Date().toISOString();
    let team = tx.select().from(teams).where(eq(teams.slug, teamSlug)).get();
    let teamCreated = false;
    if (!team) {
      const teamId = newId.team();
      tx.insert(teams)
        .values({ id: teamId, name: teamName(teamSlug) || teamSlug, slug: teamSlug, createdAt: now })
        .run();
      team = { id: teamId, name: teamName(teamSlug) || teamSlug, slug: teamSlug, createdAt: now };
      teamCreated = true;
      writeAudit(tx, {
        actorUserId: null,
        action: 'operator.team.created',
        subjectType: 'team',
        subjectId: teamId,
        detail: { slug: teamSlug },
      });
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
      action: 'operator.user.created',
      subjectType: 'user',
      subjectId: userId,
      detail: { email, name, role: input.role, teamSlug, teamCreated },
    });

    return { userId, teamId: team.id, teamCreated };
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

async function readPassword(envName: string): Promise<string> {
  const fromEnv = process.env[envName];
  if (fromEnv) return fromEnv;
  if (process.stdin.isTTY) process.stderr.write('Password: ');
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
    .option('--team <slug>', 'team slug; created when missing', 'default')
    .option('--password-env <name>', 'environment variable holding the password', 'OPERATOR_PASSWORD');
  program.parse(argv, { from: 'user' });
  const options = program.opts<{
    email: string;
    name: string;
    role: string;
    team: string;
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
      `Created operator ${options.email} (${result.userId}) in team ${options.team} as ${role}.`,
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
