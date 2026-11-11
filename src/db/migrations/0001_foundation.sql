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
