-- Where data comes from: uploads, sources, their shapes and their dated copies (FR-32, FR-44, FR-48).

-- A file on its way in. It arrives in pieces, so that a lost connection carries on where it stopped.
create table churngrid.uploads (
  id           text primary key check (id ~ '^up_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  person       text not null,
  name         text not null check (length(name) between 1 and 200),
  size         bigint not null check (size between 1 and 5368709120),
  -- When the file was last changed, as its owner's computer says. Only to know the same file again
  modified     bigint not null,
  piece        integer not null,
  -- What the storage needs to go on. There is no key in it
  storage      text not null,
  key_version  integer not null,
  salt         bytea not null check (octet_length(salt) = 32),
  status       text not null default 'sending' check (status in ('sending', 'looking', 'ready', 'refused', 'used')),
  -- Counts the looks. What the latest one found is kept as a file, because it quotes what is inside
  look         integer not null default 0,
  choices      jsonb not null default '{}',
  job_id       text,
  problem      jsonb check (length(problem::text) <= 2000),
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '24 hours',
  unique (org_id, workspace_id, id),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);
create index uploads_ending on churngrid.uploads (expires_at);

-- The fingerprint is written before a piece is encrypted. Another piece in the same place is refused, because both
-- would be encrypted with one nonce, and because the file was changed while it was being sent
create table churngrid.upload_pieces (
  org_id       text not null,
  workspace_id text not null,
  upload_id    text not null,
  number       integer not null check (number between 0 and 9999),
  fingerprint  bytea not null check (octet_length(fingerprint) = 32),
  receipt      text,
  primary key (upload_id, number),
  foreign key (org_id, workspace_id, upload_id) references churngrid.uploads (org_id, workspace_id, id) on delete cascade
);

create table churngrid.sources (
  id           text primary key check (id ~ '^src_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  kind         text not null check (kind in ('file')),
  name         text not null check (length(trim(name)) between 1 and 120),
  -- The name of the file, or where the data is. Never a secret
  detail       text not null default '' check (length(detail) <= 300),
  settings     jsonb not null default '{}' check (length(settings::text) <= 4000),
  status       text not null default 'syncing' check (status in ('syncing', 'ok', 'failed', 'changed')),
  -- Why the last sync did not end well, in words
  problem      jsonb check (length(problem::text) <= 2000),
  job_id       text,
  created_at   timestamptz not null default now(),
  synced_at    timestamptz,
  removed_at   timestamptz,
  -- When its copies were deleted, some time after it was removed
  cleared_at   timestamptz,
  unique (org_id, workspace_id, id),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);
create unique index sources_by_name on churngrid.sources (workspace_id, lower(name)) where removed_at is null;
create index sources_to_clear on churngrid.sources (removed_at) where removed_at is not null and cleared_at is null;

create table churngrid.source_tables (
  id           text primary key check (id ~ '^tbl_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  source_id    text not null,
  position     integer not null,
  -- As the source calls it. A file with a single table has no name for it
  name         text check (length(name) between 1 and 200),
  label        text not null check (length(label) between 1 and 200),
  -- The column that rows are split up by
  key          text,
  unique nulls not distinct (source_id, name),
  foreign key (org_id, workspace_id, source_id) references churngrid.sources (org_id, workspace_id, id) on delete cascade
);

-- The columns somebody confirmed. A change makes a new version, and nothing changes an old one
create table churngrid.schema_versions (
  org_id       text not null,
  workspace_id text not null,
  source_id    text not null,
  number       integer not null check (number > 0),
  tables       jsonb not null,
  change       text not null check (length(change) between 1 and 500),
  person       text not null,
  created_at   timestamptz not null default now(),
  primary key (source_id, number),
  foreign key (org_id, workspace_id, source_id) references churngrid.sources (org_id, workspace_id, id) on delete cascade
);

create table churngrid.snapshots (
  id           text primary key check (id ~ '^snap_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  source_id    text not null,
  number       integer not null check (number > 0),
  shape        integer not null,
  rows         bigint not null check (rows >= 0),
  fingerprint  bytea not null check (octet_length(fingerprint) = 32),
  -- For each table its rows, its fingerprint and the copy that wrote it
  tables       jsonb not null,
  taken_at     timestamptz not null default now(),
  unique (source_id, number),
  foreign key (org_id, workspace_id, source_id) references churngrid.sources (org_id, workspace_id, id) on delete cascade,
  foreign key (source_id, shape) references churngrid.schema_versions (source_id, number)
);

do $$
declare t text;
begin
  foreach t in array array['uploads', 'upload_pieces', 'sources', 'source_tables', 'schema_versions', 'snapshots'] loop
    execute format('alter table churngrid.%I enable row level security', t);
    execute format('alter table churngrid.%I force row level security', t);
    execute format('create policy tenant on churngrid.%I to churngrid_app
      using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
      with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())', t);
  end loop;
end $$;
grant select, insert, delete, update (status, look, choices, job_id, problem, expires_at) on churngrid.uploads to churngrid_app;
grant select, insert, update (receipt) on churngrid.upload_pieces to churngrid_app;
grant select, insert, update (name, detail, settings, status, problem, job_id, synced_at, removed_at, cleared_at)
  on churngrid.sources to churngrid_app;
grant select, insert, update (key) on churngrid.source_tables to churngrid_app;
-- Neither can be changed or deleted, whatever the application does (plan, section 9)
grant select, insert on churngrid.schema_versions, churngrid.snapshots to churngrid_app;

-- Which workspaces have something to tidy, whoever's they are. The worker then binds that tenant to do it
create policy lookup on churngrid.uploads for select to churngrid_lookup using (true);
create policy lookup on churngrid.sources for select to churngrid_lookup using (true);
grant select (org_id, workspace_id, expires_at) on churngrid.uploads to churngrid_lookup;
grant select (org_id, workspace_id, removed_at, cleared_at) on churngrid.sources to churngrid_lookup;
create function churngrid.sources_to_tidy(p_most integer) returns table (org_id text, workspace_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select u.org_id, u.workspace_id from churngrid.uploads u where u.expires_at <= now()
  union
  select s.org_id, s.workspace_id from churngrid.sources s
   where s.removed_at <= now() - interval '30 days' and s.cleared_at is null
  limit p_most
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.sources_to_tidy(integer) owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.sources_to_tidy(integer) from public;
grant execute on function churngrid.sources_to_tidy(integer) to churngrid_app;

-- A try that found no free place at the reader is given back, so that waiting never makes a job fail
grant update (tries) on churngrid.jobs to churngrid_app;
