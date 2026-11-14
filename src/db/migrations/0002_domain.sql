create table repositories (
  id text primary key,
  factory_id text not null references factories(id) on delete cascade,
  owner text not null,
  name text not null,
  code_forge text not null default 'GITHUB' check (code_forge in ('GITHUB','GITLAB','AZURE_DEVOPS')),
  default_branch text not null default 'main',
  local_path text,
  clone_url text,
  is_primary integer not null default 0,
  created_at text not null,
  unique (factory_id, owner, name, code_forge)
);
create index repositories_factory_idx on repositories(factory_id);
create unique index repositories_one_primary_idx on repositories(factory_id) where is_primary = 1;

create table runners (
  id text primary key,
  factory_id text not null references factories(id) on delete cascade,
  name text not null,
  description text not null default '',
  os text not null default 'linux' check (os in ('linux','macos','windows')),
  arch text not null default 'x86_64',
  vcpus integer not null default 4 check (vcpus > 0),
  memory_gb integer not null default 8 check (memory_gb > 0),
  docker_image text,
  macos_version text,
  setup_commands text not null default '[]',
  enabled integer not null default 1,
  unique (factory_id, name)
);

create table environments (
  id text primary key,
  factory_id text not null references factories(id) on delete cascade,
  name text not null,
  description text not null default '',
  image text,
  repositories text not null default '[]',
  setup_commands text not null default '[]',
  env_vars text not null default '{}',
  unique (factory_id, name)
);

create table secrets (
  id text primary key,
  team_id text not null references teams(id) on delete cascade,
  factory_id text references factories(id) on delete cascade,
  name text not null,
  ciphertext text not null,
  iv text not null,
  tag text not null,
  description text not null default '',
  created_by text references users(id) on delete set null,
  created_at text not null,
  rotated_at text
);
create unique index secrets_factory_name_idx on secrets(factory_id, name) where factory_id is not null;
create unique index secrets_team_name_idx on secrets(team_id, name) where factory_id is null;
create index secrets_team_idx on secrets(team_id);

create table agents (
  id text primary key,
  uid text not null unique,
  factory_id text not null references factories(id) on delete cascade,
  name text not null,
  display_name text not null,
  agent_type text not null default 'CUSTOM'
    check (agent_type in ('FOREMAN','TRIAGE','SPEC','IMPLEMENT','REVIEW','VERIFY','CUSTOM')),
  description text not null default '',
  instructions text not null default '',
  model text,
  harness text,
  auth_secret_id text references secrets(id) on delete set null,
  runner_id text references runners(id) on delete set null,
  environment_id text references environments(id) on delete set null,
  enabled integer not null default 1,
  is_default integer not null default 0,
  settings text not null default '{}',
  metadata text not null default '{}',
  created_at text not null,
  updated_at text not null,
  unique (factory_id, name),
  check (model is null or harness is null)
);
create unique index agents_one_foreman_idx on agents(factory_id) where agent_type = 'FOREMAN';
create index agents_factory_idx on agents(factory_id);

create table agent_secrets (
  agent_id text not null references agents(id) on delete cascade,
  secret_id text not null references secrets(id) on delete cascade,
  primary key (agent_id, secret_id)
);

create table mcp_servers (
  id text primary key,
  factory_id text not null references factories(id) on delete cascade,
  name text not null,
  transport text not null check (transport in ('WARP','STDIO','HTTP')),
  warp_id text,
  command text,
  args text not null default '[]',
  env text not null default '{}',
  url text,
  headers text not null default '{}',
  enabled integer not null default 1,
  unique (factory_id, name),
  check (
    (transport = 'WARP' and warp_id is not null) or
    (transport = 'STDIO' and command is not null and url is null) or
    (transport = 'HTTP' and url is not null and command is null)
  )
);

