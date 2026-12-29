-- Where a running run is. The three commits are in the mirror repository.
alter table runs
  add column stage text check (stage in ('repair', 'verify', 'publish')),
  -- Valid for one session, so that no other can answer for it.
  add column session_key text unique,
  -- Kept after the end, for the panel.
  add column session_url text,
  add column base_commit text,
  add column patch_commit text,
  add column pinned_commit text,
  add column pull_request integer,
  add column alerted_at timestamptz;
create index runs_by_pull_request on runs (pull_request) where pull_request is not null;
