create table runs (
  id text primary key,
  uid text not null unique,
  factory_id text not null references factories(id) on delete cascade,
  work_item_id text not null references work_items(id) on delete cascade,
  parent_run_id text references runs(id) on delete set null,
  agent_id text not null references agents(id) on delete restrict,
  title text not null,
  prompt text not null,
  stage text not null check (stage in ('TRIAGE','SPEC','IMPLEMENT','REVIEW','VERIFY')),
  status text not null default 'QUEUED'
    check (status in ('QUEUED','INPROGRESS','SUCCEEDED','BLOCKED','FAILED','CANCELLED','INTERRUPTED')),
  source text not null default 'MANUAL' check (source in ('MANUAL','FOREMAN','FOLLOWUP','RETRY','VERIFY')),
  created_by_user_id text references users(id) on delete set null,
  harness text not null,
  model text,
  worker_host text,
  branch text,
  base_branch text,
  commit_sha text,
  pull_request_id text references pull_requests(id) on delete set null,
  input_tokens integer,
  output_tokens integer,
  cost_cents integer,
  error text,
  queued_at text not null,
  cancel_requested integer not null default 0,
  timeout_at text,
  started_at text,
  finished_at text,
  metadata text not null default '{}',
  created_at text not null,
  updated_at text not null
);
create index runs_work_item_idx on runs(work_item_id, created_at);
create index runs_queue_idx on runs(status, queued_at);
create index runs_factory_active_idx on runs(factory_id, status);

create table run_events (
  id text primary key,
  run_id text not null references runs(id) on delete cascade,
  seq integer not null,
  type text not null,
  title text not null,
  detail text not null default '',
  payload text not null default '{}',
  created_at text not null,
  unique (run_id, seq)
);

create table artifacts (
  id text primary key,
  uid text not null unique,
  run_id text references runs(id) on delete cascade,
  work_item_id text references work_items(id) on delete cascade,
  kind text not null check (kind in ('DIFF','TEST_OUTPUT','SCREENSHOT','SPEC','PR','LOG','REVIEW','FINDINGS')),
  name text not null,
  path text,
  content text,
  mime text not null default 'text/plain',
  sha256 text not null,
  created_at text not null
);
create index artifacts_run_idx on artifacts(run_id);
create index artifacts_work_item_idx on artifacts(work_item_id);

create table pull_requests (
  id text primary key,
  uid text not null unique,
  factory_id text not null references factories(id) on delete cascade,
  work_item_id text not null references work_items(id) on delete cascade,
  run_id text references runs(id) on delete set null,
  repository_id text not null references repositories(id) on delete cascade,
  number integer not null,
  title text not null,
  body text not null default '',
  branch text not null,
  base_branch text not null,
  status text not null default 'DRAFT'
    check (status in ('DRAFT','OPEN','CHANGES_REQUESTED','APPROVED','MERGED','CLOSED')),
  author_type text not null default 'AGENT' check (author_type in ('AGENT','HUMAN')),
  url text,
  diff text not null default '',
  additions integer not null default 0,
  deletions integer not null default 0,
  files_changed integer not null default 0,
  checks text not null default '[]',
  human_push_count integer not null default 0,
  created_at text not null,
  first_review_at text,
  merged_at text,
  closed_at text,
  unique (repository_id, number)
);

create table spec_reviews (
  id text primary key,
  work_item_id text not null references work_items(id) on delete cascade,
  run_id text references runs(id) on delete set null,
  artifact_id text references artifacts(id) on delete set null,
  status text not null default 'PENDING' check (status in ('PENDING','APPROVED','CHANGES_REQUESTED')),
  requested_by text references users(id) on delete set null,
  resolved_by text references users(id) on delete set null,
  comment text,
  created_at text not null,
  resolved_at text
);

create table questions (
  id text primary key,
  work_item_id text not null references work_items(id) on delete cascade,
  run_id text references runs(id) on delete set null,
  agent_id text references agents(id) on delete set null,
  question text not null,
  status text not null default 'PENDING' check (status in ('PENDING','ANSWERED')),
  answer text,
  answered_by text references users(id) on delete set null,
  created_at text not null,
  answered_at text
);

create table attention_items (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  work_item_id text not null references work_items(id) on delete cascade,
  run_id text references runs(id) on delete set null,
  kind text not null check (kind in ('QUESTION','ANSWER','SPEC_REVIEW','PR_REVIEW','BLOCKED','FAILED')),
  status text not null default 'OPEN' check (status in ('OPEN','RESOLVED')),
  metadata text not null default '{}',
  created_at text not null,
  resolved_at text
);
create index attention_user_status_idx on attention_items(user_id, status);

alter table conversations rename to conversations_old;
create table conversations (
  id text primary key,
  work_item_id text not null references work_items(id) on delete cascade,
  run_id text references runs(id) on delete set null,
  agent_id text references agents(id) on delete set null,
  role text not null check (role in ('USER','FOREMAN','AGENT','SYSTEM')),
  content text not null,
  metadata text not null default '{}',
  created_at text not null
);
insert into conversations (id, work_item_id, run_id, agent_id, role, content, metadata, created_at)
  select id, work_item_id, run_id, agent_id, role, content, metadata, created_at from conversations_old;
drop table conversations_old;
create index conversations_work_item_idx on conversations(work_item_id, created_at);
