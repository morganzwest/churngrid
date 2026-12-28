-- Records that another system sent since the last copy of their table (13.1 in the plan). They count over that copy, and go
-- when the source has been copied again, because then it says itself how things are
create table churngrid.record_changes (
  org_id       text not null,
  workspace_id text not null,
  table_id     text not null,
  record_id    text not null check (length(record_id) between 1 and 200),
  -- The column that holds this ID
  key          text not null,
  -- Only the columns that were sent, by their names
  given        jsonb not null,
  -- In bytes, so that nobody has to read all of them to know how much there is
  size         integer not null generated always as (octet_length(given::text)) stored,
  at           timestamptz not null default now(),
  -- When each column was last sent, in seconds since 1970
  times        jsonb not null,
  primary key (workspace_id, table_id, record_id),
  foreign key (org_id, workspace_id, table_id) references churngrid.source_tables (org_id, workspace_id, id) on delete cascade
);
alter table churngrid.record_changes enable row level security;
alter table churngrid.record_changes force row level security;
create policy tenant on churngrid.record_changes to churngrid_app
  using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
  with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id());
grant select, insert, update (key, given, at, times), delete on churngrid.record_changes to churngrid_app;
