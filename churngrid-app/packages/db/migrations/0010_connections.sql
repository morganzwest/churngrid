-- Somebody's own database as a source: where it is, and how to sign in (FR-32 to FR-36).

-- A new sign-in is a new row. The password is only ever in `sealed_values`
create table churngrid.connections (
  id           text primary key check (id ~ '^cn_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  person       text not null,
  kind         text not null check (kind in ('postgres')),
  host         text not null check (length(host) between 1 and 253),
  port         integer not null check (port between 1024 and 65535),
  database     text not null check (length(database) between 1 and 128),
  username     text not null check (length(username) between 1 and 128),
  -- The certificate of an authority its owner made. Not a secret
  authority    text check (length(authority) <= 20000),
  -- Checked at the end, so that a workspace and everything in it can be deleted in one go
  credential   text not null references churngrid.sealed_values (id) deferrable initially deferred,
  status       text not null default 'testing' check (status in ('testing', 'ready', 'refused', 'used')),
  -- Why it was refused, in our words, and which part of the form it is about
  problem      jsonb check (length(problem::text) <= 2000),
  job_id       text,
  created_at   timestamptz not null default now(),
  -- For one that a source uses, when to delete what the first look found. Null once that is done
  expires_at   timestamptz default now() + interval '24 hours',
  unique (org_id, workspace_id, id),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);
create index connections_ending on churngrid.connections (expires_at) where expires_at is not null;

-- How often something was tried, by a fingerprint of what it was. For the whole organisation, or trying from one
-- workspace after another would get around it (FR-33)
create table churngrid.connection_tries (
  org_id text not null references churngrid.organisations (id) on delete cascade,
  what   bytea not null check (octet_length(what) = 32),
  count  integer not null,
  until  timestamptz not null,
  primary key (org_id, what)
);

alter table churngrid.sources drop constraint sources_kind_check;
alter table churngrid.sources add constraint sources_kind_check check (kind in ('file', 'postgres'));
alter table churngrid.sources add column connection_id text;
alter table churngrid.sources add foreign key (org_id, workspace_id, connection_id)
  references churngrid.connections (org_id, workspace_id, id) deferrable initially deferred;
-- How far the last copy came, for a table that says when a row was changed
alter table churngrid.source_tables add column synced jsonb check (length(synced::text) <= 1000);

do $$
declare t text;
begin
  foreach t in array array['connections', 'connection_tries'] loop
    execute format('alter table churngrid.%I enable row level security', t);
    execute format('alter table churngrid.%I force row level security', t);
  end loop;
end $$;
create policy tenant on churngrid.connections to churngrid_app
  using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
  with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id());
create policy tenant on churngrid.connection_tries to churngrid_app
  using (org_id = churngrid.org_id()) with check (org_id = churngrid.org_id());
grant select, insert, delete, update (status, problem, job_id, expires_at) on churngrid.connections to churngrid_app;
grant select, insert, delete, update (count, until) on churngrid.connection_tries to churngrid_app;
grant update (connection_id) on churngrid.sources to churngrid_app;
grant update (synced) on churngrid.source_tables to churngrid_app;

create policy lookup on churngrid.connections for select to churngrid_lookup using (true);
grant select (org_id, workspace_id, expires_at) on churngrid.connections to churngrid_lookup;
grant create on schema churngrid to churngrid_lookup;
create or replace function churngrid.sources_to_tidy(p_most integer) returns table (org_id text, workspace_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select u.org_id, u.workspace_id from churngrid.uploads u where u.expires_at <= now()
  union
  select c.org_id, c.workspace_id from churngrid.connections c where c.expires_at <= now()
  union
  select s.org_id, s.workspace_id from churngrid.sources s
   where s.removed_at <= now() - interval '30 days' and s.cleared_at is null
  limit p_most
$$;
revoke create on schema churngrid from churngrid_lookup;
