# Warp Software Factory — Phase 1 Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the runnable local-first foundation: TypeScript project, Fastify API, SQLite/Drizzle persistence, crypto, signed-cookie auth, revocable API keys, RBAC, idempotent demo seed, React shell, login, health checks, and tests.

**Architecture:** One TypeScript package with a Fastify API and a Vite React SPA. SQLite is opened once per process with WAL and foreign keys; ordered SQL migrations run at startup. The browser authenticates with a signed, HttpOnly session cookie; machines use `wf_` API keys. A Vite dev server proxies `/api`, `/webhooks`, `/mcp`, and `/events` to Fastify on 3001. Production serves the built SPA from Fastify on 3000. The server runs from TypeScript via `tsx`; `npm run build` builds the SPA and typechecks the whole project. This avoids a second server build and migration-copy step while keeping a real production smoke test.

**Tech Stack:** Node 24, TypeScript, Fastify 5, better-sqlite3, Drizzle ORM, Zod, React 19, Vite, Tailwind CSS v4, TanStack Query, React Router, Vitest, Playwright, ESLint.

**Spec:** `docs/superpowers/specs/2026-11-11-warp-software-factory-clone-design.md`

## Scope

This plan implements **Phase 1 (Foundation)** from spec §22: repository, config, database schema/migrations, crypto, auth, RBAC, seed skeleton, design tokens, app shell, and login. Later phases receive separate plans (domain/UI, orchestrator, intake, measurement, developer surface, polish/proof).

## Global Constraints

- Node.js 24, TypeScript strict mode, ESM (`"type": "module"`), one `tsconfig.json`.
- Dev ports: Fastify `3001`, Vite `5173`; production: Fastify `3000`.
- The API binds to loopback (`127.0.0.1`) by default; set `HOST=0.0.0.0` to expose it beyond this machine.
- API failures use `{ "error": { "code", "message", "details" } }`.
- Sessions: random 32-byte token, SHA-256 at rest, signed cookie using `SESSION_SECRET`, HttpOnly, `SameSite=Lax`, 7-day expiry. Logout deletes the session row.
- Demo mode writes generated `data/demo-session-secret` and `data/demo-factory-secret` when the corresponding env vars are unset. Non-demo mode fails startup when either secret is missing or invalid.
- API keys: prefix `wf_`, stored as SHA-256, shown once, optional scopes, revocable; agent keys set `actor_type=AGENT`.
- Passwords: `scrypt` with a per-user 16-byte salt.
- Secrets at rest: AES-256-GCM, random 12-byte IV, 16-byte auth tag; key is 32 bytes from base64 or hex.
- Roles: `ADMIN`, `EDITOR`, `FACTORY_USER`, `VIEWER`; factory override beats team role; no role means no access.
- Agents (`actor_type=AGENT`) can never merge a PR or approve a spec. `assertCanMerge` and `assertCanApproveSpec` are the server-side guards.
- Login is limited to 5 failures per minute per IP + email.
- Every mutation writes an `audit_log` row.
- All timestamps are ISO 8601 UTC strings; money is integer cents; IDs are prefixed ULIDs.
- `DEMO_MODE=true` works with no external credentials. `DEMO_MODE=false` requires `SESSION_SECRET` and a valid 32-byte `FACTORY_SECRET_KEY`.
- Seed users: `ada@acme.dev` (Admin), `lin@acme.dev` (Editor), `sam@acme.dev` (Factory user), `vic@acme.dev` (Viewer); password `factory`.
- Data lives under `data/` and is gitignored.
- No Warp assets, fonts, icons, or copy are copied.

## Review Focus

These are the inputs most likely to break Phase 1; each has a test in the owning task.

1. An agent identity attempts merge or spec approval — `assertCanMerge` / `assertCanApproveSpec` must throw `403 not_authorized`. Phase 1 has no merge endpoints; the guards are unit-tested and every later merge/approve route must call them.
2. A cookie-authenticated mutation arrives with a foreign `Origin` — must return `403` without deleting the session.
3. The demo seed runs twice — must not duplicate users, memberships, or factories.
4. Missing, malformed, or wrong-length secrets in non-demo mode — startup must fail clearly. Demo mode must generate and reuse secrets under `data/`.
5. An expired session, logged-out session, or revoked API key — must return `401 authentication_required`.
6. Six failed logins in a minute — the sixth must return `429` with `Retry-After`.

---

## File Structure

```
package.json
tsconfig.json
vite.config.ts
vitest.config.ts
playwright.config.ts
eslint.config.js
index.html
.env.example
.gitignore
src/
  shared/
    config.ts          # env parsing, paths, demo/runtime secrets
    keys.ts            # 32-byte key decoding
    errors.ts          # AppError, error codes, error envelope
    types.ts           # Role, AuthUser, FactorySummary
  core/
    ids.ts             # prefixed ULIDs, UUIDs
    crypto.ts          # scrypt, token hashing, AES-GCM
    rate-limit.ts      # in-memory login limiter
    audit.ts           # audit_log writer
    auth.ts            # sessions, API keys, login
    rbac.ts            # role resolution, merge/approve guards
    seed.ts            # idempotent demo team/users/factories
  db/
    schema.ts          # Drizzle table definitions for Phase 1
    client.ts          # better-sqlite3 + Drizzle + pragmas
    migrate.ts         # ordered SQL migration runner
    migrate-cli.ts
    migrations/0001_foundation.sql
  server/
    index.ts           # process bootstrap, graceful shutdown
    app.ts             # buildApp(deps) for tests and production
    static.ts          # production asset serving
    plugins/
      errors.ts        # error envelope + 404
      security.ts      # origin check, headers, request id
      auth.ts          # auth decorators and factory authorization
    routes/
      health.ts
      auth.ts
      api-keys.ts
      factories.ts
  web/
    main.tsx
    App.tsx
    styles/tokens.css
    lib/api.ts
    components/AppShell.tsx
    components/DemoBanner.tsx
    routes/Login.tsx
    routes/Home.tsx
    routes/Factory.tsx
tests/
  unit/config.test.ts
  unit/db.test.ts
  unit/crypto.test.ts
  unit/rate-limit.test.ts
  unit/rbac.test.ts
  unit/seed.test.ts
  api/helpers.ts
  api/health.test.ts
  api/auth.test.ts
  api/factories.test.ts
  e2e/login.spec.ts
```

---

### Task 1: Scaffold the project and configuration loader

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `playwright.config.ts`, `eslint.config.js`, `.gitignore`, `.env.example`, `index.html`
- Create: `src/shared/keys.ts`, `src/shared/config.ts`
- Test: `tests/unit/config.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `decodeKey(raw: string): Buffer`; `loadConfig(env?: NodeJS.ProcessEnv): Config`; `ensureRuntimeSecrets(config: Config): RuntimeConfig`; `Config` and `RuntimeConfig` with `port`, `appUrl`, `dbPath`, `dataDir`, `demoMode`, `isProduction`, `sessionSecret`, `secretKey`, provider keys.

- [ ] **Step 1: Write the failing config test**

```ts
// tests/unit/config.test.ts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureRuntimeSecrets, loadConfig } from '../../src/shared/config';

const testKey = Buffer.alloc(32, 7).toString('base64');
const dirs: string[] = [];

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('loadConfig', () => {
  it('defaults to local demo settings', () => {
    const config = loadConfig({});
    expect(config.port).toBe(3001);
    expect(config.appUrl).toBe('http://localhost:5173');
    expect(config.dbPath).toBe('./data/factory.db');
    expect(config.demoMode).toBe(true);
    expect(config.isProduction).toBe(false);
  });

  it('uses production defaults when NODE_ENV=production', () => {
    const config = loadConfig({
      NODE_ENV: 'production',
      SESSION_SECRET: 'test-session-secret-1234',
      FACTORY_SECRET_KEY: testKey,
    });
    expect(config.port).toBe(3000);
    expect(config.appUrl).toBe('http://localhost:3000');
  });

  it('parses booleans explicitly', () => {
    expect(loadConfig({ DEMO_MODE: 'false', SESSION_SECRET: 'x'.repeat(16), FACTORY_SECRET_KEY: testKey }).demoMode).toBe(false);
    expect(loadConfig({ DEMO_MODE: 'true' }).demoMode).toBe(true);
    expect(loadConfig({ DEMO_MODE: '' }).demoMode).toBe(true);
  });

  it('rejects an invalid port', () => {
    expect(() => loadConfig({ PORT: '0' })).toThrow();
  });

  it('requires secrets outside demo mode', () => {
    expect(() => loadConfig({ DEMO_MODE: 'false' })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ DEMO_MODE: 'false', SESSION_SECRET: 'x'.repeat(16) })).toThrow(/FACTORY_SECRET_KEY/);
  });

  it('rejects a malformed factory secret key', () => {
    expect(() => loadConfig({ FACTORY_SECRET_KEY: 'not-a-key' })).toThrow(/32 bytes/);
  });
});

describe('ensureRuntimeSecrets', () => {
  it('generates and reuses demo secrets under the data directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wf-config-'));
    dirs.push(dir);
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: `file:${join(dir, 'factory.db')}` });

    const first = ensureRuntimeSecrets(config);
    const second = ensureRuntimeSecrets(config);

    expect(first.sessionSecret.length).toBeGreaterThanOrEqual(16);
    expect(Buffer.from(first.secretKey, 'base64')).toHaveLength(32);
    expect(second.sessionSecret).toBe(first.sessionSecret);
    expect(second.secretKey).toBe(first.secretKey);
  });
});
```

- [ ] **Step 2: Create the package manifest, install dependencies, and verify the test fails**

```json
// package.json
{
  "name": "warp-software-factory",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": { "node": ">=24" },
  "scripts": {
    "dev": "concurrently -k -n api,web \"npm:dev:api\" \"npm:dev:web\"",
    "dev:api": "tsx watch src/server/index.ts",
    "dev:web": "vite",
    "build": "vite build && tsc --noEmit",
    "start": "NODE_ENV=production tsx src/server/index.ts",
    "typecheck": "tsc --noEmit",
    "lint": "eslint .",
    "test": "vitest run",
    "test:watch": "vitest",
    "test:e2e": "playwright test",
    "setup:browsers": "playwright install chromium",
    "db:migrate": "tsx src/db/migrate-cli.ts"
  },
  "dependencies": {
    "@fastify/cookie": "^10.0.0",
    "@fastify/static": "^8.0.0",
    "@tanstack/react-query": "^5.60.0",
    "better-sqlite3": "^12.0.0",
    "drizzle-orm": "^0.36.0",
    "fastify": "^5.1.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "react-router-dom": "^7.0.0",
    "tsx": "^4.19.0",
    "ulid": "^2.3.0",
    "zod": "^3.23.8"
  },
  "devDependencies": {
    "@playwright/test": "^1.49.0",
    "@tailwindcss/vite": "^4.0.0",
    "@types/better-sqlite3": "^7.6.11",
    "@types/node": "^24.0.0",
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "@vitejs/plugin-react": "^4.3.0",
    "concurrently": "^9.1.0",
    "eslint": "^9.14.0",
    "tailwindcss": "^4.0.0",
    "typescript": "^5.6.0",
    "typescript-eslint": "^8.13.0",
    "vite": "^6.0.0",
    "vitest": "^3.0.0"
  }
}
```

Run: `npm install && npx vitest run tests/unit/config.test.ts`
Expected: install succeeds; the test FAILS with "Cannot find module '../../src/shared/config'".

- [ ] **Step 3: Create the remaining project files**

```json
// tsconfig.json
{
  "compilerOptions": {
    "target": "ES2023",
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "jsx": "react-jsx",
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "noEmit": true,
    "types": ["node"]
  },
  "include": ["src", "tests", "vite.config.ts", "vitest.config.ts", "playwright.config.ts"]
}
```

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://localhost:3001',
      '/webhooks': 'http://localhost:3001',
      '/mcp': 'http://localhost:3001',
      '/events': 'http://localhost:3001',
    },
  },
  build: { outDir: 'dist/web', emptyOutDir: true },
});
```

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts', 'tests/api/**/*.test.ts'],
    restoreMocks: true,
    fileParallelism: false,
  },
});
```

```ts
// playwright.config.ts
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  retries: 0,
  workers: 1,
  use: { baseURL: 'http://localhost:5173', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5173/login',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
```

```js
// eslint.config.js
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'data/**', 'node_modules/**', 'playwright-report/**', 'test-results/**'] },
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
);
```

```gitignore
# .gitignore
node_modules/
dist/
data/
.env
.DS_Store
playwright-report/
test-results/
*.log
```

```text
# .env.example
# Dev defaults. For production set PORT=3000 and APP_URL=http://localhost:3000.
APP_URL=http://localhost:5173
PORT=3001
HOST=127.0.0.1
TRUST_PROXY=false
DATABASE_URL=file:./data/factory.db
SESSION_SECRET=
FACTORY_SECRET_KEY=
DEMO_MODE=true
ALLOW_AGENT_COMMANDS=true
HARNESS_DEMO_SPEED=1
KEEP_WORKSPACES=false
OPENAI_BASE_URL=
OPENAI_API_KEY=
OPENAI_MODEL=
ANTHROPIC_API_KEY=
ANTHROPIC_MODEL=
GITHUB_TOKEN=
GITHUB_WEBHOOK_SECRET=
SLACK_SIGNING_SECRET=
SLACK_BOT_TOKEN=
LINEAR_API_KEY=
LINEAR_WEBHOOK_SECRET=
JIRA_WEBHOOK_SECRET=
GITLAB_TOKEN=
GITLAB_WEBHOOK_SECRET=
AZURE_DEVOPS_TOKEN=
AZURE_DEVOPS_WEBHOOK_SECRET=
JIRA_API_TOKEN=
JIRA_BASE_URL=
TEAMS_WEBHOOK_URL=
```

```html
<!-- index.html -->
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Factory</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/web/main.tsx"></script>
  </body>
