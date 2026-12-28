-- Keys for other systems (FR-125 to FR-127). Each works in one workspace, and only its fingerprint is kept.
create table churngrid.api_keys (
  id           text primary key check (id ~ '^key_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  person       text not null,
  name         text not null check (length(trim(name)) between 1 and 80),
  -- The first characters, so that somebody can tell which key a system holds
  start        text not null check (length(start) = 12),
  hash         bytea not null unique check (length(hash) = 32),
  can          text[] not null
               check (cardinality(can) > 0 and can <@ array['scores:write', 'scores:read', 'records:write', 'models:read']),
  -- Addresses and ranges it may be used from. None means any
  addresses    text[] not null default '{}' check (cardinality(addresses) <= 50),
  days         smallint not null check (days in (30, 90, 365)),
  created_at   timestamptz not null default now(),
  -- Sooner than its days once it has been replaced
  expires_at   timestamptz not null,
  replaced_at  timestamptz,
  revoked_at   timestamptz,
  used_at      timestamptz,
  -- When it was last refused, for each reason. The trail gets one entry an hour, or a forgotten script would fill it
  refused      jsonb not null default '{}' check (length(refused::text) <= 1000),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);
create index api_keys_by_workspace on churngrid.api_keys (workspace_id, created_at desc);
alter table churngrid.api_keys enable row level security;
alter table churngrid.api_keys force  row level security;
create policy tenant on churngrid.api_keys to churngrid_app
  using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
  with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id());
grant select, insert, update (expires_at, replaced_at, revoked_at, used_at, refused) on churngrid.api_keys to churngrid_app;

-- Whose key this is, for whoever holds the whole of it. The API then binds that tenant to read the rest
create policy lookup on churngrid.api_keys for select to churngrid_lookup using (true);
grant select (id, org_id, workspace_id, hash) on churngrid.api_keys to churngrid_lookup;
create function churngrid.api_key_of(p_hash bytea) returns table (id text, org_id text, workspace_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select k.id, k.org_id, k.workspace_id from churngrid.api_keys k where k.hash = p_hash
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.api_key_of(bytea) owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.api_key_of(bytea) from public;
grant execute on function churngrid.api_key_of(bytea) to churngrid_app;
