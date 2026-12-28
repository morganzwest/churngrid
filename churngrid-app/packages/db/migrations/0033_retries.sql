-- What a request with an Idempotency-Key made, so that the same one again makes nothing new for 24 hours (FR-121 in the
-- plan). The answer itself is with what was made. Only fingerprints are here: both can have the ID of a client in them
create table churngrid.retries (
  org_id       text not null,
  workspace_id text not null,
  -- The API key. Two systems may choose the same words
  person       text not null,
  retry        bytea not null check (length(retry) = 32),
  at           timestamptz not null default now(),
  -- Of the whole request, for one that uses the words again for something else
  asked        bytea not null check (length(asked) = 32),
  made         text not null check (length(made) between 1 and 40),
  primary key (workspace_id, person, retry),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);
create index retries_at on churngrid.retries (at);
alter table churngrid.retries enable row level security;
alter table churngrid.retries force row level security;
create policy tenant on churngrid.retries to churngrid_app
  using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
  with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id());
grant select, insert, update (at, asked, made) on churngrid.retries to churngrid_app;

-- Those of a workspace that sends nothing any more go too
create policy lookup on churngrid.retries to churngrid_lookup using (true);
grant select (at), delete on churngrid.retries to churngrid_lookup;
create function churngrid.retries_tidy() returns void
language sql security definer set search_path = pg_catalog as $$
  delete from churngrid.retries where at < now() - interval '24 hours'
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.retries_tidy() owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.retries_tidy() from public;
grant execute on function churngrid.retries_tidy() to churngrid_app;
