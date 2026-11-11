import { integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const teams = sqliteTable(
  'teams',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('teams_slug_idx').on(table.slug)],
);

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    avatarColor: text('avatar_color').notNull(),
    isAgent: integer('is_agent', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('users_email_idx').on(table.email)],
);

export const teamMemberships = sqliteTable(
  'team_memberships',
  {
    teamId: text('team_id').notNull().references(() => teams.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
  },
  (table) => [primaryKey({ columns: [table.teamId, table.userId] })],
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    tokenHash: text('token_hash').notNull(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('sessions_token_idx').on(table.tokenHash)],
);

export const apiKeys = sqliteTable(
  'api_keys',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(),
    keyHash: text('key_hash').notNull(),
    scopes: text('scopes').notNull().default('[]'),
    actorType: text('actor_type').notNull().default('USER'),
    lastUsedAt: text('last_used_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('api_keys_hash_idx').on(table.keyHash)],
);

export const factories = sqliteTable(
  'factories',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    teamId: text('team_id').notNull().references(() => teams.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    alias: text('alias').notNull(),
    description: text('description').notNull().default(''),
    avatar: text('avatar').notNull().default('factory'),
    definitionMode: text('definition_mode').notNull().default('WARP'),
    definitionRepo: text('definition_repo'),
    definitionBranch: text('definition_branch'),
    definitionPath: text('definition_path'),
    credentialStrategy: text('credential_strategy').notNull().default('EXECUTOR'),
    analysisModel: text('analysis_model'),
    settings: text('settings').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('factories_uid_idx').on(table.uid),
    uniqueIndex('factories_team_alias_idx').on(table.teamId, table.alias),
  ],
);

export const factoryMembers = sqliteTable(
  'factory_members',
  {
    factoryId: text('factory_id').notNull().references(() => factories.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
  },
  (table) => [primaryKey({ columns: [table.factoryId, table.userId] })],
);

export const auditLog = sqliteTable('audit_log', {
  id: text('id').primaryKey(),
  actorUserId: text('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
  action: text('action').notNull(),
  subjectType: text('subject_type').notNull(),
  subjectId: text('subject_id').notNull(),
  detail: text('detail').notNull().default('{}'),
  createdAt: text('created_at').notNull(),
});
