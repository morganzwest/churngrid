-- Passkeys, and asking again before a risky change (FR-14, FR-18 to FR-20).
create table churngrid.passkeys (
  id            text primary key check (id ~ '^pky_[0-9A-HJKMNP-TV-Z]{26}$'),
  user_id       text not null references churngrid.users (id) on delete cascade,
  -- The public half. There is nothing secret here
  credential_id text not null unique check (length(credential_id) <= 1400),
  public_key    bytea not null,
  counter       bigint not null default 0,
  transports    text[] not null default '{}',
  name          text not null check (length(name) between 1 and 60),
  created_at    timestamptz not null default now(),
  used_at       timestamptz
);
create index passkeys_by_user on churngrid.passkeys (user_id);

-- What a device was asked to sign. Each is answered once, within five minutes
create table churngrid.challenges (
  hash       bytea primary key check (length(hash) = 32),
  kind       text not null check (kind in ('add', 'sign-in', 'again')),
  session_id text references churngrid.sessions (id) on delete cascade,
  expires_at timestamptz not null,
  check ((kind = 'sign-in') = (session_id is null))
);

do $$ declare name text; begin
  foreach name in array array['passkeys', 'challenges'] loop
    execute format('alter table churngrid.%I enable row level security', name);
    execute format('alter table churngrid.%I force row level security', name);
    execute format('create policy people on churngrid.%I to churngrid_auth using (true) with check (true)', name);
    execute format('grant select, insert, update, delete on churngrid.%I to churngrid_auth', name);
  end loop;
end $$;

alter table churngrid.mails drop constraint mails_kind_check;
alter table churngrid.mails add constraint mails_kind_check check (kind in
  ('confirm', 'known', 'reset', 'locked', 'changed', 'protected', 'recovery', 'codes', 'moved', 'new-codes', 'passkey'));
