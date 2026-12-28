-- Accounting systems as sources, approved over there and only ever read (FR-139)

-- Somebody is on the way there and back. What they come back with fits once, and only them and this workspace
create table churngrid.approval_trips (
  hash         bytea primary key check (octet_length(hash) = 32),
  org_id       text not null,
  workspace_id text not null,
  person       text not null,
  kind         text not null check (kind in ('xero')),
  created_at   timestamptz not null default now(),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);
create index approval_trips_by_workspace on churngrid.approval_trips (workspace_id, created_at);
alter table churngrid.approval_trips enable row level security;
alter table churngrid.approval_trips force row level security;
create policy tenant on churngrid.approval_trips to churngrid_app
  using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
  with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id());
grant select, insert, delete on churngrid.approval_trips to churngrid_app;

-- The user is the company, and the credential is what opens its books
alter table churngrid.connections
  drop constraint connections_kind_check,
  add constraint connections_kind_check check (kind in ('postgres', 'mysql', 'sqlserver', 's3', 'hubspot', 'xero')),
  drop constraint connections_port_check,
  add constraint connections_port_check
    check (port between 1024 and 65535 or (kind in ('s3', 'hubspot', 'xero') and port = 443)),
  -- When to look whether the approval still stands
  add column check_at timestamptz;
create index connections_to_check on churngrid.connections (check_at) where check_at is not null;
grant update (credential, check_at) on churngrid.connections to churngrid_app;
alter table churngrid.sources drop constraint sources_kind_check;
alter table churngrid.sources add constraint sources_kind_check
  check (kind in ('file', 'postgres', 'mysql', 'sqlserver', 's3', 'hubspot', 'xero'));

grant select (id, kind, username, status, check_at) on churngrid.connections to churngrid_lookup;
create function churngrid.approvals_due(p_most integer) returns table (org_id text, workspace_id text, id text)
language sql stable security definer set search_path = pg_catalog as $$
  select c.org_id, c.workspace_id, c.id from churngrid.connections c
   where c.status = 'used' and c.check_at <= now() order by c.check_at limit p_most
$$;
-- Whether anybody has this company connected. Over there it is one approval, and giving it back would end theirs too
create function churngrid.approval_used(p_kind text, p_company text) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select exists (select 1 from churngrid.connections c where c.kind = p_kind and c.username = p_company)
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.approvals_due(integer) owner to churngrid_lookup;
alter function churngrid.approval_used(text, text) owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.approvals_due(integer), churngrid.approval_used(text, text) from public;
grant execute on function churngrid.approvals_due(integer), churngrid.approval_used(text, text) to churngrid_app;
