-- What the worker and the backups last said about themselves, for the page Installation (FR-177). It belongs to the
-- installation and not to a tenant, and says nothing about any organisation
create table churngrid.programs (
  name    text primary key check (name in ('worker', 'backup')),
  release text not null check (length(release) <= 60),
  -- When this release was first heard from
  since   timestamptz not null default now(),
  at      timestamptz not null default now(),
  told    jsonb not null default '{}' check (jsonb_typeof(told) = 'object' and length(told::text) <= 4000)
);
alter table churngrid.programs enable row level security;
alter table churngrid.programs force  row level security;
create policy everyone on churngrid.programs for select to churngrid_app using (true);
create policy lookup on churngrid.programs to churngrid_lookup using (true) with check (true);
grant select on churngrid.programs to churngrid_app;
grant select, insert, update on churngrid.programs to churngrid_lookup;

-- The backups may open no table, so this is the one thing that they can write. Which program it is about follows from
-- who signed in, so neither can speak for the other
create function churngrid.program_told(p_release text, p_told jsonb) returns void
language sql security definer set search_path = pg_catalog as $$
  insert into churngrid.programs as p (name, release, told)
  values (case session_user when 'churngrid_backup' then 'backup' else 'worker' end, p_release, p_told)
  on conflict (name) do update set
    since = case when p.release = excluded.release then p.since else now() end,
    release = excluded.release, told = excluded.told, at = now()
$$;

-- Whether the organisation of this transaction runs the installation: the one that was made first. The others on it
-- are its customers, and have no business knowing how it is doing
create function churngrid.runs_installation() returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce(churngrid.org_id() = (select o.id from churngrid.organisations o order by o.created_at, o.id limit 1), false)
$$;

grant create on schema churngrid to churngrid_lookup;
alter function churngrid.program_told(text, jsonb) owner to churngrid_lookup;
alter function churngrid.runs_installation() owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.program_told(text, jsonb), churngrid.runs_installation() from public;
grant execute on function churngrid.program_told(text, jsonb) to churngrid_app, churngrid_backup;
grant execute on function churngrid.runs_installation() to churngrid_app;
grant usage on schema churngrid to churngrid_backup;
