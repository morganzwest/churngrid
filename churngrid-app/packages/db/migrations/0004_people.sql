-- Who people are. These tables belong to no tenant, so the application's own role cannot read them at all (SEC-1).
-- Only packages/auth takes on churngrid_auth, for one transaction at a time.
grant usage on schema churngrid to churngrid_auth;

create table churngrid.users (
  id          text primary key check (id ~ '^usr_[0-9A-HJKMNP-TV-Z]{26}$'),
  email       text not null unique check (email = lower(email) and length(email) between 3 and 254),
  name        text not null check (length(trim(name)) between 1 and 120),
  -- Argon2id with its settings. Null for somebody who only signs in another way
  password    text check (password like '$argon2id$%'),
  password_at timestamptz,
  created_at  timestamptz not null default now()
);

-- Somebody who asked for an account and has not yet shown that the address is theirs
create table churngrid.sign_ups (
  id           text primary key check (id ~ '^sup_[0-9A-HJKMNP-TV-Z]{26}$'),
  email        text not null check (email = lower(email) and length(email) between 3 and 254),
  name         text not null check (length(trim(name)) between 1 and 120),
  organisation text not null check (length(trim(organisation)) between 1 and 120),
  password     text not null check (password like '$argon2id$%'),
  created_at   timestamptz not null default now()
);

-- An email waiting to be sent. It holds no link: the sender makes one when it sends, so no secret waits here (SEC-12)
create table churngrid.mails (
  id          text primary key check (id ~ '^mail_[0-9A-HJKMNP-TV-Z]{26}$'),
  kind        text not null check (kind in ('confirm', 'known', 'reset', 'locked', 'changed')),
  user_id     text references churngrid.users (id) on delete cascade,
  sign_up_id  text references churngrid.sign_ups (id) on delete cascade,
  created_at  timestamptz not null default now(),
  run_after   timestamptz not null default now(),
  tries       integer not null default 0,
  lease_until timestamptz,
  sent_at     timestamptz,
  check (num_nonnulls(user_id, sign_up_id) = 1)
);
create index mails_waiting on churngrid.mails (run_after) where sent_at is null;

-- A link that was emailed. Only its fingerprint is kept (SEC-11)
create table churngrid.links (
  hash       bytea primary key check (length(hash) = 32),
  kind       text not null check (kind in ('confirm', 'reset')),
  user_id    text references churngrid.users (id) on delete cascade,
  sign_up_id text references churngrid.sign_ups (id) on delete cascade,
  expires_at timestamptz not null,
  used_at    timestamptz,
  check (num_nonnulls(user_id, sign_up_id) = 1)
);

create table churngrid.sessions (
  id         text primary key check (id ~ '^ses_[0-9A-HJKMNP-TV-Z]{26}$'),
  hash       bytea not null unique check (length(hash) = 32),
  user_id    text not null references churngrid.users (id) on delete cascade,
  -- After a password alone a person can only reach the second step (FR-14)
  strength   text not null check (strength in ('password', 'full')),
  device     text not null check (length(device) <= 200),
  address    text check (length(address) <= 60),
  created_at timestamptz not null default now(),
  seen_at    timestamptz not null default now(),
  expires_at timestamptz not null
);
create index sessions_by_user on churngrid.sessions (user_id);

-- Wrong tries, by a fingerprint of the email or the address, whether or not anybody has that email (FR-17)
create table churngrid.tries (
  key          bytea primary key check (length(key) = 32),
  count        integer not null,
  since        timestamptz not null,
  locked_until timestamptz
);

do $$ declare name text; begin
  foreach name in array array['users', 'sign_ups', 'mails', 'links', 'sessions', 'tries'] loop
    execute format('alter table churngrid.%I enable row level security', name);
    execute format('alter table churngrid.%I force row level security', name);
    execute format('create policy people on churngrid.%I to churngrid_auth using (true) with check (true)', name);
    execute format('grant select, insert, update, delete on churngrid.%I to churngrid_auth', name);
  end loop;
end $$;

-- Which organisations a person belongs to, and as what. This one is a tenant's
create table churngrid.memberships (
  org_id     text not null references churngrid.organisations (id) on delete cascade,
  user_id    text not null references churngrid.users (id) on delete cascade,
  role       text not null check (role in ('owner', 'admin', 'analyst', 'manager', 'viewer')),
  status     text not null default 'active' check (status in ('active', 'suspended')),
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index memberships_by_user on churngrid.memberships (user_id);
alter table churngrid.memberships enable row level security;
alter table churngrid.memberships force  row level security;
create policy tenant on churngrid.memberships to churngrid_app
  using (org_id = churngrid.org_id()) with check (org_id = churngrid.org_id());
create policy lookup on churngrid.memberships for select to churngrid_lookup using (true);
create policy lookup on churngrid.organisations for select to churngrid_lookup using (true);
grant select, insert, delete, update (role, status) on churngrid.memberships to churngrid_app;
grant select on churngrid.memberships, churngrid.organisations to churngrid_lookup;

create function churngrid.organisations_of(p_user text)
returns table (org_id text, name text, role text, status text)
language sql stable security definer set search_path = pg_catalog as $$
  select m.org_id, o.name, m.role, m.status from churngrid.memberships m join churngrid.organisations o on o.id = m.org_id
   where m.user_id = p_user order by o.name, o.id
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.organisations_of(text) owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.organisations_of(text) from public;
grant execute on function churngrid.organisations_of(text) to churngrid_auth;
