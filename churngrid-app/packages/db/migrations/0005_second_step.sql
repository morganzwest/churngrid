-- The second step: authenticator apps, recovery codes and trusted devices (FR-14 to FR-16).
create table churngrid.authenticators (
  user_id      text not null references churngrid.users (id) on delete cascade,
  -- Waiting until its first code is given. The old one keeps working until then (FR-20)
  state        text not null check (state in ('waiting', 'active')),
  -- The key is sealed with this organisation's data key (SEC-10). An organisation cannot be deleted
  -- while it holds somebody's second step, or a password alone would let anyone set up a new one
  org_id       text not null references churngrid.organisations (id) on delete restrict,
  sealed_id    text not null,
  -- The last 30 seconds a code was accepted for. That code and earlier ones are refused
  used_step    bigint not null default 0,
  -- Only the sign-in that asked for a new one can see its key again or finish it
  session_id   text,
  created_at   timestamptz not null default now(),
  primary key (user_id, state)
);

create table churngrid.recovery_codes (
  user_id text not null references churngrid.users (id) on delete cascade,
  hash    bytea not null check (length(hash) = 32),
  used_at timestamptz,
  primary key (user_id, hash)
);

create table churngrid.trusted_devices (
  id         text primary key check (id ~ '^dev_[0-9A-HJKMNP-TV-Z]{26}$'),
  hash       bytea not null unique check (length(hash) = 32),
  user_id    text not null references churngrid.users (id) on delete cascade,
  device     text not null check (length(device) <= 200),
  created_at timestamptz not null default now(),
  seen_at    timestamptz not null default now()
);
create index trusted_devices_by_user on churngrid.trusted_devices (user_id);

do $$ declare name text; begin
  foreach name in array array['authenticators', 'recovery_codes', 'trusted_devices'] loop
    execute format('alter table churngrid.%I enable row level security', name);
    execute format('alter table churngrid.%I force row level security', name);
    execute format('create policy people on churngrid.%I to churngrid_auth using (true) with check (true)', name);
    execute format('grant select, insert, update, delete on churngrid.%I to churngrid_auth', name);
  end loop;
end $$;

-- When a code or a passkey was last given in this session (FR-18)
alter table churngrid.sessions add column proved_at timestamptz;
alter table churngrid.mails drop constraint mails_kind_check;
alter table churngrid.mails add constraint mails_kind_check
  check (kind in ('confirm', 'known', 'reset', 'locked', 'changed', 'protected', 'recovery', 'codes'));

alter table churngrid.organisations
  add column trust_days    smallint not null default 30 check (trust_days in (0, 7, 30)),
  add column session_hours smallint not null default 12 check (session_hours in (4, 8, 12, 24));

drop function churngrid.organisations_of(text);
create function churngrid.organisations_of(p_user text)
returns table (org_id text, name text, role text, status text, trust_days smallint, session_hours smallint)
language sql stable security definer set search_path = pg_catalog as $$
  select m.org_id, o.name, m.role, m.status, o.trust_days, o.session_hours
    from churngrid.memberships m join churngrid.organisations o on o.id = m.org_id
   where m.user_id = p_user order by o.name, o.id
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.organisations_of(text) owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.organisations_of(text) from public;
grant execute on function churngrid.organisations_of(text) to churngrid_auth;