</html>
```

- [ ] **Step 4: Implement key decoding and config**

```ts
// src/shared/keys.ts
export function decodeKey(raw: string): Buffer {
  const trimmed = raw.trim();
  const buffer = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, 'hex')
    : Buffer.from(trimmed, 'base64');
  if (buffer.length !== 32) throw new Error('FACTORY_SECRET_KEY must decode to 32 bytes');
  return buffer;
}
```

```ts
// src/shared/config.ts
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { decodeKey } from './keys';

const emptyToUndefined = (value: unknown) => (value === '' || value === undefined ? undefined : value);
const optionalString = z.preprocess(emptyToUndefined, z.string().optional());
const optionalUrl = z.preprocess(emptyToUndefined, z.string().url().optional());
const optionalPort = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(1).max(65535).optional(),
);
const bool = (defaultValue: boolean) =>
  z.preprocess(
    (value) =>
      value === undefined || value === ''
        ? defaultValue
        : value === true || value === 'true' || value === '1',
    z.boolean(),
  );

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: optionalPort,
  HOST: optionalString,
  APP_URL: optionalUrl,
  DATABASE_URL: z.string().default('file:./data/factory.db'),
  SESSION_SECRET: optionalString,
  FACTORY_SECRET_KEY: optionalString,
  DEMO_MODE: bool(true),
  TRUST_PROXY: bool(false),
  ALLOW_AGENT_COMMANDS: bool(true),
  HARNESS_DEMO_SPEED: z.coerce.number().positive().default(1),
  KEEP_WORKSPACES: bool(false),
  OPENAI_BASE_URL: optionalUrl,
  OPENAI_API_KEY: optionalString,
  OPENAI_MODEL: optionalString,
  ANTHROPIC_API_KEY: optionalString,
  ANTHROPIC_MODEL: optionalString,
  GITHUB_TOKEN: optionalString,
  GITHUB_WEBHOOK_SECRET: optionalString,
  SLACK_SIGNING_SECRET: optionalString,
  SLACK_BOT_TOKEN: optionalString,
  LINEAR_API_KEY: optionalString,
  LINEAR_WEBHOOK_SECRET: optionalString,
  JIRA_WEBHOOK_SECRET: optionalString,
  GITLAB_TOKEN: optionalString,
  GITLAB_WEBHOOK_SECRET: optionalString,
  AZURE_DEVOPS_TOKEN: optionalString,
  AZURE_DEVOPS_WEBHOOK_SECRET: optionalString,
  JIRA_API_TOKEN: optionalString,
  JIRA_BASE_URL: optionalUrl,
  TEAMS_WEBHOOK_URL: optionalUrl,
});

export interface Config {
  env: 'development' | 'test' | 'production';
  isProduction: boolean;
  port: number;
  host: string;
  appUrl: string;
  dbPath: string;
  dataDir: string;
  demoMode: boolean;
  trustProxy: boolean;
  allowAgentCommands: boolean;
  demoSpeed: number;
  keepWorkspaces: boolean;
  sessionSecret?: string;
  secretKey?: string;
  openaiBaseUrl?: string;
  openaiApiKey?: string;
  openaiModel?: string;
  anthropicApiKey?: string;
  anthropicModel?: string;
  githubToken?: string;
  githubWebhookSecret?: string;
  slackSigningSecret?: string;
  slackBotToken?: string;
  linearApiKey?: string;
  linearWebhookSecret?: string;
  jiraWebhookSecret?: string;
  gitlabToken?: string;
  gitlabWebhookSecret?: string;
  azureDevOpsToken?: string;
  azureDevOpsWebhookSecret?: string;
  jiraApiToken?: string;
  jiraBaseUrl?: string;
  teamsWebhookUrl?: string;
}

export type RuntimeConfig = Config & { sessionSecret: string; secretKey: string };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.parse(env);
  const isProduction = parsed.NODE_ENV === 'production';
  const port = parsed.PORT ?? (isProduction ? 3000 : 3001);
  const host = parsed.HOST ?? '127.0.0.1';
  const appUrl = parsed.APP_URL ?? (isProduction ? 'http://localhost:3000' : 'http://localhost:5173');
  const dbPath = parsed.DATABASE_URL.replace(/^file:/, '');

  if (parsed.SESSION_SECRET && parsed.SESSION_SECRET.length < 16) {
    throw new Error('SESSION_SECRET must be at least 16 characters');
  }
  if (parsed.FACTORY_SECRET_KEY) decodeKey(parsed.FACTORY_SECRET_KEY);
  if (!parsed.DEMO_MODE) {
    if (!parsed.SESSION_SECRET) throw new Error('SESSION_SECRET is required when DEMO_MODE=false');
    if (!parsed.FACTORY_SECRET_KEY) throw new Error('FACTORY_SECRET_KEY is required when DEMO_MODE=false');
  }

  return {
    env: parsed.NODE_ENV,
    isProduction,
    port,
    host,
    appUrl,
    dbPath,
    dataDir: dirname(dbPath),
    demoMode: parsed.DEMO_MODE,
    trustProxy: parsed.TRUST_PROXY,
    allowAgentCommands: parsed.ALLOW_AGENT_COMMANDS,
    demoSpeed: parsed.HARNESS_DEMO_SPEED,
    keepWorkspaces: parsed.KEEP_WORKSPACES,
    sessionSecret: parsed.SESSION_SECRET,
    secretKey: parsed.FACTORY_SECRET_KEY,
    openaiBaseUrl: parsed.OPENAI_BASE_URL,
    openaiApiKey: parsed.OPENAI_API_KEY,
    openaiModel: parsed.OPENAI_MODEL,
    anthropicApiKey: parsed.ANTHROPIC_API_KEY,
    anthropicModel: parsed.ANTHROPIC_MODEL,
    githubToken: parsed.GITHUB_TOKEN,
    githubWebhookSecret: parsed.GITHUB_WEBHOOK_SECRET,
    slackSigningSecret: parsed.SLACK_SIGNING_SECRET,
    slackBotToken: parsed.SLACK_BOT_TOKEN,
    linearApiKey: parsed.LINEAR_API_KEY,
    linearWebhookSecret: parsed.LINEAR_WEBHOOK_SECRET,
    jiraWebhookSecret: parsed.JIRA_WEBHOOK_SECRET,
    gitlabToken: parsed.GITLAB_TOKEN,
    gitlabWebhookSecret: parsed.GITLAB_WEBHOOK_SECRET,
    azureDevOpsToken: parsed.AZURE_DEVOPS_TOKEN,
    azureDevOpsWebhookSecret: parsed.AZURE_DEVOPS_WEBHOOK_SECRET,
    jiraApiToken: parsed.JIRA_API_TOKEN,
    jiraBaseUrl: parsed.JIRA_BASE_URL,
    teamsWebhookUrl: parsed.TEAMS_WEBHOOK_URL,
  };
}

function readOrCreate(path: string, generate: () => string): string {
  const existing = existsSync(path) ? readFileSync(path, 'utf8').trim() : '';
  if (existing) return existing;
  const value = generate();
  writeFileSync(path, `${value}\n`, { mode: 0o600 });
  return value;
}

