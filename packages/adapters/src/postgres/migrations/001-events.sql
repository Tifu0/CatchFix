create table projects (
  id text primary key check (id ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  name text not null,
  key_hash text not null unique,
  created_at timestamptz not null default now()
);

-- One row per project, reused every minute.
create table ingest_windows (
  project_id text primary key references projects on delete cascade,
  started_at timestamptz not null,
  events integer not null
);

create table error_groups (
  id bigint generated always as identity primary key,
  project_id text not null references projects on delete cascade,
  fingerprint text not null,
  basis text not null check (basis in ('app', 'library', 'message', 'untranslated')),
  component text not null,
  error_type text not null,
  message text not null,
  state text not null
    check (state in ('open', 'fixing', 'proposed', 'resolved', 'needs_human')),
  ignored boolean not null,
  episode integer not null check (episode >= 1),
  occurrences bigint not null check (occurrences >= 1),
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  fix_commit text,
  unique (project_id, fingerprint),
  check ((state = 'resolved') = (fix_commit is not null))
);
create index error_groups_recent on error_groups (project_id, last_seen_at desc);

create table group_commits (
  group_id bigint not null references error_groups on delete cascade,
  commit_sha text not null,
  primary key (group_id, commit_sha)
);

create table events (
  project_id text not null references projects on delete cascade,
  event_id uuid not null,
  group_id bigint not null references error_groups on delete cascade,
  received_at timestamptz not null,
  -- Null once the group has 20 newer events. The row stays to recognise retries.
  content jsonb,
  primary key (project_id, event_id)
);
create index events_by_group on events (group_id, received_at desc);
create index events_by_age on events (received_at);
