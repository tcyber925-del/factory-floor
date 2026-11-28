-- Phase 5: measurement. Scorers and their results, benchmark suites and their
-- trials, self-improvement proposals, and the daily metrics cache.
--
-- Headline metrics are recomputed from runs/pull_requests/scorer_results for
-- the requested range; metrics_daily is a materialized cache for charts only.
--
-- Three columns deliberately extend spec §7.1, each with a documented reason:
--   benchmark_runs.concurrency   — §18.3 allows limited concurrency; the cap
--                                  must be stored with the run.
--   benchmark_trials.error       — an unavailable live harness fails a trial
--                                  before any run row exists, so the reason
--                                  needs a home.
--   self_improvement_proposals.group_key — the unique index, not application
--                                  logic, stops a second proposal for the same
--                                  failure group when grouping re-runs.

create table scorers (
  id text primary key,
  uid text not null unique,
  factory_id text not null references factories(id) on delete cascade,
  name text not null,
  description text not null default '',
  agent_names text not null default '[]',
  labels text not null default '[]',
  passing_score real not null check (passing_score >= 0 and passing_score <= 1),
  -- Integer percent 0..100, matching scorer.schema.json's samplingRate.
  sampling_rate integer not null default 10 check (sampling_rate >= 0 and sampling_rate <= 100),
  model text,
  self_improvement integer not null default 0,
  instructions text not null default '',
  enabled integer not null default 1,
  source_path text,
  unique (factory_id, name)
);

-- classification intentionally has no database enum: valid values are the
-- label set of the owning scorer, so the application validates them.
create table scorer_results (
  id text primary key,
  scorer_id text not null references scorers(id) on delete cascade,
  run_id text not null references runs(id) on delete cascade,
  classification text not null,
  score real not null check (score >= 0 and score <= 1),
  passing integer not null,
  reasoning text not null default '',
  created_at text not null
);

-- Dispatch is delete-then-insert (or upsert) on this index, which is what
-- makes scoring idempotent per (scorer, run).
create unique index scorer_results_scorer_run_idx on scorer_results (scorer_id, run_id);
create index scorer_results_run_idx on scorer_results (run_id);

create table benchmarks (
  id text primary key,
  uid text not null unique,
  factory_id text not null references factories(id) on delete cascade,
  name text not null,
  description text not null default '',
  agent_id text references agents(id) on delete set null,
  source_path text,
  unique (factory_id, name)
);

create table benchmark_tasks (
  id text primary key,
  benchmark_id text not null references benchmarks(id) on delete cascade,
  name text not null,
  prompt text not null,
  correctness_criteria text not null default '',
  source_run_id text references runs(id) on delete set null
);

create table benchmark_runs (
  id text primary key,
  uid text not null unique,
  benchmark_id text not null references benchmarks(id) on delete cascade,
  status text not null default 'QUEUED' check (status in
    ('QUEUED','RUNNING','SUCCEEDED','FAILED','CANCELLED')),
  configurations text not null default '[]',
  scorer_ids text not null default '[]',
  repetitions integer not null default 1 check (repetitions >= 1),
  total_cost_cents integer not null default 0,
  started_at text,
  finished_at text,
  concurrency integer not null default 1 check (concurrency >= 1)
);

create index benchmark_runs_benchmark_idx on benchmark_runs (benchmark_id, started_at);

create table benchmark_trials (
  id text primary key,
  benchmark_run_id text not null references benchmark_runs(id) on delete cascade,
  task_id text not null references benchmark_tasks(id) on delete cascade,
  configuration text not null default '{}',
  run_id text references runs(id) on delete set null,
  status text not null default 'PENDING' check (status in
    ('PENDING','RUNNING','SUCCEEDED','FAILED','CANCELLED')),
  score real check (score is null or (score >= 0 and score <= 1)),
  cost_cents integer not null default 0,
  error text
);

create index benchmark_trials_run_idx on benchmark_trials (benchmark_run_id, status);

create table self_improvement_proposals (
  id text primary key,
  uid text not null unique,
  factory_id text not null references factories(id) on delete cascade,
  status text not null default 'OPEN' check (status in ('OPEN','MERGED','CLOSED')),
  summary text not null,
  analysis_model text,
  run_id text references runs(id) on delete set null,
  pull_request_id text references pull_requests(id) on delete set null,
  created_at text not null,
  group_key text not null
);

create unique index self_improvement_proposals_group_idx
  on self_improvement_proposals (factory_id, group_key);

create table metrics_daily (
  id text primary key,
  factory_id text not null references factories(id) on delete cascade,
  date text not null,
  runs integer not null default 0,
  run_breakdown text not null default '{}',
  prs_opened integer not null default 0,
  prs_merged integer not null default 0,
  autonomy_merged integer not null default 0,
  autonomy_total integer not null default 0,
  median_cycle_minutes integer,
  median_cost_cents integer,
  updated_at text not null
);

create unique index metrics_daily_factory_date_idx on metrics_daily (factory_id, date);
