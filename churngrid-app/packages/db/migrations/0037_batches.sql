-- Records that are scored together and not kept as clients (FR-91 and 13.1 in the plan): sent over the public API, or as a
-- file. The records and their answers are files. After a week all of it goes
create table churngrid.batches (
  id           text primary key check (id ~ '^bat_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  at           timestamptz not null default now(),
  person       text not null,
  route        text not null check (length(route) between 1 and 60),
  -- What the file was called. Null for what came over the API
  name         text check (length(name) between 1 and 200),
  -- The file itself, until it has been read
  upload_id    text,
  -- Null while the records are still arriving
  job_id       text,
  -- Null until they are counted
  records      integer check (records >= 0),
  -- How it ended: what is said about all of them, or why there is nothing
  result       jsonb check (length(result::text) <= 2000000),
  problem      text check (length(problem) between 1 and 2000),
  until        timestamptz not null default now() + interval '7 days',
  foreign key (org_id, workspace_id, goal_id) references churngrid.goals (org_id, workspace_id, id) on delete cascade
);
create index batches_goal on churngrid.batches (goal_id, at desc, id desc);
create index batches_until on churngrid.batches (until);
alter table churngrid.batches enable row level security;
alter table churngrid.batches force row level security;
create policy tenant on churngrid.batches to churngrid_app
  using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
  with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id());
grant select, insert, update (job_id, records, result, problem, until), delete on churngrid.batches to churngrid_app;

-- Which workspaces have some whose week is over
create policy lookup on churngrid.batches for select to churngrid_lookup using (true);
grant select (org_id, workspace_id, until) on churngrid.batches to churngrid_lookup;
create function churngrid.batches_over(p_most integer) returns table (org_id text, workspace_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select distinct b.org_id, b.workspace_id from churngrid.batches b where b.until <= now() limit p_most
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.batches_over(integer) owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.batches_over(integer) from public;
grant execute on function churngrid.batches_over(integer) to churngrid_app;