export function ensureRuntimeSecrets(config: Config): RuntimeConfig {
  if (!config.demoMode) {
    if (!config.sessionSecret) throw new Error('SESSION_SECRET is required when DEMO_MODE=false');
    if (!config.secretKey) throw new Error('FACTORY_SECRET_KEY is required when DEMO_MODE=false');
    if (config.sessionSecret.length < 16) throw new Error('SESSION_SECRET must be at least 16 characters');
    decodeKey(config.secretKey);
    return { ...config, sessionSecret: config.sessionSecret, secretKey: config.secretKey };
  }

  mkdirSync(config.dataDir, { recursive: true });
  const sessionSecret =
    config.sessionSecret ??
    readOrCreate(join(config.dataDir, 'demo-session-secret'), () => randomBytes(32).toString('base64url'));
  const secretKey =
    config.secretKey ??
    readOrCreate(join(config.dataDir, 'demo-factory-secret'), () => randomBytes(32).toString('base64'));
  if (sessionSecret.length < 16) throw new Error('SESSION_SECRET must be at least 16 characters');
  decodeKey(secretKey);
  return { ...config, sessionSecret, secretKey };
}
```

- [ ] **Step 5: Run the test**

Run: `npx vitest run tests/unit/config.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json tsconfig.json vite.config.ts vitest.config.ts playwright.config.ts eslint.config.js index.html .env.example .gitignore src/shared/keys.ts src/shared/config.ts tests/unit/config.test.ts
git commit -m "chore: scaffold TypeScript app and config loading"
```

---

### Task 2: Database client, migration runner, and foundation schema

**Files:**
- Create: `src/db/schema.ts`, `src/db/client.ts`, `src/db/migrate.ts`, `src/db/migrate-cli.ts`, `src/db/migrations/0001_foundation.sql`
- Test: `tests/unit/db.test.ts`

**Interfaces:**
- Consumes: `loadConfig`.
- Produces: `createDb(path: string): { sqlite: Sqlite; db: Db }`; `migrate(sqlite: Sqlite, migrationsDir?: string): void`; `Sqlite` and `Db` types; Drizzle tables `teams`, `users`, `teamMemberships`, `sessions`, `apiKeys`, `factories`, `factoryMembers`, `auditLog`.

- [ ] **Step 1: Write the failing migration test**

```ts
// tests/unit/db.test.ts
import { describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';

describe('migrations', () => {
  it('creates the foundation tables and enforces foreign keys', () => {
    const { sqlite } = createDb(':memory:');
    migrate(sqlite);
    const names = sqlite
      .prepare("select name from sqlite_master where type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(names).toEqual(
      expect.arrayContaining([
        'teams',
        'users',
        'team_memberships',
        'sessions',
        'api_keys',
        'factories',
        'factory_members',
        'audit_log',
        '_migrations',
      ]),
    );
    expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    sqlite.close();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/db.test.ts`
Expected: FAIL with "Cannot find module '../../src/db/client'".

- [ ] **Step 3: Write the schema and migration**

```ts
// src/db/schema.ts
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
```

```ts
// src/db/client.ts
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema';

export function createDb(path: string) {
  const sqlite = new Database(path);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  const db = drizzle(sqlite, { schema });
  return { sqlite, db };
}

export type Sqlite = ReturnType<typeof createDb>['sqlite'];
export type Db = ReturnType<typeof createDb>['db'];
```

```ts
// src/db/migrate.ts
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Sqlite } from './client';

const defaultDir = fileURLToPath(new URL('./migrations', import.meta.url));

export function migrate(sqlite: Sqlite, migrationsDir = defaultDir): void {
  sqlite.exec(`
    create table if not exists _migrations (
      name text primary key,
      applied_at text not null
    );
  `);
  if (!existsSync(migrationsDir)) return;
  const files = readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')).sort();
  for (const file of files) {
    const applied = sqlite.prepare('select 1 from _migrations where name = ?').get(file);
    if (applied) continue;
    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    sqlite.transaction(() => {
      sqlite.exec(sql);
      sqlite
        .prepare('insert into _migrations (name, applied_at) values (?, ?)')
        .run(file, new Date().toISOString());
    })();
  }
}
```

```sql
-- src/db/migrations/0001_foundation.sql
create table teams (
  id text primary key,
  name text not null,
  slug text not null unique,
  created_at text not null
);

create table users (
  id text primary key,
  name text not null,
  email text not null unique,
  password_hash text not null,
  avatar_color text not null,
  is_agent integer not null default 0,
  created_at text not null
);

create table team_memberships (
  team_id text not null references teams(id) on delete cascade,
  user_id text not null references users(id) on delete cascade,
  role text not null,
  primary key (team_id, user_id)
);

create table sessions (
  id text primary key,
  token_hash text not null unique,
  user_id text not null references users(id) on delete cascade,
  expires_at text not null,
  created_at text not null
);

create table api_keys (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  name text not null,
  prefix text not null,
  key_hash text not null unique,
  scopes text not null default '[]',
  actor_type text not null default 'USER',
  last_used_at text,
  created_at text not null
);

create table factories (
  id text primary key,
  uid text not null unique,
  team_id text not null references teams(id) on delete cascade,
  name text not null,
  alias text not null,
  description text not null default '',
  avatar text not null default 'factory',
  definition_mode text not null default 'WARP',
  definition_repo text,
  definition_branch text,
  definition_path text,
  credential_strategy text not null default 'EXECUTOR',
  analysis_model text,
  settings text not null default '{}',
  created_at text not null,
  updated_at text not null,
  unique (team_id, alias)
);

create table factory_members (
  factory_id text not null references factories(id) on delete cascade,
  user_id text not null references users(id) on delete cascade,
  role text not null,
  primary key (factory_id, user_id)
);

create table audit_log (
  id text primary key,
  actor_user_id text references users(id) on delete set null,
  action text not null,
  subject_type text not null,
  subject_id text not null,
  detail text not null default '{}',
  created_at text not null
);

create index sessions_user_idx on sessions(user_id);
create index api_keys_user_idx on api_keys(user_id);
create index factories_team_idx on factories(team_id);
create index audit_created_idx on audit_log(created_at);
```

```ts
// src/db/migrate-cli.ts
import { mkdirSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { loadConfig } from '../shared/config';
import { createDb } from './client';
import { migrate } from './migrate';

try {
  loadEnvFile();
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

const config = loadConfig();
mkdirSync(config.dataDir, { recursive: true });
const { sqlite } = createDb(config.dbPath);
migrate(sqlite);
sqlite.close();
console.log(`migrations applied to ${config.dbPath}`);
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/db.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/db tests/unit/db.test.ts
git commit -m "feat: add SQLite schema and migration runner"
```

---

### Task 3: Core IDs, crypto, errors, rate limiting, and audit

**Files:**
- Create: `src/core/ids.ts`, `src/core/crypto.ts`, `src/shared/errors.ts`, `src/core/rate-limit.ts`, `src/core/audit.ts`
- Test: `tests/unit/crypto.test.ts`, `tests/unit/rate-limit.test.ts`

**Interfaces:**
- Consumes: `Db`, `auditLog`.
- Produces: `newId.factory()`, `.workItem()`, `.run()`, `.agent()`, `.automation()`, `.webhook()`, `.pullRequest()`, `.scorer()`, `.benchmark()`, `.router()`, `.session()`, `.apiKey()`, `.team()`, `.user()`, `.audit()`; `uuid()`; `hashPassword`, `verifyPassword`, `newToken`, `hashToken`, `deriveKey`, `encryptSecret`, `decryptSecret`; `AppError`, `errorResponse`, `ErrorCode`; `createRateLimiter`; `writeAudit`.

- [ ] **Step 1: Write the failing core tests**

```ts
// tests/unit/crypto.test.ts
import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  deriveKey,
  encryptSecret,
  hashPassword,
  hashToken,
  newToken,
  verifyPassword,
} from '../../src/core/crypto';
import { newId, uuid } from '../../src/core/ids';
import { AppError, errorResponse } from '../../src/shared/errors';
import { writeAudit } from '../../src/core/audit';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';

describe('core primitives', () => {
  it('creates prefixed ULIDs and UUIDs', () => {
    expect(newId.factory()).toMatch(/^fac_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(uuid()).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('hashes and verifies passwords', () => {
    const hash = hashPassword('factory');
    expect(hash).not.toContain('factory');
    expect(verifyPassword('factory', hash)).toBe(true);
    expect(verifyPassword('wrong', hash)).toBe(false);
  });

  it('rejects malformed stored password hashes', () => {
    expect(verifyPassword('factory', 'garbage')).toBe(false);
    expect(verifyPassword('factory', 'scrypt$YWJj$')).toBe(false);
    expect(verifyPassword('factory', 'scrypt$YWJj$=')).toBe(false);
  });

  it('rejects a truncated stored password digest', () => {
    const hash = hashPassword('factory');
    const [scheme, salt, digest] = hash.split('$');
    const truncated = Buffer.from(digest ?? '', 'base64')
      .subarray(0, 32)
      .toString('base64');
    expect(verifyPassword('factory', `${scheme}$${salt}$${truncated}`)).toBe(false);
    expect(verifyPassword('factory', `${scheme}$${salt}$${digest}`)).toBe(true);
  });

  it('salts each password hash independently', () => {
    expect(hashPassword('factory')).not.toBe(hashPassword('factory'));
  });

  it('hashes tokens deterministically', () => {
    const token = newToken();
    expect(hashToken(token)).toBe(hashToken(token));
    expect(hashToken(token)).not.toBe(token);
  });

  it('round-trips AES-256-GCM secrets and rejects tampering', () => {
    const key = deriveKey(Buffer.alloc(32, 7).toString('base64'));
    const encrypted = encryptSecret('super-secret', key);
    expect(decryptSecret(encrypted, key)).toBe('super-secret');
    const tampered = { ...encrypted, tag: Buffer.alloc(16, 0).toString('base64') };
    expect(() => decryptSecret(tampered, key)).toThrow();
  });

  it('formats a consistent error envelope', () => {
    const error = new AppError('not_authorized', 'Nope', 403);
    expect(errorResponse(error)).toEqual({
      error: { code: 'not_authorized', message: 'Nope', details: {} },
    });
  });

  it('writes an audit row for every mutation', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    writeAudit(db, {
      actorUserId: null,
      action: 'factory.created',
      subjectType: 'factory',
      subjectId: 'fac_abc',
      detail: { name: 'demo' },
    });
    const rows = sqlite.prepare('select * from audit_log').all() as Array<{
      id: string;
      action: string;
      subject_type: string;
      subject_id: string;
      detail: string;
      created_at: string;
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toMatch(/^aud_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(rows[0]?.action).toBe('factory.created');
    expect(rows[0]?.subject_type).toBe('factory');
    expect(rows[0]?.subject_id).toBe('fac_abc');
    expect(JSON.parse(rows[0]?.detail ?? '{}')).toEqual({ name: 'demo' });
    expect(rows[0]?.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('keeps an audit row inside the transaction that describes it', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    const countRows = () =>
      (sqlite.prepare('select count(*) as count from audit_log').get() as { count: number }).count;

    expect(() =>
      db.transaction((tx) => {
        writeAudit(tx, {
          actorUserId: null,
          action: 'factory.created',
          subjectType: 'factory',
          subjectId: 'fac_rolled_back',
        });
        throw new Error('rollback the mutation');
      }),
    ).toThrow('rollback the mutation');
    expect(countRows()).toBe(0);

    db.transaction((tx) => {
      writeAudit(tx, {
        actorUserId: null,
        action: 'factory.created',
        subjectType: 'factory',
        subjectId: 'fac_committed',
      });
    });
    expect(countRows()).toBe(1);
  });
});
```

```ts
// tests/unit/rate-limit.test.ts
import { describe, expect, it } from 'vitest';
import { createRateLimiter } from '../../src/core/rate-limit';

describe('createRateLimiter', () => {
  it('blocks after the limit and resets after the window', () => {
    let now = 0;
    const limiter = createRateLimiter({ limit: 5, windowMs: 60_000, now: () => now });
    for (let index = 0; index < 5; index += 1) limiter.fail('key');
    expect(limiter.check('key').allowed).toBe(false);
    expect(limiter.check('key').retryAfterSeconds).toBeGreaterThan(0);

    now = 60_001;
    expect(limiter.check('key').allowed).toBe(true);
  });

  it('resets a key after a successful login', () => {
    let now = 0;
    const limiter = createRateLimiter({ limit: 1, windowMs: 60_000, now: () => now });
    limiter.fail('key');
    expect(limiter.check('key').allowed).toBe(false);
    limiter.reset('key');
    expect(limiter.check('key').allowed).toBe(true);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/unit/crypto.test.ts tests/unit/rate-limit.test.ts`
Expected: FAIL with missing modules.

- [ ] **Step 3: Implement the primitives**

```ts
// src/core/ids.ts
import { randomUUID } from 'node:crypto';
import { ulid } from 'ulid';

export function uuid(): string {
  return randomUUID();
}

const prefixed = (prefix: string) => () => `${prefix}${ulid()}`;

export const newId = {
  team: prefixed('team_'),
  user: prefixed('usr_'),
  session: prefixed('ses_'),
  apiKey: prefixed('key_'),
  factory: prefixed('fac_'),
  workItem: prefixed('wi_'),
  run: prefixed('run_'),
  agent: prefixed('agt_'),
  automation: prefixed('aut_'),
  webhook: prefixed('wh_'),
  pullRequest: prefixed('pr_'),
  scorer: prefixed('sc_'),
  benchmark: prefixed('bm_'),
  router: prefixed('rt_'),
  audit: prefixed('aud_'),
};
```

```ts
// src/core/crypto.ts
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';

export { decodeKey as deriveKey } from '../shared/keys';

export interface EncryptedSecret {
  ciphertext: string;
  iv: string;
  tag: string;
}

/** Length in bytes of the scrypt digest stored in a password hash. */
const PASSWORD_DIGEST_BYTES = 64;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, PASSWORD_DIGEST_BYTES);
  return `scrypt$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltB64, hashB64] = stored.split('$');
  if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  if (expected.length !== PASSWORD_DIGEST_BYTES) return false;
  const actual = scryptSync(password, Buffer.from(saltB64, 'base64'), PASSWORD_DIGEST_BYTES);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function encryptSecret(plaintext: string, key: Buffer): EncryptedSecret {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

export function decryptSecret(secret: EncryptedSecret, key: Buffer): string {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(secret.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(secret.tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(secret.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}
```

```ts
// src/shared/errors.ts
export const ERROR_CODES = [
  'invalid_request',
  'authentication_required',
  'not_authorized',
  'resource_not_found',
  'conflict',
  'feature_not_available',
  'internal_error',
  'budget_exceeded',
  'integration_not_configured',
  'integration_disabled',
  'operation_not_supported',
  'environment_setup_failed',
  'infrastructure_timeout',
  'agent_process_failed',
  'insufficient_credits',
  'content_policy_violation',
  'external_authentication_required',
  'resource_unavailable',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly statusCode = 400,
    public readonly details: unknown = {},
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function errorResponse(error: AppError) {
  return {
    error: {
      code: error.code,
      message: error.message,
      details: error.details,
    },
  };
}
```

```ts
// src/core/rate-limit.ts
export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  check(key: string): RateLimitResult;
  fail(key: string): void;
  reset(key: string): void;
}

export function createRateLimiter(options: {
  limit: number;
  windowMs: number;
  now?: () => number;
}): RateLimiter {
  const entries = new Map<string, { count: number; resetAt: number }>();
  const now = options.now ?? Date.now;

  const current = (key: string) => {
    const entry = entries.get(key);
    if (!entry) return null;
    if (entry.resetAt <= now()) {
      entries.delete(key);
      return null;
    }
    return entry;
  };

  return {
    check(key) {
      const entry = current(key);
      if (!entry) return { allowed: true, retryAfterSeconds: 0 };
      if (entry.count < options.limit) return { allowed: true, retryAfterSeconds: 0 };
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now()) / 1000)),
      };
    },
    fail(key) {
      const entry = current(key);
      if (entry) {
        entry.count += 1;
        return;
      }
      entries.set(key, { count: 1, resetAt: now() + options.windowMs });
    },
    reset(key) {
      entries.delete(key);
    },
  };
}
```

```ts
// src/core/audit.ts
import type { Db } from '../db/client';
import { auditLog } from '../db/schema';
import { newId } from './ids';

export interface AuditEntry {
  actorUserId: string | null;
  action: string;
  subjectType: string;
  subjectId: string;
  detail?: unknown;
}

/**
 * Accepts anything with Drizzle's `insert`, so callers can pass either the root
 * `Db` or a transaction handle. Passing the transaction keeps the audit row and
 * the mutation it describes atomic: if the transaction rolls back, the audit row
 * is rolled back with it.
 */
export function writeAudit(db: Pick<Db, 'insert'>, entry: AuditEntry): void {
  db.insert(auditLog)
    .values({
      id: newId.audit(),
      actorUserId: entry.actorUserId,
      action: entry.action,
      subjectType: entry.subjectType,
      subjectId: entry.subjectId,
      detail: JSON.stringify(entry.detail ?? {}),
      createdAt: new Date().toISOString(),
    })
    .run();
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/crypto.test.ts tests/unit/rate-limit.test.ts`
Expected: PASS (10 tests).

- [ ] **Step 5: Commit**

```bash
git add src/core/ids.ts src/core/crypto.ts src/shared/errors.ts src/core/rate-limit.ts src/core/audit.ts tests/unit/crypto.test.ts tests/unit/rate-limit.test.ts
git commit -m "feat: add IDs, crypto, errors, rate limiting, and audit"
```

---

### Task 4: Sessions, API keys, RBAC, and the auth plugin

**Files:**
- Create: `src/shared/types.ts`, `src/core/rbac.ts`, `src/core/auth.ts`, `src/server/plugins/auth.ts`
- Test: `tests/unit/rbac.test.ts`, `tests/unit/auth.test.ts`, `tests/unit/auth-plugin.test.ts`

**Interfaces:**
- Consumes: `Db`, `crypto`, `ids`, `errors`, `db/schema`.
- Produces: `AuthUser`, `AuthResult`, `FactorySummary`, `Role`; `parseRole`, `resolveRole`, `atLeast`, `highestRole`, `canMerge`, `canApproveSpec`, `assertCanMerge`, `assertCanApproveSpec`; `login`, `createSession`, `deleteSession`, `validateSession`, `createApiKey`, `validateApiKey`, `revokeApiKey`, `hashUserPassword`; `registerAuth`, `getSessionToken`; Fastify decorators `request.auth`, `app.authenticate`, `app.authorizeFactory`.

- [ ] **Step 1: Write the failing RBAC test**

```ts
// tests/unit/rbac.test.ts
import { describe, expect, it } from 'vitest';
import {
  assertCanApproveSpec,
  assertCanMerge,
  canApproveSpec,
  canMerge,
  resolveRole,
} from '../../src/core/rbac';
import { AppError } from '../../src/shared/errors';
import type { Role } from '../../src/shared/types';

const human = { isAgent: false, actorType: 'USER' as const, roles: [] as Role[] };

describe('rbac', () => {
  it('prefers a factory role over a team role', () => {
    expect(resolveRole({ teamRole: 'EDITOR', factoryRole: 'VIEWER' })).toBe('VIEWER');
    expect(resolveRole({ teamRole: 'VIEWER', factoryRole: 'EDITOR' })).toBe('EDITOR');
  });

  it('uses the team role when no factory override exists', () => {
    expect(resolveRole({ teamRole: 'FACTORY_USER' })).toBe('FACTORY_USER');
    expect(resolveRole({})).toBeNull();
  });

  it('never allows agents to merge or approve specs', () => {
    const agent = { isAgent: true, actorType: 'AGENT' as const, roles: ['ADMIN' as const] };
    expect(canMerge(agent)).toBe(false);
    expect(canApproveSpec(agent)).toBe(false);
    expect(() => assertCanMerge(agent, 'ADMIN')).toThrow(AppError);
    expect(() => assertCanApproveSpec(agent, 'ADMIN')).toThrow(AppError);
  });

  it('requires at least Factory user for merge and spec approval', () => {
    expect(canMerge({ ...human, role: 'VIEWER' })).toBe(false);
    expect(canApproveSpec({ ...human, role: 'VIEWER' })).toBe(false);
    expect(canMerge({ ...human, role: 'FACTORY_USER' })).toBe(true);
    expect(canApproveSpec({ ...human, role: 'EDITOR' })).toBe(true);
  });

  it('denies when the resolved role is explicitly null', () => {
    const admin = { isAgent: false, actorType: 'USER' as const, roles: ['ADMIN' as const] };
    expect(canMerge({ ...admin, role: null })).toBe(false);
    expect(canApproveSpec({ ...admin, role: null })).toBe(false);
    expect(() => assertCanMerge(admin, null)).toThrow(AppError);
    expect(() => assertCanApproveSpec(admin, null)).toThrow(AppError);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/rbac.test.ts`
Expected: FAIL with "Cannot find module '../../src/core/rbac'".

- [ ] **Step 3: Implement shared types, RBAC, auth, and the plugin**

```ts
// src/shared/types.ts
export type Role = 'ADMIN' | 'EDITOR' | 'FACTORY_USER' | 'VIEWER';
export type ActorType = 'USER' | 'AGENT';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  isAgent: boolean;
  actorType: ActorType;
  roles: Role[];
}

export interface AuthResult {
  token: string;
  user: AuthUser;
}

export interface RoleInput {
  teamRole?: Role | null;
  factoryRole?: Role | null;
}

export interface FactorySummary {
  id: string;
  uid: string;
  teamId: string;
  name: string;
  alias: string;
  description: string;
  avatar: string;
  definitionMode: string;
}
```

```ts
// src/core/rbac.ts
import { AppError } from '../shared/errors';
import type { AuthUser, Role, RoleInput } from '../shared/types';

const ROLE_RANK: Record<Role, number> = {
  ADMIN: 4,
  EDITOR: 3,
  FACTORY_USER: 2,
  VIEWER: 1,
};

const ROLES = new Set<Role>(['ADMIN', 'EDITOR', 'FACTORY_USER', 'VIEWER']);

export function parseRole(value: string | null | undefined): Role | null {
  return value && ROLES.has(value as Role) ? (value as Role) : null;
}

export function resolveRole(input: RoleInput): Role | null {
  return input.factoryRole ?? input.teamRole ?? null;
}

export function atLeast(role: Role | null, minimum: Role): boolean {
  return role !== null && ROLE_RANK[role] >= ROLE_RANK[minimum];
}

export function highestRole(roles: Role[]): Role | null {
  return roles.reduce<Role | null>(
    (best, role) => (best === null || ROLE_RANK[role] > ROLE_RANK[best] ? role : best),
    null,
  );
}

type Actor = Pick<AuthUser, 'isAgent' | 'actorType' | 'roles'> & { role?: Role | null };

// `undefined` means "no resource-scoped role was supplied"; an explicit `null`
// means the caller resolved no role for this resource and must be denied.
function effectiveRole(actor: Actor): Role | null {
  return actor.role === undefined ? highestRole(actor.roles) : actor.role;
}

export function canMerge(actor: Actor): boolean {
  if (actor.isAgent || actor.actorType === 'AGENT') return false;
  return atLeast(effectiveRole(actor), 'FACTORY_USER');
}

export function canApproveSpec(actor: Actor): boolean {
  if (actor.isAgent || actor.actorType === 'AGENT') return false;
  return atLeast(effectiveRole(actor), 'FACTORY_USER');
}

export function assertCanMerge(actor: Actor, role: Role | null): void {
  if (!canMerge({ ...actor, role })) {
    throw new AppError('not_authorized', 'This identity cannot merge pull requests', 403);
  }
}

export function assertCanApproveSpec(actor: Actor, role: Role | null): void {
  if (!canApproveSpec({ ...actor, role })) {
    throw new AppError('not_authorized', 'This identity cannot approve specs', 403);
  }
}
```

```ts
// src/core/auth.ts
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { apiKeys, sessions, teamMemberships, users } from '../db/schema';
import type { ActorType, AuthResult, AuthUser, Role } from '../shared/types';
import { hashPassword, hashToken, newToken, verifyPassword } from './crypto';
import { newId } from './ids';
import { parseRole } from './rbac';

function loadRoles(db: Db, userId: string): Role[] {
  return db
    .select({ role: teamMemberships.role })
    .from(teamMemberships)
    .where(eq(teamMemberships.userId, userId))
    .all()
    .map((row) => parseRole(row.role))
    .filter((role): role is Role => role !== null);
}

function toAuthUser(
  row: typeof users.$inferSelect,
  roles: Role[],
  actorType: ActorType,
): AuthUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    isAgent: row.isAgent || actorType === 'AGENT',
    actorType,
    roles,
  };
}

export function login(db: Db, email: string, password: string): AuthResult | null {
  const row = db
    .select()
    .from(users)
    .where(eq(users.email, email.trim().toLowerCase()))
    .get();
  if (!row || !verifyPassword(password, row.passwordHash)) return null;
  const token = createSession(db, row.id);
  const actorType: ActorType = row.isAgent ? 'AGENT' : 'USER';
  return { token, user: toAuthUser(row, loadRoles(db, row.id), actorType) };
}

export function createSession(db: Db, userId: string): string {
  const token = newToken();
  const now = new Date();
  const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  db.insert(sessions)
    .values({
      id: newId.session(),
      tokenHash: hashToken(token),
      userId,
      createdAt: now.toISOString(),
      expiresAt: expires.toISOString(),
    })
    .run();
  return token;
}

export function deleteSession(db: Db, token: string): void {
  db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token))).run();
}

export function validateSession(db: Db, token: string): AuthUser | null {
  const row = db
    .select()
    .from(sessions)
    .where(eq(sessions.tokenHash, hashToken(token)))
    .get();
  if (!row) return null;
  if (new Date(row.expiresAt).getTime() <= Date.now()) {
    db.delete(sessions).where(eq(sessions.id, row.id)).run();
    return null;
  }
  const user = db.select().from(users).where(eq(users.id, row.userId)).get();
  if (!user) return null;
  const actorType: ActorType = user.isAgent ? 'AGENT' : 'USER';
  return toAuthUser(user, loadRoles(db, user.id), actorType);
}

export function createApiKey(
  db: Db,
  userId: string,
  name: string,
  actorType: ActorType = 'USER',
): { key: string; id: string } {
  const id = newId.apiKey();
  const key = `wf_${newToken()}`;
  db.insert(apiKeys)
    .values({
      id,
      userId,
      name,
      prefix: key.slice(0, 8),
      keyHash: hashToken(key),
      scopes: '[]',
      actorType,
      createdAt: new Date().toISOString(),
    })
    .run();
  return { key, id };
}

export function validateApiKey(db: Db, key: string): AuthUser | null {
  if (!key.startsWith('wf_')) return null;
  const row = db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, hashToken(key)))
    .get();
  if (!row) return null;
  db.update(apiKeys)
    .set({ lastUsedAt: new Date().toISOString() })
    .where(eq(apiKeys.id, row.id))
    .run();
  const user = db.select().from(users).where(eq(users.id, row.userId)).get();
  if (!user) return null;
  const actorType: ActorType = row.actorType === 'AGENT' ? 'AGENT' : 'USER';
  return toAuthUser(user, loadRoles(db, user.id), actorType);
}

export function revokeApiKey(db: Db, userId: string, keyId: string): boolean {
  const result = db
    .delete(apiKeys)
    .where(and(eq(apiKeys.id, keyId), eq(apiKeys.userId, userId)))
    .run();
  return result.changes > 0;
}

export function hashUserPassword(password: string): string {
  return hashPassword(password);
}
```

```ts
// src/server/plugins/auth.ts
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { factories, factoryMembers, teamMemberships } from '../../db/schema';
import { validateApiKey, validateSession } from '../../core/auth';
import { atLeast, parseRole, resolveRole } from '../../core/rbac';
import { AppError } from '../../shared/errors';
import type { AuthUser, FactorySummary, Role } from '../../shared/types';

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthUser | null;
  }
  interface FastifyInstance {
    authenticate: (request: FastifyRequest) => Promise<void>;
    authorizeFactory: (
      request: FastifyRequest,
      factoryUid: string,
      minimum?: Role,
    ) => Promise<{ factory: FactorySummary; role: Role }>;
  }
}

export function getSessionToken(request: FastifyRequest): string | null {
  const raw = request.cookies?.wf_session;
  if (!raw) return null;
  const unsigned = request.unsignCookie(raw);
  return unsigned.valid ? unsigned.value : null;
}

export function registerAuth(app: FastifyInstance, db: Db): void {
  app.decorateRequest('auth', null);

  app.decorate('authenticate', async (request: FastifyRequest) => {
    const header = request.headers.authorization;
    if (header?.startsWith('Bearer ')) {
      const key = header.slice('Bearer '.length).trim();
      const user = validateApiKey(db, key);
      if (!user) throw new AppError('authentication_required', 'Invalid API key', 401);
      request.auth = user;
      return;
    }

    const token = getSessionToken(request);
    if (!token) throw new AppError('authentication_required', 'Authentication required', 401);
    const user = validateSession(db, token);
    if (!user) throw new AppError('authentication_required', 'Session expired or invalid', 401);
    request.auth = user;
  });

  app.decorate(
    'authorizeFactory',
    async (request: FastifyRequest, factoryUid: string, minimum: Role = 'VIEWER') => {
      const auth = request.auth;
      if (!auth) throw new AppError('authentication_required', 'Authentication required', 401);

      const factory = db.select().from(factories).where(eq(factories.uid, factoryUid)).get();
      if (!factory) throw new AppError('resource_not_found', 'Factory not found', 404);

      const team = db
        .select()
        .from(teamMemberships)
        .where(
          and(
            eq(teamMemberships.teamId, factory.teamId),
            eq(teamMemberships.userId, auth.id),
          ),
        )
        .get();
      const member = db
        .select()
        .from(factoryMembers)
        .where(
          and(
            eq(factoryMembers.factoryId, factory.id),
            eq(factoryMembers.userId, auth.id),
          ),
        )
        .get();

      const role = resolveRole({
        teamRole: parseRole(team?.role),
        factoryRole: parseRole(member?.role),
      });
      if (!role || !atLeast(role, minimum)) {
        throw new AppError('not_authorized', 'You do not have access to this factory', 403);
      }
      return { factory, role };
    },
  );
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/rbac.test.ts`
Expected: PASS (5 tests in `tests/unit/rbac.test.ts`; `tests/unit/auth.test.ts` and `tests/unit/auth-plugin.test.ts` also cover session expiry and the missing-cookie-secret path).

- [ ] **Step 5: Commit**

```bash
git add src/shared/types.ts src/core/rbac.ts src/core/auth.ts src/server/plugins/auth.ts tests/unit/rbac.test.ts
git commit -m "feat: add sessions, API keys, RBAC, and auth plugin"
```

---

### Task 5: Idempotent demo seed

**Files:**
- Create: `src/core/seed.ts`
- Test: `tests/unit/seed.test.ts`

**Interfaces:**
- Consumes: `Db`, `hashUserPassword`.
- Produces: `seed(db: Db): void`; stable IDs `demoTeamId`, `demoFactoryIds`; four users, three factories, four team memberships, twelve factory memberships.

- [ ] **Step 1: Write the failing seed test**

```ts
// tests/unit/seed.test.ts
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { seed } from '../../src/core/seed';
import { createDb } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { factories, factoryMembers, teamMemberships, users } from '../../src/db/schema';

describe('seed', () => {
  it('is idempotent and creates the demo team, users, factories, and memberships', () => {
    const { sqlite, db } = createDb(':memory:');
    migrate(sqlite);
    seed(db);
    seed(db);

    expect(db.select().from(users).all()).toHaveLength(4);
    expect(db.select().from(factories).all()).toHaveLength(3);
    expect(db.select().from(teamMemberships).all()).toHaveLength(4);
    expect(db.select().from(factoryMembers).all()).toHaveLength(12);
    expect(db.select().from(users).where(eq(users.email, 'ada@acme.dev')).get()?.name).toBe(
      'Ada Lovelace',
    );
    expect(
      db.select().from(factories).where(eq(factories.uid, 'demo-payments')).get()?.name,
    ).toBe('Payments');
    sqlite.close();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/seed.test.ts`
Expected: FAIL with "Cannot find module '../../src/core/seed'".

- [ ] **Step 3: Implement the seed**

```ts
// src/core/seed.ts
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { factories, factoryMembers, teamMemberships, teams, users } from '../db/schema';
import type { Role } from '../shared/types';
import { hashUserPassword } from './auth';

export const demoTeamId = 'team_demo';
export const demoFactoryIds = {
  payments: 'fac_demo_payments',
  docs: 'fac_demo_docs',
  web: 'fac_demo_web',
} as const;

const demoUsers: Array<{
  id: string;
  name: string;
  email: string;
  role: Role;
  color: string;
}> = [
  { id: 'usr_ada', name: 'Ada Lovelace', email: 'ada@acme.dev', role: 'ADMIN', color: '#5B4BF5' },
  { id: 'usr_lin', name: 'Lin Chen', email: 'lin@acme.dev', role: 'EDITOR', color: '#2563EB' },
  { id: 'usr_sam', name: 'Sam Rivera', email: 'sam@acme.dev', role: 'FACTORY_USER', color: '#DB2777' },
  { id: 'usr_vic', name: 'Vic Owen', email: 'vic@acme.dev', role: 'VIEWER', color: '#059669' },
];

const demoFactories = [
  {
    id: demoFactoryIds.payments,
    uid: 'demo-payments',
    name: 'Payments',
    alias: 'payments',
    description: 'Ship payments changes with reviewed pull requests.',
  },
  {
    id: demoFactoryIds.docs,
    uid: 'demo-docs',
    name: 'Docs',
    alias: 'docs',
    description: 'Review-only documentation changes.',
  },
  {
    id: demoFactoryIds.web,
    uid: 'demo-web',
    name: 'Web',
    alias: 'web',
    description: 'Product changes with local UI verification.',
  },
] as const;

export function seed(db: Db): void {
  const timestamp = new Date().toISOString();
  db.insert(teams)
    .values({ id: demoTeamId, name: 'Acme', slug: 'acme', createdAt: timestamp })
    .onConflictDoNothing()
    .run();

  const userIds = new Map<string, string>();
  for (const user of demoUsers) {
    const existing = db.select().from(users).where(eq(users.email, user.email)).get();
    const userId = existing?.id ?? user.id;
    userIds.set(user.email, userId);

    if (!existing) {
      db.insert(users)
        .values({
          id: user.id,
          name: user.name,
          email: user.email,
          passwordHash: hashUserPassword('factory'),
          avatarColor: user.color,
          isAgent: false,
          createdAt: timestamp,
        })
        .run();
    }

    db.insert(teamMemberships)
      .values({ teamId: demoTeamId, userId, role: user.role })
      .onConflictDoNothing()
      .run();
  }

  for (const factory of demoFactories) {
    db.insert(factories)
      .values({
        id: factory.id,
        uid: factory.uid,
        teamId: demoTeamId,
        name: factory.name,
        alias: factory.alias,
        description: factory.description,
        avatar: factory.alias,
        definitionMode: 'WARP',
        credentialStrategy: 'EXECUTOR',
        settings: JSON.stringify({ specApproval: 'required' }),
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .onConflictDoNothing()
      .run();

    for (const user of demoUsers) {
      const userId = userIds.get(user.email);
      if (!userId) throw new Error(`missing seeded user ${user.email}`);
      db.insert(factoryMembers)
        .values({ factoryId: factory.id, userId, role: user.role })
        .onConflictDoNothing()
        .run();
    }
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/unit/seed.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/seed.ts tests/unit/seed.test.ts
git commit -m "feat: add idempotent demo seed"
```

---

### Task 6: Fastify app, health, auth routes, API keys, and factories

**Files:**
- Create: `src/server/plugins/errors.ts`, `src/server/plugins/security.ts`, `src/server/routes/health.ts`, `src/server/routes/auth.ts`, `src/server/routes/api-keys.ts`, `src/server/routes/factories.ts`, `src/server/app.ts`, `src/server/index.ts`
- Modify: `src/shared/config.ts` (add the `host` field parsed from `HOST`, default `127.0.0.1`)
- Test: `tests/api/helpers.ts`, `tests/api/health.test.ts`, `tests/api/auth.test.ts`, `tests/api/factories.test.ts`

**Interfaces:**
- Consumes: `ensureRuntimeSecrets`, `loadConfig`, `createDb`, `migrate`, `seed`, `registerAuth`, `getSessionToken`, `login`, `validateSession`, `deleteSession`, `createApiKey`, `revokeApiKey`, `writeAudit`, `createRateLimiter`.
- Produces: `buildApp({ db, sqlite, config }): Promise<FastifyInstance>`; `GET /api/health`; `POST /api/app/login`; `POST /api/app/logout`; `GET /api/app/me`; `GET|POST|DELETE /api/app/api-keys`; `GET /api/app/factories`; `GET /api/app/factories/:uid`.

- [ ] **Step 1: Implement the error, security, health, and route modules**

```ts
// src/server/plugins/errors.ts
import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { AppError, errorResponse } from '../../shared/errors';

export function registerErrorHandling(app: FastifyInstance): void {
  app.setNotFoundHandler((_request, reply) => {
    reply.status(404).send(errorResponse(new AppError('resource_not_found', 'Route not found', 404)));
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      reply
        .status(400)
        .send(errorResponse(new AppError('invalid_request', 'Invalid request', 400, error.flatten())));
      return;
    }
    if (error instanceof AppError) {
      reply.status(error.statusCode).send(errorResponse(error));
      return;
    }
    request.log.error({ err: error }, 'unhandled error');
    reply.status(500).send(errorResponse(new AppError('internal_error', 'Internal server error', 500)));
  });
}
```

```ts
// src/server/plugins/security.ts
import type { FastifyInstance } from 'fastify';
import { AppError } from '../../shared/errors';

export function registerSecurity(app: FastifyInstance, appUrl: string): void {
  app.addHook('onRequest', async (request) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return;
    if (!request.cookies?.wf_session) return;
    const origin = request.headers.origin;
    if (origin && origin !== appUrl) {
      throw new AppError('not_authorized', 'Cross-origin request rejected', 403);
    }
  });

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'same-origin');
    reply.header('x-request-id', request.id);
  });
}
```

```ts
// src/server/routes/health.ts
import type { FastifyInstance } from 'fastify';
import type { Sqlite } from '../../db/client';
import type { RuntimeConfig } from '../../shared/config';

export function createHealthRoutes(deps: { sqlite: Sqlite; config: RuntimeConfig }) {
  return async function healthRoutes(app: FastifyInstance): Promise<void> {
    app.get('/api/health', async (_request, reply) => {
      let dbStatus: 'ok' | 'error' = 'ok';
      try {
        deps.sqlite.prepare('select 1').get();
      } catch {
        dbStatus = 'error';
      }
      if (dbStatus === 'error') reply.status(503);

      return {
        status: dbStatus === 'ok' ? 'ok' : 'degraded',
        db: dbStatus,
        worker: 'idle',
        scheduler: 'idle',
        demoMode: deps.config.demoMode,
        harnesses: {
          demo: 'available',
          openai: deps.config.openaiApiKey ? 'configured' : 'unavailable',
          anthropic: deps.config.anthropicApiKey ? 'configured' : 'unavailable',
          'claude-code': 'unknown',
          codex: 'unknown',
        },
        time: new Date().toISOString(),
      };
    });
  };
}
```

```ts
// src/server/routes/auth.ts
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../../db/client';
import { deleteSession, login, validateSession } from '../../core/auth';
import { writeAudit } from '../../core/audit';
import { createRateLimiter } from '../../core/rate-limit';
import type { RuntimeConfig } from '../../shared/config';
import { AppError } from '../../shared/errors';
import { getSessionToken } from '../plugins/auth';

const LoginBody = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export function createAuthRoutes(deps: { db: Db; config: RuntimeConfig }) {
  const limiter = createRateLimiter({ limit: 5, windowMs: 60_000 });

  return async function authRoutes(app: FastifyInstance): Promise<void> {
    app.post('/api/app/login', async (request, reply) => {
      const body = LoginBody.parse(request.body);
      const key = `${request.ip}:${body.email.toLowerCase()}`;
      const gate = limiter.check(key);
      if (!gate.allowed) {
        reply.header('retry-after', String(gate.retryAfterSeconds));
        throw new AppError('invalid_request', 'Too many login attempts', 429);
      }

      const result = login(deps.db, body.email, body.password);
      if (!result) {
        limiter.fail(key);
        throw new AppError('authentication_required', 'Invalid email or password', 401);
      }

      limiter.reset(key);
      writeAudit(deps.db, {
        actorUserId: result.user.id,
        action: 'auth.login',
        subjectType: 'user',
        subjectId: result.user.id,
      });
      reply.setCookie('wf_session', result.token, {
        signed: true,
        httpOnly: true,
        sameSite: 'lax',
        secure: deps.config.appUrl.startsWith('https://'),
        path: '/',
        maxAge: 7 * 24 * 60 * 60,
      });
      return { user: result.user };
    });

    app.post('/api/app/logout', async (request, reply) => {
      const token = getSessionToken(request);
      if (token) {
        const user = validateSession(deps.db, token);
        deleteSession(deps.db, token);
        if (user) {
          writeAudit(deps.db, {
            actorUserId: user.id,
            action: 'auth.logout',
            subjectType: 'user',
            subjectId: user.id,
          });
        }
      }
      reply.clearCookie('wf_session', { path: '/' });
      return { ok: true };
    });

    app.get('/api/app/me', { preHandler: app.authenticate }, async (request) => ({
      user: request.auth,
    }));
  };
}
```

```ts
// src/server/routes/api-keys.ts
import { desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createApiKey, revokeApiKey } from '../../core/auth';
import { writeAudit } from '../../core/audit';
import { atLeast, highestRole } from '../../core/rbac';
import type { Db } from '../../db/client';
import { apiKeys } from '../../db/schema';
import { AppError } from '../../shared/errors';

const CreateKeyBody = z.object({
  name: z.string().trim().min(1).max(80),
  actorType: z.enum(['USER', 'AGENT']).default('USER'),
});

export function createApiKeyRoutes(deps: { db: Db }) {
  return async function apiKeyRoutes(app: FastifyInstance): Promise<void> {
    app.post('/api/app/api-keys', { preHandler: app.authenticate }, async (request, reply) => {
      const user = request.auth;
      if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
      const body = CreateKeyBody.parse(request.body);

      if (body.actorType === 'AGENT' && !atLeast(highestRole(user.roles), 'EDITOR')) {
        throw new AppError('not_authorized', 'Only Admin or Editor can create agent keys', 403);
      }

      const created = createApiKey(deps.db, user.id, body.name, body.actorType);
      writeAudit(deps.db, {
        actorUserId: user.id,
        action: 'api_key.create',
        subjectType: 'api_key',
        subjectId: created.id,
        detail: { name: body.name, actorType: body.actorType },
      });
      reply.status(201);
      return { id: created.id, key: created.key, name: body.name, actorType: body.actorType };
    });

    app.get('/api/app/api-keys', { preHandler: app.authenticate }, async (request) => {
      const user = request.auth;
      if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
      const keys = deps.db
        .select({
          id: apiKeys.id,
          name: apiKeys.name,
          prefix: apiKeys.prefix,
          actorType: apiKeys.actorType,
          lastUsedAt: apiKeys.lastUsedAt,
          createdAt: apiKeys.createdAt,
        })
        .from(apiKeys)
        .where(eq(apiKeys.userId, user.id))
        .orderBy(desc(apiKeys.createdAt))
        .all();
      return { keys };
    });

    app.delete<{ Params: { id: string } }>(
      '/api/app/api-keys/:id',
      { preHandler: app.authenticate },
      async (request) => {
        const user = request.auth;
        if (!user) throw new AppError('authentication_required', 'Authentication required', 401);
        const revoked = revokeApiKey(deps.db, user.id, request.params.id);
        if (!revoked) throw new AppError('resource_not_found', 'API key not found', 404);
        writeAudit(deps.db, {
          actorUserId: user.id,
          action: 'api_key.revoke',
          subjectType: 'api_key',
          subjectId: request.params.id,
        });
        return { ok: true };
      },
    );
  };
}
```

```ts
// src/server/routes/factories.ts
import { asc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { parseRole, resolveRole } from '../../core/rbac';
import type { Db } from '../../db/client';
import { factories, factoryMembers, teamMemberships } from '../../db/schema';
import { AppError } from '../../shared/errors';
import type { Role } from '../../shared/types';

export function createFactoryRoutes(deps: { db: Db }) {
  return async function factoryRoutes(app: FastifyInstance): Promise<void> {
    app.get('/api/app/factories', { preHandler: app.authenticate }, async (request) => {
      const user = request.auth;
      if (!user) throw new AppError('authentication_required', 'Authentication required', 401);

      const memberships = deps.db
        .select()
        .from(teamMemberships)
        .where(eq(teamMemberships.userId, user.id))
        .all();
      const teamIds = memberships.map((row) => row.teamId);
      if (!teamIds.length) return { factories: [] };

      const teamRoles = new Map(memberships.map((row) => [row.teamId, parseRole(row.role)]));
      const rows = deps.db
        .select()
        .from(factories)
        .where(inArray(factories.teamId, teamIds))
        .orderBy(asc(factories.name))
        .all();
      const memberRows = deps.db
        .select()
        .from(factoryMembers)
        .where(eq(factoryMembers.userId, user.id))
        .all();
      const factoryRoles = new Map(
        memberRows.map((row) => [row.factoryId, parseRole(row.role)]),
      );

      const visible: Array<(typeof rows)[number] & { role: Role }> = [];
      for (const factory of rows) {
        const role = resolveRole({
          teamRole: teamRoles.get(factory.teamId),
          factoryRole: factoryRoles.get(factory.id),
        });
        if (role) visible.push({ ...factory, role });
      }
      return { factories: visible };
    });

    app.get<{ Params: { uid: string } }>(
      '/api/app/factories/:uid',
      { preHandler: app.authenticate },
      async (request) => {
        const { factory, role } = await app.authorizeFactory(request, request.params.uid, 'VIEWER');
        return { factory, role };
      },
    );
  };
}
```

- [ ] **Step 2: Implement the app factory and process bootstrap**

```ts
// src/server/app.ts
import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Db, Sqlite } from '../db/client';
import type { RuntimeConfig } from '../shared/config';
import { registerAuth } from './plugins/auth';
import { registerErrorHandling } from './plugins/errors';
import { registerSecurity } from './plugins/security';
import { createApiKeyRoutes } from './routes/api-keys';
import { createAuthRoutes } from './routes/auth';
import { createFactoryRoutes } from './routes/factories';
import { createHealthRoutes } from './routes/health';

export interface AppDeps {
  db: Db;
  sqlite: Sqlite;
  config: RuntimeConfig;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: deps.config.env !== 'test',
    trustProxy: deps.config.trustProxy,
  });

  await app.register(cookie, { secret: deps.config.sessionSecret });
  registerErrorHandling(app);
  registerSecurity(app, deps.config.appUrl);
  registerAuth(app, deps.db);

  await app.register(createHealthRoutes({ sqlite: deps.sqlite, config: deps.config }));
  await app.register(createAuthRoutes(deps));
  await app.register(createApiKeyRoutes(deps));
  await app.register(createFactoryRoutes(deps));

  return app;
}
```

```ts
// src/server/index.ts
import { mkdirSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { ensureRuntimeSecrets, loadConfig } from '../shared/config';
import { createDb } from '../db/client';
import { migrate } from '../db/migrate';
import { seed } from '../core/seed';
import { buildApp } from './app';

try {
  loadEnvFile();
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

async function main() {
  const config = ensureRuntimeSecrets(loadConfig());
  mkdirSync(config.dataDir, { recursive: true });

  const { sqlite, db } = createDb(config.dbPath);
  migrate(sqlite);
  if (config.demoMode) seed(db);

  const app = await buildApp({ db, sqlite, config });
  const shutdown = async () => {
    await app.close();
    sqlite.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    { port: config.port, db: config.dbPath, demoMode: config.demoMode },
    'factory api started',
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
```

- [ ] **Step 3: Write the API test helpers and tests**

```ts
// tests/api/helpers.ts
import type { FastifyInstance } from 'fastify';
import { seed } from '../../src/core/seed';
import { createDb, type Db, type Sqlite } from '../../src/db/client';
import { migrate } from '../../src/db/migrate';
import { buildApp } from '../../src/server/app';
import { loadConfig, type RuntimeConfig } from '../../src/shared/config';

const testKey = Buffer.alloc(32, 7).toString('base64');

export function testConfig(): RuntimeConfig {
  const config = loadConfig({
    NODE_ENV: 'test',
    DEMO_MODE: 'true',
    DATABASE_URL: 'file::memory:',
    SESSION_SECRET: 'test-session-secret-1234',
    FACTORY_SECRET_KEY: testKey,
  });
  if (!config.sessionSecret || !config.secretKey) throw new Error('test secrets missing');
  return { ...config, sessionSecret: config.sessionSecret, secretKey: config.secretKey };
}

export interface TestContext {
  app: FastifyInstance;
  db: Db;
  sqlite: Sqlite;
}

export async function makeApp(): Promise<TestContext> {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  seed(db);
  const app = await buildApp({ db, sqlite, config: testConfig() });
  return { app, db, sqlite };
}

export async function loginAs(app: FastifyInstance, email: string): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/app/login',
    payload: { email, password: 'factory' },
  });
  if (response.statusCode !== 200) {
    throw new Error(`login failed for ${email}: ${response.statusCode} ${response.body}`);
  }
  const setCookie = response.headers['set-cookie'];
  const cookie = setCookie ? String(setCookie).split(';')[0] : '';
  if (!cookie) throw new Error('missing session cookie');
  return cookie;
}

export async function closeApp(ctx: TestContext): Promise<void> {
  await ctx.app.close();
  ctx.sqlite.close();
}
```

```ts
// tests/api/health.test.ts
import { afterEach, describe, expect, it } from 'vitest';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const apps: TestContext[] = [];

afterEach(async () => {
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
});

describe('health and security', () => {
  it('reports database and worker health', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const response = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: 'ok',
      db: 'ok',
      worker: 'idle',
      scheduler: 'idle',
      demoMode: true,
    });
  });

  it('returns the error envelope for unknown routes', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const response = await ctx.app.inject({ method: 'GET', url: '/api/nope' });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('resource_not_found');
  });

  it('rejects a cookie mutation from a foreign origin without deleting the session', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');
    const blocked = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/logout',
      headers: { cookie, origin: 'https://evil.example' },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe('not_authorized');

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/me',
      headers: { cookie },
    });
    expect(me.statusCode).toBe(200);
  });
});
```

```ts
// tests/api/auth.test.ts
import { afterEach, describe, expect, it } from 'vitest';
import { auditLog, sessions } from '../../src/db/schema';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const apps: TestContext[] = [];

afterEach(async () => {
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
});

describe('auth API', () => {
  it('logs in with a demo user and returns the current user', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/me',
      headers: { cookie },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({
      email: 'ada@acme.dev',
      actorType: 'USER',
      isAgent: false,
    });
    expect(me.json().user.roles).toContain('ADMIN');
  });

  it('rejects invalid credentials and missing sessions', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const bad = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/login',
      payload: { email: 'ada@acme.dev', password: 'wrong' },
    });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().error.code).toBe('authentication_required');

    const me = await ctx.app.inject({ method: 'GET', url: '/api/app/me' });
    expect(me.statusCode).toBe(401);
    expect(me.json().error.code).toBe('authentication_required');
  });

  it('rate limits the sixth failed login in a minute', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    for (let index = 0; index < 5; index += 1) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/app/login',
        payload: { email: 'ada@acme.dev', password: 'wrong' },
      });
      expect(response.statusCode).toBe(401);
    }

    const blocked = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/login',
      payload: { email: 'ada@acme.dev', password: 'wrong' },
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
    expect(blocked.json().error.message).toMatch(/too many/i);
  });

  it('creates, authenticates, and revokes an agent API key', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/api-keys',
      headers: { cookie },
      payload: { name: 'ci-agent', actorType: 'AGENT' },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json() as { id: string; key: string };
    expect(body.key).toMatch(/^wf_/);

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/me',
      headers: { authorization: `Bearer ${body.key}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({
      email: 'ada@acme.dev',
      actorType: 'AGENT',
      isAgent: true,
    });

    const revoked = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/app/api-keys/${body.id}`,
      headers: { cookie },
    });
    expect(revoked.statusCode).toBe(200);

    const rejected = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/me',
      headers: { authorization: `Bearer ${body.key}` },
    });
    expect(rejected.statusCode).toBe(401);

    const actions = ctx.db.select().from(auditLog).all().map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(['api_key.create', 'api_key.revoke']));
  });

  it('revokes the session on logout', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const logout = await ctx.app.inject({
      method: 'POST',
      url: '/api/app/logout',
      headers: { cookie },
    });
    expect(logout.statusCode).toBe(200);

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/me',
      headers: { cookie },
    });
    expect(me.statusCode).toBe(401);
  });

  it('rejects an expired session', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    ctx.db.update(sessions).set({ expiresAt: new Date(0).toISOString() }).run();

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/me',
      headers: { cookie },
    });
    expect(me.statusCode).toBe(401);
    expect(me.json().error.code).toBe('authentication_required');
  });
});
```

```ts
// tests/api/factories.test.ts
import { afterEach, describe, expect, it } from 'vitest';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const apps: TestContext[] = [];

afterEach(async () => {
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
});

describe('factories API', () => {
  it('lists factories with the resolved role', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    const factories = response.json().factories as Array<{
      uid: string;
      name: string;
      role: string;
    }>;
    expect(factories).toHaveLength(3);
    expect(factories.find((factory) => factory.uid === 'demo-payments')).toMatchObject({
      name: 'Payments',
      role: 'ADMIN',
    });
  });

  it('returns factory detail and hides unknown factories', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'ada@acme.dev');

    const detail = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories/demo-payments',
      headers: { cookie },
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({ factory: { name: 'Payments' }, role: 'ADMIN' });

    const missing = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories/nope',
      headers: { cookie },
    });
    expect(missing.statusCode).toBe(404);
  });

  it('returns the viewer role for Vic and requires authentication', async () => {
    const ctx = await makeApp();
    apps.push(ctx);
    const cookie = await loginAs(ctx.app, 'vic@acme.dev');

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/app/factories',
      headers: { cookie },
    });
    const factories = response.json().factories as Array<{ role: string }>;
    expect(factories.every((factory) => factory.role === 'VIEWER')).toBe(true);

    const anonymous = await ctx.app.inject({ method: 'GET', url: '/api/app/factories' });
    expect(anonymous.statusCode).toBe(401);
  });
});
```

- [ ] **Step 4: Run the unit and API tests**

Run: `npx vitest run tests/unit tests/api`
Expected: PASS for config, DB, crypto, rate limit, RBAC, seed, health, auth, and factories tests.

- [ ] **Step 5: Commit**

```bash
git add src/server tests/api
git commit -m "feat: add Fastify app, auth routes, API keys, and factory API"
```

---

**Implementation sync notes (Task 6 review rounds — the code on the branch is authoritative):**

- `Config` gained `host` (from `HOST`, default `127.0.0.1`) and `trustProxy` (from `TRUST_PROXY`, default `false`). `trustProxy` is `false` by default so the per-IP login rate limit cannot be defeated with a spoofed `X-Forwarded-For`; set `TRUST_PROXY=true` only behind a proxy you control.
- Login, logout, and API-key mutations write their audit row inside the same transaction as the state change.
- `authorizeFactory` projects a `FactorySummary` (`id`, `uid`, `teamId`, `name`, `alias`, `description`, `avatar`, `definitionMode`) plus the resolved role; the full factory row never leaves the plugin.
- `GET /api/app/factories` lists the user's team factories plus any factory they hold an explicit membership in.
- Fastify's own 4xx errors render in the standard envelope as `400 invalid_request` instead of `500 internal_error`.

---

### Task 7: React shell, login, factory list, and E2E

**Files:**
- Create: `src/web/main.tsx`, `src/web/App.tsx`, `src/web/styles/tokens.css`, `src/web/vite-env.d.ts`, `src/web/lib/api.ts`, `src/web/components/AppShell.tsx`, `src/web/components/DemoBanner.tsx`, `src/web/routes/Login.tsx`, `src/web/routes/Home.tsx`, `src/web/routes/Factory.tsx`
- Test: `tests/e2e/login.spec.ts`

**Interfaces:**
- Consumes: `GET /api/app/me`, `POST /api/app/login`, `POST /api/app/logout`, `GET /api/app/factories`, `GET /api/app/factories/:uid`.
- Produces: `/login`, `/`, `/factories/:uid`; demo user cards; role-aware shell; local demo banner.

- [ ] **Step 1: Write the failing E2E test**

```ts
// tests/e2e/login.spec.ts
import { expect, test } from '@playwright/test';

test('Ada can log in, see factories, and log out', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: /Ada Lovelace/ }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'Waiting on you' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Payments' })).toBeVisible();
  await expect(page.getByText('Local demo — data stays on this machine.')).toBeVisible();

  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test('Vic sees the viewer role', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: /Vic Owen/ }).click();

  await expect(page).toHaveURL(/\/$/);
  const header = page.getByRole('banner');
  await expect(header.getByText('Vic Owen')).toBeVisible();
  await expect(header.getByText('Viewer', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Payments' })).toBeVisible();
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm run setup:browsers && npx playwright test tests/e2e/login.spec.ts`
Expected: FAIL because `/login` does not exist yet.

- [ ] **Step 3: Implement the web app**

```tsx
// src/web/main.tsx
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import './styles/tokens.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
});

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
```

```css
/* src/web/styles/tokens.css */
@import "tailwindcss";

:root {
  --canvas: #f6f6f7;
  --panel: #ffffff;
  --ink: #131316;
  --muted: #6b6b76;
  --hairline: #e7e7ea;
  --accent: #5b4bf5;
  --violet: #8b5cf6;
  --success: #059669;
  --danger: #dc2626;
  --radius: 12px;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  background: var(--canvas);
  color: var(--ink);
  font-family: Inter, ui-sans-serif, system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
}

.mono { font-family: "JetBrains Mono", ui-monospace, monospace; }

.dot-grid {
  background-image: radial-gradient(var(--hairline) 1px, transparent 1px);
  background-size: 18px 18px;
}

:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
```

```ts
// src/web/vite-env.d.ts
/// <reference types="vite/client" />
```

```ts
// src/web/lib/api.ts
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');

  const response = await fetch(path, { ...init, credentials: 'include', headers });
  const body = (await response.json().catch(() => null)) as
    | { error?: { code?: string; message?: string; details?: unknown } }
    | T
    | null;

  if (!response.ok) {
    const error = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiError(
      response.status,
      error?.code ?? 'internal_error',
      error?.message ?? `Request failed: ${response.status}`,
      error?.details ?? {},
    );
  }
  return body as T;
}

export function roleLabel(role: string): string {
  const labels: Record<string, string> = {
    ADMIN: 'Admin',
    EDITOR: 'Editor',
    FACTORY_USER: 'Factory user',
    VIEWER: 'Viewer',
  };
  return labels[role] ?? role;
}

export interface User {
  id: string;
  name: string;
  email: string;
  isAgent: boolean;
  actorType: 'USER' | 'AGENT';
  roles: string[];
}

export interface Factory {
  id: string;
  uid: string;
  name: string;
  alias: string;
  description: string;
  avatar: string;
  definitionMode: string;
}

export interface FactoryWithRole extends Factory {
  role: string;
}
```

```tsx
// src/web/App.tsx
import { useQuery } from '@tanstack/react-query';
import { Navigate, Route, Routes } from 'react-router-dom';
import { api, type User } from './lib/api';
import FactoryPage from './routes/Factory';
import Home from './routes/Home';
import Login from './routes/Login';

export default function App() {
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api<{ user: User }>('/api/app/me'),
  });

  if (me.isLoading) {
    return (
      <div className="grid min-h-screen place-items-center text-sm text-[var(--muted)]">
        Loading…
      </div>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={me.data ? <Navigate to="/" replace /> : <Login />} />
      <Route path="/" element={me.data ? <Home /> : <Navigate to="/login" replace />} />
      <Route
        path="/factories/:uid"
        element={me.data ? <FactoryPage /> : <Navigate to="/login" replace />}
      />
      <Route path="*" element={<Navigate to={me.data ? '/' : '/login'} replace />} />
    </Routes>
  );
}
```

```tsx
// src/web/components/DemoBanner.tsx
export default function DemoBanner() {
  return (
    <div className="flex items-center gap-2 border-b border-[var(--hairline)] bg-[#f0eeff] px-4 py-2 text-xs text-[var(--muted)]">
      <span className="mono rounded-full bg-[var(--accent)] px-2 py-0.5 text-[10px] uppercase tracking-[0.15em] text-white">
        Demo
      </span>
      <span>Local demo — data stays on this machine.</span>
    </div>
  );
}
```

```tsx
// src/web/components/AppShell.tsx
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, roleLabel, type User } from '../lib/api';
import DemoBanner from './DemoBanner';

export default function AppShell({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api<{ user: User }>('/api/app/me'),
  });
  const logout = useMutation({
    mutationFn: () => api<{ ok: boolean }>('/api/app/logout', { method: 'POST' }),
    onSuccess: () => queryClient.clear(),
  });

  const user = me.data?.user;
  const role = user?.roles[0] ?? 'VIEWER';

  return (
    <div className="min-h-screen">
      <DemoBanner />
      <header className="flex h-14 items-center justify-between border-b border-[var(--hairline)] bg-[var(--panel)] px-6">
        <Link to="/" className="font-semibold tracking-tight">
          Factory
        </Link>
        <div className="flex items-center gap-3">
          {user && (
            <span className="hidden text-sm text-[var(--muted)] sm:inline">
              {user.name}
              <span className="mono ml-2 rounded-full border border-[var(--hairline)] px-2 py-0.5 text-[10px] uppercase tracking-[0.12em]">
                {roleLabel(role)}
              </span>
            </span>
          )}
          <button
            type="button"
            onClick={() => logout.mutate()}
            className="rounded-lg border border-[var(--hairline)] px-3 py-1.5 text-sm hover:bg-[var(--canvas)]"
          >
            Log out
          </button>
        </div>
      </header>
      {children}
    </div>
  );
}
```

```tsx
// src/web/routes/Login.tsx
import { useMutation, useQueryClient } from '@tanstack/react-query';
import DemoBanner from '../components/DemoBanner';
import { api, ApiError, type User } from '../lib/api';

const demoUsers = [
  { name: 'Ada Lovelace', email: 'ada@acme.dev', role: 'Admin' },
  { name: 'Lin Chen', email: 'lin@acme.dev', role: 'Editor' },
  { name: 'Sam Rivera', email: 'sam@acme.dev', role: 'Factory user' },
  { name: 'Vic Owen', email: 'vic@acme.dev', role: 'Viewer' },
];

export default function Login() {
  const queryClient = useQueryClient();
  const login = useMutation({
    mutationFn: (email: string) =>
      api<{ user: User }>('/api/app/login', {
        method: 'POST',
        body: JSON.stringify({ email, password: 'factory' }),
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(['me'], data);
      void queryClient.invalidateQueries({ queryKey: ['factories'] });
    },
  });

  return (
    <div className="min-h-screen">
      <DemoBanner />
      <main className="dot-grid grid min-h-[calc(100vh-37px)] place-items-center p-6">
        <section className="w-full max-w-lg rounded-2xl border border-[var(--hairline)] bg-[var(--panel)] p-8 shadow-sm">
          <p className="mono text-xs uppercase tracking-[0.2em] text-[var(--muted)]">Local demo</p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight">Sign in to Factory</h1>
          <p className="mt-2 text-sm text-[var(--muted)]">
            Choose a demo account to test permissions. Password: <span className="mono">factory</span>
          </p>
          <div className="mt-6 grid gap-2">
            {demoUsers.map((user) => (
              <button
                key={user.email}
                type="button"
                onClick={() => login.mutate(user.email)}
                disabled={login.isPending}
                className="flex items-center justify-between rounded-xl border border-[var(--hairline)] px-4 py-3 text-left hover:bg-[var(--canvas)] disabled:opacity-60"
              >
                <span>
                  <span className="font-medium">{user.name}</span>
                  <span className="mono ml-2 text-xs text-[var(--muted)]">{user.email}</span>
                </span>
                <span className="mono text-xs text-[var(--muted)]">{user.role}</span>
              </button>
            ))}
          </div>
          {login.isError && (
            <p className="mt-4 text-sm text-[var(--danger)]">
              {login.error instanceof ApiError ? login.error.message : 'Login failed'}
            </p>
          )}
        </section>
      </main>
    </div>
  );
}
```

```tsx
// src/web/routes/Home.tsx
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import AppShell from '../components/AppShell';
import { api, roleLabel, type FactoryWithRole } from '../lib/api';

export default function Home() {
  const factories = useQuery({
    queryKey: ['factories'],
    queryFn: () => api<{ factories: FactoryWithRole[] }>('/api/app/factories'),
  });

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-8">
        <p className="mono text-xs uppercase tracking-[0.2em] text-[var(--muted)]">Overview</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Waiting on you</h1>
        <p className="mt-2 max-w-2xl text-sm text-[var(--muted)]">
          Questions, spec reviews, and pull requests that need a person. Phase 1 lays the
          foundation; attention items arrive with the orchestrator.
        </p>

        {factories.isLoading && (
          <p className="mt-8 text-sm text-[var(--muted)]">Loading factories…</p>
        )}
        {factories.isError && (
          <p className="mt-8 text-sm text-[var(--danger)]">Could not load factories.</p>
        )}
        {factories.data?.factories.length === 0 && (
          <p className="mt-8 text-sm text-[var(--muted)]">No factories yet.</p>
        )}

        {factories.data && factories.data.factories.length > 0 && (
          <section className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {factories.data.factories.map((factory) => (
              <Link
                key={factory.id}
                to={`/factories/${factory.uid}`}
                className="group rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5 hover:border-[var(--accent)]"
              >
                <div className="flex items-center justify-between">
                  <p className="mono text-[10px] uppercase tracking-[0.2em] text-[var(--muted)]">
                    Factory
                  </p>
                  <span className="mono rounded-full border border-[var(--hairline)] px-2 py-0.5 text-[10px] uppercase tracking-[0.12em] text-[var(--muted)]">
                    {roleLabel(factory.role)}
                  </span>
                </div>
                <h2 className="mt-3 font-medium group-hover:text-[var(--accent)]">
                  {factory.name}
                </h2>
                <p className="mt-1 text-sm text-[var(--muted)]">{factory.description}</p>
              </Link>
            ))}
          </section>
        )}
      </main>
    </AppShell>
  );
}
```

```tsx
// src/web/routes/Factory.tsx
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import AppShell from '../components/AppShell';
import { api, roleLabel, type Factory } from '../lib/api';

export default function FactoryPage() {
  const { uid } = useParams();
  const factory = useQuery({
    queryKey: ['factory', uid],
    queryFn: () => api<{ factory: Factory; role: string }>(`/api/app/factories/${uid}`),
    enabled: Boolean(uid),
  });

  return (
    <AppShell>
      <main className="mx-auto max-w-5xl p-8">
        {factory.isLoading && (
          <p className="text-sm text-[var(--muted)]">Loading factory…</p>
        )}
        {factory.isError && (
          <p className="text-sm text-[var(--danger)]">Factory not found or unavailable.</p>
        )}
        {factory.data && (
          <>
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="mono text-xs uppercase tracking-[0.2em] text-[var(--muted)]">
                  Factory
                </p>
                <h1 className="mt-2 text-3xl font-semibold tracking-tight">
                  {factory.data.factory.name}
                </h1>
                <p className="mt-2 max-w-2xl text-sm text-[var(--muted)]">
                  {factory.data.factory.description}
                </p>
              </div>
              <span className="mono rounded-full border border-[var(--hairline)] bg-[var(--panel)] px-3 py-1 text-xs uppercase tracking-[0.12em] text-[var(--muted)]">
                {roleLabel(factory.data.role)}
              </span>
            </div>

            <section className="mt-8 grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                <p className="mono text-[10px] uppercase tracking-[0.2em] text-[var(--muted)]">
                  Alias
                </p>
                <p className="mono mt-2 text-sm">{factory.data.factory.alias}</p>
              </div>
              <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                <p className="mono text-[10px] uppercase tracking-[0.2em] text-[var(--muted)]">
                  Definition
                </p>
                <p className="mt-2 text-sm">{factory.data.factory.definitionMode}</p>
              </div>
              <div className="rounded-xl border border-[var(--hairline)] bg-[var(--panel)] p-5">
                <p className="mono text-[10px] uppercase tracking-[0.2em] text-[var(--muted)]">
                  Next
                </p>
                <p className="mt-2 text-sm text-[var(--muted)]">
                  Agents and work items arrive in Phase 2.
                </p>
              </div>
            </section>
          </>
        )}
      </main>
    </AppShell>
  );
}
```

- [ ] **Step 4: Run the E2E test**

Run: `npx playwright test tests/e2e/login.spec.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/web tests/e2e/login.spec.ts
git commit -m "feat: add login, app shell, and factory list"
```

---

### Task 8: Production static serving and smoke test

**Files:**
- Create: `src/server/static.ts`
- Modify: `src/server/app.ts`, `src/server/index.ts`, `tests/api/helpers.ts`, `tests/api/health.test.ts`

**Interfaces:**
- Consumes: `buildApp`, `errorResponse`.
- Produces: `registerStatic(app, root): Promise<boolean>`; `buildApp` accepts optional `webRoot`; production serves `dist/web/index.html`; API 404s remain JSON.

- [ ] **Step 1: Create the static-serving helper**

```ts
// src/server/static.ts
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { AppError, errorResponse } from '../shared/errors';

export async function registerStatic(app: FastifyInstance, root: string): Promise<boolean> {
  if (!existsSync(join(root, 'index.html'))) return false;

  await app.register(fastifyStatic, { root, wildcard: false });
  app.setNotFoundHandler((request, reply) => {
    const isPage =
      request.method === 'GET' &&
      !request.url.startsWith('/api') &&
      !request.url.startsWith('/webhooks') &&
      !request.url.startsWith('/mcp');
    if (isPage) return reply.sendFile('index.html');
    reply.status(404).send(errorResponse(new AppError('resource_not_found', 'Route not found', 404)));
  });
  return true;
}
```

- [ ] **Step 2: Wire static serving into the app and bootstrap**

Apply these edits to `src/server/app.ts`:

```ts
// Add this import
import { registerStatic } from './static';

// Add this field to AppDeps
webRoot?: string;

// Add this line before `return app;`
if (deps.webRoot) await registerStatic(app, deps.webRoot);
```

Apply these edits to `src/server/index.ts`:

```ts
// Add this import
import { join } from 'node:path';

// Replace the buildApp call
const app = await buildApp({
  db,
  sqlite,
  config,
  webRoot: join(process.cwd(), 'dist/web'),
});
```

- [ ] **Step 3: Extend the test helper and add the static test**

Change `makeApp` in `tests/api/helpers.ts` to accept an optional web root:

```ts
export async function makeApp(options: { webRoot?: string } = {}): Promise<TestContext> {
  const { sqlite, db } = createDb(':memory:');
  migrate(sqlite);
  seed(db);
  const app = await buildApp({ db, sqlite, config: testConfig(), webRoot: options.webRoot });
  return { app, db, sqlite };
}
```

Update the imports at the top of `tests/api/health.test.ts` and append the test:

```ts
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { closeApp, loginAs, makeApp, type TestContext } from './helpers';

const apps: TestContext[] = [];
const dirs: string[] = [];

afterEach(async () => {
  while (apps.length) {
    const ctx = apps.pop();
    if (ctx) await closeApp(ctx);
  }
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

// Append inside the existing describe block:
it('serves the built SPA and keeps API 404s JSON', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-web-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'index.html'), '<!doctype html><div id="root"></div>');

  const ctx = await makeApp({ webRoot: dir });
  apps.push(ctx);

  const spa = await ctx.app.inject({ method: 'GET', url: '/' });
  expect(spa.statusCode).toBe(200);
  expect(spa.body).toContain('<div id="root">');

  const fallback = await ctx.app.inject({ method: 'GET', url: '/factories/demo-payments' });
  expect(fallback.statusCode).toBe(200);

  const api404 = await ctx.app.inject({ method: 'GET', url: '/api/nope' });
  expect(api404.statusCode).toBe(404);
  expect(api404.json().error.code).toBe('resource_not_found');
});
```

Note: the existing `health.test.ts` imports and `afterEach` are replaced by the block above; keep the three existing tests.

- [ ] **Step 4: Run the API test**

Run: `npx vitest run tests/api/health.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Build and run the production smoke test**

```bash
npm run build
rm -rf /tmp/wf-smoke && mkdir -p /tmp/wf-smoke
DATABASE_URL=file:/tmp/wf-smoke/factory.db PORT=3100 APP_URL=http://localhost:3100 npm start > /tmp/wf-smoke/server.log 2>&1 &
SERVER_PID=$!
sleep 2
curl -fsS http://localhost:3100/api/health
curl -fsS http://localhost:3100/ | head -c 120
kill "$SERVER_PID"
```

Expected:
- `npm run build` exits 0 and creates `dist/web/index.html`.
- Health JSON contains `"status":"ok"` and `"db":"ok"`.
- The HTML response contains `<div id="root">`.
- `kill` stops the server cleanly.

- [ ] **Step 6: Commit**

```bash
git add src/server/static.ts src/server/app.ts src/server/index.ts tests/api/helpers.ts tests/api/health.test.ts
git commit -m "feat: serve production SPA and add static smoke test"
```

---

### Task 9: README, acceptance record, and full verification

**Files:**
- Create: `README.md`, `docs/PHASE_1_ACCEPTANCE.md`
- Modify: none

**Interfaces:**
- Consumes: everything above.
- Produces: reproducible setup instructions and a recorded acceptance run.

- [ ] **Step 1: Write the README**

````md
# Warp Software Factory

A local-first reconstruction of Warp Factories. This project is not affiliated with Warp and
does not copy Warp assets, fonts, icons, or copy.

## Phase 1: Foundation

```bash
cp .env.example .env
npm install
npm run dev
```

Open http://localhost:5173/login and choose a demo user. Password: `factory`.

| User | Email | Role |
|---|---|---|
| Ada Lovelace | ada@acme.dev | Admin |
| Lin Chen | lin@acme.dev | Editor |
| Sam Rivera | sam@acme.dev | Factory user |
| Vic Owen | vic@acme.dev | Viewer |

The API runs on http://localhost:3001. Health: `curl http://localhost:3001/api/health`.
It binds to loopback by default; set `HOST=0.0.0.0` to expose it beyond this machine.

Demo mode needs no external credentials. It generates `data/demo-session-secret` and
`data/demo-factory-secret` on first start. Set `SESSION_SECRET` and `FACTORY_SECRET_KEY` to
use explicit values. Non-demo mode requires both.

For local production, build the SPA and set the browser origin:

```bash
npm run build
PORT=3000 APP_URL=http://localhost:3000 npm start
```

Then open http://localhost:3000.

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Vite + API with reload |
| `npm run build` | Build the SPA and typecheck |
| `npm start` | Production server (serves `dist/web`) |
| `npm test` | Unit and API tests |
| `npm run test:e2e` | Playwright tests |
| `npm run setup:browsers` | Install Chromium |
| `npm run typecheck` | TypeScript check |
| `npm run lint` | ESLint |
| `npm run db:migrate` | Apply SQL migrations |

## Data

SQLite lives at `data/factory.db` and is gitignored. Reset the local demo with:

```bash
rm -rf data
npm run dev
```

## Phase Status

Phase 1 provides the foundation: auth, RBAC, persistence, demo data, health, app shell, and
factory list. Later phases add the domain, orchestrator, intake, measurement, developer surface,
and proof artifacts.
````

- [ ] **Step 2: Run the full verification**

Capture the commit under test before running the checks:

```bash
git rev-parse --short HEAD
```

```bash
npm run typecheck
npm run lint
npm test
npm run test:e2e
npm run build
```

Expected: every command exits 0. Record the date, the SHA from above, and the results in
`docs/PHASE_1_ACCEPTANCE.md`.

- [ ] **Step 3: Write the acceptance record**

```md
# Phase 1 Acceptance

- Date: 2026-11-11
- Verified commit: the SHA captured in Step 2
- Node: 24.x
- Platform: Linux

## Automated checks

| Check | Command | Result |
|---|---|---|
| TypeScript | `npm run typecheck` | PASS |
| Lint | `npm run lint` | PASS |
| Unit and API | `npm test` | PASS |
| E2E | `npm run test:e2e` | PASS |
| Build | `npm run build` | PASS |

## Manual checks

- [ ] Ada sees three factories with the Admin role.
- [ ] Lin sees three factories with the Editor role.
- [ ] Sam sees three factories with the Factory user role.
- [ ] Vic sees three factories with the Viewer role.
- [ ] Logout returns to `/login` and the old session is rejected.
- [ ] An agent API key is rejected after revocation.
- [ ] Six failed logins return `429` with `Retry-After`.
- [ ] A cookie mutation with a foreign `Origin` returns `403`.
- [ ] `npm start` serves the built SPA and `/api/health` reports `ok`.

## Notes

- No external credentials were required.
- The demo database was recreated from scratch before the final run.
```

- [ ] **Step 4: Commit**

```bash
git add README.md docs/PHASE_1_ACCEPTANCE.md
git commit -m "docs: record Phase 1 foundation acceptance"
```

---

## Self-Review

**Spec coverage for Phase 1:**
- Repository, scripts, config, demo/production defaults: Task 1.
- DB client, ordered migrations, foundation tables, foreign keys: Task 2.
- IDs, crypto, error envelope, rate limiting, audit: Task 3.
- Sessions, signed cookies, API keys, RBAC, merge/approve guards: Task 4.
- Idempotent demo team/users/factories/memberships: Task 5.
- Fastify app, health, origin check, security headers, login/logout/me, API key lifecycle, factory API: Task 6.
- Design tokens, app shell, login, role-aware factory list, E2E: Task 7.
- Production static serving and smoke test: Task 8.
- README and acceptance record: Task 9.

**Deferred to later phase plans (explicitly out of Phase 1 scope):**
- Full domain tables and CRUD for agents, work items, runs, automations, webhooks, scorers, benchmarks.
- Orchestrator, demo harness, Git worktrees, PRs, approvals, questions, attention.
- Intake, scheduler, provider webhooks, outbox.
- Metrics, scorers, benchmarks, self-improvement.
- Warp-compatible API surface, OpenAPI, MCP server, CLI, SDKs.
- Full seed history, feature matrix, REA report, delivery screenshots.

**Placeholder scan:** No TBD, TODO, or "implement later" markers. The only intentionally deferred marker is the Phase 2 note in the factory page, which is user-facing product copy, not an implementation gap.

**Type consistency:**
- `Db` and `Sqlite` come from `createDb`; `RuntimeConfig` narrows the optional secrets.
- `AuthUser` carries `actorType`, `isAgent`, and resolved team roles.
- `authorizeFactory` returns `{ factory, role }`; the list endpoint returns `FactorySummary & { role }`.
- Route factories consume `{ db, config }` or `{ db }`; `buildApp` owns `sqlite`, `config`, and optional `webRoot`.
- Cookie auth is signed, sessions are hashed at rest, and API keys are hashed at rest.

**Review Focus tests:**
1. Agent merge/approve prohibition: `tests/unit/rbac.test.ts` covers `canMerge`, `canApproveSpec`, and both throwing guards.
2. Foreign `Origin`: `tests/api/health.test.ts` proves `403` and that the session still works.
3. Idempotent seed: `tests/unit/seed.test.ts` runs `seed` twice and checks exact counts.
4. Secrets: `tests/unit/config.test.ts` covers production defaults, missing secrets, malformed keys, and demo generation/reuse.
5. Expired/revoked credentials: `tests/api/auth.test.ts` covers expired sessions, logout revocation, and API key revocation.
6. Login rate limit: `tests/api/auth.test.ts` covers the sixth failure returning `429`.

**Build note:** The server runs from TypeScript via `tsx`; `npm run build` builds the Vite SPA and runs `tsc --noEmit`. This is intentional for a local-first app and avoids a second server build plus migration-copy step. The production smoke test proves the built SPA, API, health check, and seeded database work together.

---

## Execution Handoff

Phase 1 plan complete and saved to `docs/superpowers/plans/2026-11-11-foundation.md`.

**Two execution options:**

1. **Subagent-Driven (recommended)** — dispatch a fresh subagent per task, review between tasks, fast iteration.
2. **Inline Execution** — execute tasks in this session using `superpowers:executing-plans`, with checkpoints for review.

**Which approach do you want?** If you approve the plan, I will start with Task 1 and do not move to Phase 2 until Phase 1 acceptance passes.

