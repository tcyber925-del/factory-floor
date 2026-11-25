-- Phase 4: intake. Automations, their inline schedules, custom webhook
-- endpoints and their delivery log, and the demo-mode outbox.

create table automations (
  id text primary key,
  uid text not null unique,
  factory_id text not null references factories(id) on delete cascade,
  name text not null,
  provider text not null check (provider in
    ('github','slack','linear','jira','gitlab','azure_devops','teams','webhook','schedule','factory')),
  event text not null,
  filters text not null default '{}',
  prompt text not null,
  agent_id text references agents(id) on delete set null,
  enabled integer not null default 1,
  source text not null default 'UI' check (source in ('UI','DEFINITION','API')),
  created_at text not null,
  updated_at text not null,
  unique (factory_id, name)
);

create table automation_schedules (
  id text primary key,
  uid text not null unique,
  automation_id text not null unique references automations(id) on delete cascade,
  cron text not null,
  next_run_at text not null,
  last_run_at text,
  paused integer not null default 0,
  created_at text not null,
  updated_at text not null
);

create index automation_schedules_due on automation_schedules (next_run_at);

create table webhook_endpoints (
  id text primary key,
  uid text not null unique,
  factory_id text not null references factories(id) on delete cascade,
  name text not null,
  token_hash text not null,
  -- Mirrors webhook.schema.json: authMode is token|url_token|signature, and a
  -- signature source names its scheme. The secret itself is never stored here;
  -- secret_name points at a managed secret (Phase 5 wires that up).
  auth_mode text not null check (auth_mode in ('token','url_token','signature')),
  signature_scheme text check (signature_scheme in
    ('github','pagerduty','sentry','standard_webhooks','stripe','vercel',
     'slack','linear','gitlab','teams','jira','azure_devops')),
  secret_name text,
  delivery_id_header text,
  enabled integer not null default 1,
  -- A file-declared source is owned by the definition tree and replaced on
  -- apply; a UI-created one is not, and the tree must never delete it.
  source text not null default 'UI' check (source in ('UI','DEFINITION','API')),
  created_at text not null,
  updated_at text not null,
  unique (factory_id, name)
);

-- A provider name owns a fixed ingress path with no factory in the URL, so it
-- must be single-owner deployment-wide; otherwise one factory's `github`
-- endpoint would shadow another's and receive its traffic.
create unique index webhook_endpoints_provider_idx
  on webhook_endpoints (name)
  where name in ('github','slack','linear','jira','gitlab','azure_devops','teams');

create table webhook_deliveries (
  id text primary key,
  uid text not null unique,
  endpoint_id text not null references webhook_endpoints(id) on delete cascade,
  delivery_id text not null,
  outcome text not null check (outcome in
    ('ACCEPTED','UNAUTHORIZED','INVALID_JSON','NOT_FOUND','TOO_LARGE','RATE_LIMITED','DUPLICATE')),
  payload text,
  received_at text not null
);

-- Only an accepted delivery claims its id, so a rejected one cannot block the
-- authentic delivery that follows it. A plain unique would let any caller
-- poison the dedupe space with unauthenticated requests.
create unique index webhook_deliveries_accepted_idx
  on webhook_deliveries (endpoint_id, delivery_id)
  where outcome = 'ACCEPTED';

create index webhook_deliveries_recent on webhook_deliveries (endpoint_id, received_at desc);

create table outbox_messages (
  id text primary key,
  uid text not null unique,
  work_item_id text not null references work_items(id) on delete cascade,
  conversation_id text references conversations(id) on delete set null,
  provider text not null,
  body text not null,
  status text not null check (status in ('SIMULATED','SENT','FAILED')),
  error text,
  attempted_at text,
  created_at text not null
);

create index outbox_messages_work_item on outbox_messages (work_item_id, created_at);
