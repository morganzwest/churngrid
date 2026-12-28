-- A company's directory, which adds and suspends people and gives them roles by SCIM (FR-25 to FR-27).
create table churngrid.scim_tokens (
  id         text primary key check (id ~ '^sct_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id     text not null references churngrid.organisations (id) on delete cascade,
  hash       bytea not null unique check (length(hash) = 32),
  -- The beginning of it, so that people can tell two apart
  prefix     text not null check (length(prefix) between 6 and 12),
  created_at timestamptz not null default now(),
  used_at    timestamptz
);
create index scim_tokens_by_org on churngrid.scim_tokens (org_id);

create table churngrid.scim_groups (
  id          text primary key check (id ~ '^scg_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id      text not null references churngrid.organisations (id) on delete cascade,
  name        text not null check (length(trim(name)) between 1 and 256),
  external_id text check (length(external_id) between 1 and 400),
  -- Never Owner (FR-26). Null for a group that gives none
  role        text check (role in ('admin', 'analyst', 'manager', 'viewer')),
  created_at  timestamptz not null default now(),
  changed_at  timestamptz not null default now(),
  unique (org_id, id)
);
create unique index scim_groups_by_name on churngrid.scim_groups (org_id, lower(name));

create table churngrid.scim_group_members (
  org_id   text not null,
  group_id text not null,
  user_id  text not null,
  primary key (org_id, group_id, user_id),
  foreign key (org_id, group_id) references churngrid.scim_groups (org_id, id) on delete cascade,
  foreign key (org_id, user_id) references churngrid.memberships (org_id, user_id) on delete cascade
);
create index scim_group_members_by_user on churngrid.scim_group_members (org_id, user_id);

do $$ declare name text; begin
  foreach name in array array['scim_tokens', 'scim_groups', 'scim_group_members'] loop
    execute format('alter table churngrid.%I enable row level security', name);
    execute format('alter table churngrid.%I force row level security', name);
    execute format('create policy tenant on churngrid.%I to churngrid_app
      using (org_id = churngrid.org_id()) with check (org_id = churngrid.org_id())', name);
    execute format('grant select, insert, update, delete on churngrid.%I to churngrid_app', name);
  end loop;
end $$;

alter table churngrid.memberships
  -- Whether a group of the directory gave the role. Somebody who leaves the group then loses it
  add column by_group    boolean not null default false check (not by_group or role <> 'owner'),
  -- What the directory calls them, and the parts of their name as it sent them
  add column external_id text check (length(external_id) between 1 and 400),
  add column names       jsonb not null default '{}',
  add column changed_at  timestamptz not null default now();
grant update (by_group, external_id, names, changed_at) on churngrid.memberships to churngrid_app;

-- Whose token it is. Asked before anybody is known
create policy lookup on churngrid.scim_tokens for select to churngrid_lookup using (true);
grant select (id, org_id, hash) on churngrid.scim_tokens to churngrid_lookup;
create function churngrid.directory_of(p_hash bytea) returns table (org_id text, token_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select t.org_id, t.id from churngrid.scim_tokens t where t.hash = p_hash
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.directory_of(bytea) owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.directory_of(bytea) from public;
grant execute on function churngrid.directory_of(bytea) to churngrid_app;
