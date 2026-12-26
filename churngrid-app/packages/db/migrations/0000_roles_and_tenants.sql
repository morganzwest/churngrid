-- Tables belong to churngrid_owner. The application signs in as churngrid_app, which owns nothing,
-- cannot bypass row-level security and cannot create anything (SEC-1).
-- churngrid_ledger owns the audit functions. churngrid_privacy may remove the detail of an audit entry.

create schema if not exists churngrid authorization churngrid_owner;
grant usage on schema churngrid to churngrid_app, churngrid_ledger, churngrid_privacy;

create table churngrid.organisations (
  id         text primary key check (id ~ '^org_[0-9A-HJKMNP-TV-Z]{26}$'),
  name       text not null check (length(trim(name)) between 1 and 120),
  created_at timestamptz not null default now()
);

create table churngrid.workspaces (
  id         text primary key check (id ~ '^ws_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id     text not null references churngrid.organisations (id) on delete cascade,
  name       text not null check (length(trim(name)) between 1 and 120),
  created_at timestamptz not null default now(),
  unique (org_id, name),
  -- Lets later tables point at a workspace and its organisation together, so the two can never disagree
  unique (org_id, id)
);

-- Who the current transaction belongs to. Null outside withTenant, and nothing equals null, so every table looks empty.
create function churngrid.org_id() returns text language sql stable parallel safe
  as $$ select nullif(current_setting('app.org_id', true), '') $$;
create function churngrid.workspace_id() returns text language sql stable parallel safe
  as $$ select nullif(current_setting('app.workspace_id', true), '') $$;

alter table churngrid.organisations enable row level security;
alter table churngrid.organisations force  row level security;
create policy tenant on churngrid.organisations to churngrid_app
  using (id = churngrid.org_id()) with check (id = churngrid.org_id());

alter table churngrid.workspaces enable row level security;
alter table churngrid.workspaces force  row level security;
create policy tenant on churngrid.workspaces to churngrid_app
  using (org_id = churngrid.org_id()) with check (org_id = churngrid.org_id());

grant select, insert, update, delete on churngrid.organisations, churngrid.workspaces to churngrid_app;

-- Run at the end of every migration. A table without protection stops the build (T0.4).
create function churngrid.unprotected() returns table (name text, problem text)
language sql stable set search_path = pg_catalog as $$
  select c.relname::text,
         case when not c.relrowsecurity then 'row-level security is off'
              when not c.relforcerowsecurity then 'row-level security is not forced'
              when not exists (select 1 from pg_policy p where p.polrelid = c.oid) then 'has no policy'
              when pg_get_userbyid(c.relowner) in ('churngrid_app', 'churngrid_privacy') then 'belongs to the application' end
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'churngrid' and c.relkind in ('r', 'p', 'f', 'm', 'v') and c.relname <> 'migrations'
     and (not c.relrowsecurity or not c.relforcerowsecurity
          or not exists (select 1 from pg_policy p where p.polrelid = c.oid)
          or pg_get_userbyid(c.relowner) in ('churngrid_app', 'churngrid_privacy'))
$$;
