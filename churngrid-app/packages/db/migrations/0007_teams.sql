-- Teams: invitations, the last Owner, and what a workspace is for (FR-10 to FR-12, FR-28).
alter table churngrid.workspaces add column about text not null default '' check (length(about) <= 200);
create unique index workspaces_by_name on churngrid.workspaces (org_id, lower(name));
alter table churngrid.users add column seen_at timestamptz;

create table churngrid.invitations (
  id         text primary key check (id ~ '^inv_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id     text not null references churngrid.organisations (id) on delete cascade,
  email      text not null check (email = lower(email) and length(email) between 3 and 254),
  name       text not null check (length(trim(name)) between 1 and 120),
  role       text not null check (role in ('owner', 'admin', 'analyst', 'manager', 'viewer')),
  invited_by text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  unique (org_id, email)
);
alter table churngrid.invitations enable row level security;
alter table churngrid.invitations force  row level security;
create policy tenant on churngrid.invitations to churngrid_app
  using (org_id = churngrid.org_id()) with check (org_id = churngrid.org_id());
grant select, insert, update, delete on churngrid.invitations to churngrid_app;

-- The email and its link belong to no person yet, so they say where the invitation is and who it is for
alter table churngrid.mails
  add column org_id text,
  add column invitation_id text references churngrid.invitations (id) on delete cascade,
  add column address text,
  drop constraint mails_check,
  drop constraint mails_kind_check,
  add constraint mails_for_one check (num_nonnulls(user_id, sign_up_id, invitation_id) = 1
    and num_nonnulls(org_id, invitation_id, address) in (0, 3)),
  add constraint mails_kind_check check (kind in ('confirm', 'known', 'reset', 'locked', 'changed', 'protected',
    'recovery', 'codes', 'moved', 'new-codes', 'passkey', 'invite'));
alter table churngrid.links
  add column org_id text,
  add column invitation_id text references churngrid.invitations (id) on delete cascade,
  drop constraint links_check,
  drop constraint links_kind_check,
  add constraint links_for_one check (num_nonnulls(user_id, sign_up_id, invitation_id) = 1
    and num_nonnulls(org_id, invitation_id) in (0, 2)),
  add constraint links_kind_check check (kind in ('confirm', 'reset', 'invite'));

-- An organisation always has an active Owner (FR-10). Checked here, so that no code and no two people at once can break it
create function churngrid.keep_an_owner() returns trigger language plpgsql as $$
begin
  if old.role = 'owner' and old.status = 'active'
     and (tg_op = 'DELETE' or new.role <> 'owner' or new.status <> 'active') then
    perform pg_advisory_xact_lock(hashtextextended('owners:' || old.org_id, 0));
    if exists (select 1 from churngrid.organisations o where o.id = old.org_id)
       and not exists (select 1 from churngrid.memberships m where m.org_id = old.org_id
                          and m.user_id <> old.user_id and m.role = 'owner' and m.status = 'active') then
      raise exception 'The last owner has to stay' using errcode = 'CG001';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger keep_an_owner before update or delete on churngrid.memberships
  for each row execute function churngrid.keep_an_owner();
