-- One row. Every session of the agent depends on it, so it starts off.
create table agent_switch (
  single boolean primary key default true check (single),
  enabled boolean not null
);
insert into agent_switch (enabled) values (false);

create table runs (
  id bigint generated always as identity primary key,
  project_id text not null references projects on delete cascade,
  group_id bigint not null references error_groups on delete cascade,
  episode integer not null check (episode >= 1),
  trigger text not null check (trigger in ('automatic', 'manual')),
  -- A copy. The events of the group are cleared as new ones arrive.
  event jsonb,
  queued_at timestamptz not null,
  -- When the quota resets, for a run that came back to the queue.
  retry_at timestamptz,
  -- Null while it waits in the queue.
  started_at timestamptz,
  -- How many times it has started.
  pass integer not null default 0,
  ended_at timestamptz,
  outcome text
    check (outcome in ('proposed', 'not_reproduced', 'rejected', 'failed', 'expired')),
  diagnosis text,
  check (ended_at is null or started_at is not null),
  check ((ended_at is null) = (outcome is null)),
  check (ended_at is not null or event is not null)
);
create unique index runs_one_per_group on runs (group_id) where ended_at is null;
create unique index runs_one_automatic on runs (group_id, episode) where trigger = 'automatic';
create index runs_by_group on runs (group_id, queued_at desc);
create index runs_by_start on runs (project_id, started_at);

create table run_attempts (
  run_id bigint not null references runs on delete cascade,
  pass integer not null,
  provider_id text not null,
  started_at timestamptz not null,
  ended_at timestamptz,
  outcome text check (outcome in ('patch', 'no_solution', 'quota_exhausted', 'unavailable')),
  commit_sha text,
  diagnosis text,
  resets_at timestamptz,
  primary key (run_id, pass, provider_id),
  check ((ended_at is null) = (outcome is null))
);
