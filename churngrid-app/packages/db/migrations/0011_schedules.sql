-- When a source is copied again by itself, and what has changed about its columns (FR-45 to FR-47).

alter table churngrid.sources
  add column every text not null default 'hand' check (every in ('hour', 'day', 'week', 'hand')),
  -- Null while nothing is planned: by hand only, or until somebody has settled what is wrong
  add column due_at timestamptz,
  -- Which tables changed, and the copy that noticed. What was found is kept as files, because it quotes rows
  add column changed jsonb check (length(changed::text) <= 40000),
  -- A new file is the only thing that changes a file
  add constraint sources_file_by_hand check (kind <> 'file' or every = 'hand'),
  add constraint sources_due check (due_at is null or every <> 'hand');
create index sources_due on churngrid.sources (due_at) where due_at is not null and removed_at is null;
-- Columns that turned up in the source and are not copied, by name and type only
alter table churngrid.source_tables add column added jsonb not null default '[]' check (length(added::text) <= 60000);

-- Databases that are here already begin with the usual one, once a night. Not even the owner sees rows otherwise
alter table churngrid.sources no force row level security;
update churngrid.sources set every = 'day', due_at = now() + interval '1 day' where kind = 'postgres' and removed_at is null;
alter table churngrid.sources force row level security;

grant update (every, due_at, changed) on churngrid.sources to churngrid_app;
grant update (added) on churngrid.source_tables to churngrid_app;

-- Whose turn it is, whoever's it is. The worker then binds that tenant to do it
grant select (id, due_at) on churngrid.sources to churngrid_lookup;
create function churngrid.sources_due(p_most integer) returns table (org_id text, workspace_id text, id text)
language sql stable security definer set search_path = pg_catalog as $$
  select s.org_id, s.workspace_id, s.id from churngrid.sources s
   where s.due_at <= now() and s.removed_at is null
   order by s.due_at limit p_most
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.sources_due(integer) owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.sources_due(integer) from public;
grant execute on function churngrid.sources_due(integer) to churngrid_app;
