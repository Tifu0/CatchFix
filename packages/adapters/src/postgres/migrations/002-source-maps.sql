create table builds (
  project_id text not null references projects on delete cascade,
  commit_sha text not null,
  uploaded_at timestamptz not null,
  primary key (project_id, commit_sha)
);

-- Most files do not change between builds, so each content is stored once per project.
create table source_map_contents (
  project_id text not null references projects on delete cascade,
  hash text not null,
  -- JSON compressed with gzip.
  content bytea not null,
  primary key (project_id, hash)
);

create table source_maps (
  project_id text not null,
  commit_sha text not null,
  file text not null,
  content_hash text not null,
  primary key (project_id, commit_sha, file),
  foreign key (project_id, commit_sha) references builds on delete cascade,
  foreign key (project_id, content_hash) references source_map_contents on delete cascade
);
create index source_maps_by_file on source_maps (project_id, file);
create index source_maps_by_content on source_maps (project_id, content_hash);