create table agent_mcp_servers (
  agent_id text not null references agents(id) on delete cascade,
  mcp_server_id text not null references mcp_servers(id) on delete cascade,
  primary key (agent_id, mcp_server_id)
);

create table routers (
  id text primary key,
  factory_id text not null references factories(id) on delete cascade,
  name text not null,
  description text not null default '',
  type text not null check (type in ('COMPLEXITY','PROMPT')),
  default_model text not null,
  routing text not null default 'null',
  source_path text,
  unique (factory_id, name)
);

create table skills (
  id text primary key,
  factory_id text not null references factories(id) on delete cascade,
  agent_id text references agents(id) on delete cascade,
  name text not null,
  description text not null default '',
  content text not null,
  source_path text
);
create unique index skills_factory_scope_idx on skills(factory_id, name) where agent_id is null;
create unique index skills_agent_scope_idx on skills(agent_id, name) where agent_id is not null;
create index skills_factory_idx on skills(factory_id);

create table integrations (
  id text primary key,
  factory_id text not null references factories(id) on delete cascade,
  provider text not null
    check (provider in ('GITHUB','SLACK','LINEAR','JIRA','GITLAB','AZURE_DEVOPS','TEAMS','CUSTOM')),
  status text not null default 'NOT_CONNECTED'
    check (status in ('NOT_CONNECTED','SIMULATED','CONNECTED','ERROR')),
  account text,
  config text not null default '{}',
  permissions text not null default '{}',
  connected_at text,
  unique (factory_id, provider)
);

create table work_items (
  id text primary key,
  uid text not null unique,
  factory_id text not null references factories(id) on delete cascade,
  title text not null,
  prompt text not null,
  source_type text not null default 'MANUAL'
    check (source_type in ('MANUAL','API','SCHEDULE','WEBHOOK','INTEGRATION')),
  source_ref text not null default '{}',
  stage text not null default 'TRIAGE'
    check (stage in ('TRIAGE','SPEC','IMPLEMENT','REVIEW','COMPLETE','CANCELLED')),
  status text not null default 'ACTIVE'
    check (status in ('ACTIVE','WAITING_ON_HUMAN','BLOCKED','FAILED','COMPLETE','CANCELLED')),
  checkpoint text not null default 'NONE'
    check (checkpoint in ('NONE','SPEC_APPROVAL','QUESTION','PR_REVIEW','MERGE')),
  priority text not null default 'MEDIUM' check (priority in ('LOW','MEDIUM','HIGH','URGENT')),
  requester_user_id text references users(id) on delete set null,
  parent_work_item_id text references work_items(id) on delete set null,
  labels text not null default '[]',
  revision_count integer not null default 0 check (revision_count >= 0),
  created_at text not null,
  updated_at text not null,
  completed_at text,
  cancelled_at text
);
create index work_items_factory_status_idx on work_items(factory_id, status);
create index work_items_factory_stage_idx on work_items(factory_id, stage);
create index work_items_updated_idx on work_items(updated_at);

create table conversations (
  id text primary key,
  work_item_id text not null references work_items(id) on delete cascade,
  run_id text,
  agent_id text references agents(id) on delete set null,
  role text not null check (role in ('USER','FOREMAN','AGENT','SYSTEM')),
  content text not null,
  metadata text not null default '{}',
  created_at text not null
);
create index conversations_work_item_idx on conversations(work_item_id, created_at);

create table factory_files (
  id text primary key,
  factory_id text not null references factories(id) on delete cascade,
  path text not null,
  content text not null,
  sha256 text not null,
  updated_at text not null,
  unique (factory_id, path)
);
create index factory_files_factory_idx on factory_files(factory_id);

create table config_checks (
  id text primary key,
  factory_id text not null references factories(id) on delete cascade,
  commit_sha text,
  status text not null check (status in ('SUCCESS','FAILED')),
  errors text not null default '[]',
  created_at text not null
);
create index config_checks_factory_idx on config_checks(factory_id, created_at);
