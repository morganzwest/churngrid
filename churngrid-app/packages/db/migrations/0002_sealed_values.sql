-- churngrid_lookup owns the few narrow questions that have to be asked across every organisation, such as
-- "whose keys still need wrapping again". Each is one function that answers with IDs and never with contents.
grant usage on schema churngrid to churngrid_lookup;

-- One data key for each organisation, wrapped by the installation's key (SEC-10).
-- A new version is made when the data key itself is changed. Old versions stay, to open what they sealed.
create table churngrid.org_keys (
  org_id       text not null references churngrid.organisations (id) on delete cascade,
  version      integer not null check (version > 0),
  -- Gone once destroyed. Everything sealed with it can then never be read again
  wrapped      bytea,
  wrapped_by   text not null,
  created_at   timestamptz not null default now(),
  destroyed_at timestamptz,
  primary key (org_id, version),
  check ((wrapped is null) = (destroyed_at is not null))
);
alter table churngrid.org_keys enable row level security;
alter table churngrid.org_keys force  row level security;
create policy tenant on churngrid.org_keys to churngrid_app
  using (org_id = churngrid.org_id()) with check (org_id = churngrid.org_id());
create policy lookup on churngrid.org_keys for select to churngrid_lookup using (true);
grant select, insert, update (wrapped, wrapped_by, destroyed_at) on churngrid.org_keys to churngrid_app;
grant select on churngrid.org_keys to churngrid_lookup;

create table churngrid.sealed_values (
  id           text primary key check (id ~ '^sv_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null references churngrid.organisations (id) on delete cascade,
  workspace_id text,
  purpose      text not null check (length(purpose) between 1 and 60),
  key_version  integer not null,
  nonce        bytea not null check (length(nonce) = 12),
  tag          bytea not null check (length(tag) = 16),
  ciphertext   bytea not null check (length(ciphertext) <= 65536),
  created_at   timestamptz not null default now(),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade,
  foreign key (org_id, key_version) references churngrid.org_keys (org_id, version)
);
create index sealed_values_by_tenant on churngrid.sealed_values (org_id, workspace_id);
alter table churngrid.sealed_values enable row level security;
alter table churngrid.sealed_values force  row level security;
-- A value that belongs to the organisation is not visible from a workspace, and the other way round
create policy tenant on churngrid.sealed_values to churngrid_app
  using      (org_id = churngrid.org_id() and workspace_id is not distinct from churngrid.workspace_id())
  with check (org_id = churngrid.org_id() and workspace_id is not distinct from churngrid.workspace_id());
-- No update: a changed credential is a new value, and the old one is deleted
grant select, insert, delete on churngrid.sealed_values to churngrid_app;

create function churngrid.org_keys_not_under(p_wrapped_by text) returns table (org_id text, version integer)
language sql stable security definer set search_path = pg_catalog as $$
  select k.org_id, k.version from churngrid.org_keys k
   where k.wrapped is not null and k.wrapped_by <> p_wrapped_by order by k.org_id, k.version
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.org_keys_not_under(text) owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.org_keys_not_under(text) from public;
grant execute on function churngrid.org_keys_not_under(text) to churngrid_app;
