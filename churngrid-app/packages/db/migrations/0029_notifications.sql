-- What people are told about, one row for each of them (T9.5). It says what happened and to what by its ID. Names are
-- looked up when somebody reads it.
create table churngrid.notifications (
  id           text primary key check (id ~ '^ntf_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  user_id      text not null,
  kind         text not null check (length(kind) <= 40),
  ref          text not null check (length(ref) <= 80),
  -- Whoever did it, if somebody should know
  person       text,
  created_at   timestamptz not null default now(),
  read_at      timestamptz,
  -- Since when it is put right, for what goes on until then
  over_at      timestamptz,
  -- When it is emailed. Null when that is done, or not wanted
  mail_at      timestamptz,
  mail_tries   smallint not null default 0,
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade,
  -- Gone with whoever leaves
  foreign key (org_id, user_id) references churngrid.memberships (org_id, user_id) on delete cascade
);
create index notifications_newest on churngrid.notifications (workspace_id, user_id, created_at desc);
create index notifications_open on churngrid.notifications (workspace_id, ref) where over_at is null;
create index notifications_by_member on churngrid.notifications (org_id, user_id);
create index notifications_to_mail on churngrid.notifications (mail_at) where mail_at is not null;
alter table churngrid.notifications enable row level security;
alter table churngrid.notifications force  row level security;
create policy tenant on churngrid.notifications to churngrid_app
  using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
  with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id());
create policy lookup on churngrid.notifications to churngrid_lookup using (true);
grant select, insert, update (read_at, over_at, mail_at, mail_tries)
  on churngrid.notifications to churngrid_app;

-- What somebody does not want by email from this organisation
alter table churngrid.memberships
  add column no_mail text[] not null default '{}' check (cardinality(no_mail) <= 20);
grant update (no_mail) on churngrid.memberships to churngrid_app;

grant select (org_id, workspace_id, user_id, created_at, mail_at), delete on churngrid.notifications to churngrid_lookup;
-- Whose email is due, whoever's it is. The worker then binds that tenant to write it
create function churngrid.notifications_due(p_most integer)
returns table (org_id text, workspace_id text, user_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select n.org_id, n.workspace_id, n.user_id from churngrid.notifications n
   where n.mail_at <= now() group by n.org_id, n.workspace_id, n.user_id order by min(n.mail_at) limit p_most
$$;
create function churngrid.notifications_tidy() returns void
language sql security definer set search_path = pg_catalog as $$
  delete from churngrid.notifications where created_at < now() - interval '90 days'
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.notifications_due(integer) owner to churngrid_lookup;
alter function churngrid.notifications_tidy() owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.notifications_due(integer), churngrid.notifications_tidy() from public;
grant execute on function churngrid.notifications_due(integer), churngrid.notifications_tidy() to churngrid_app;
