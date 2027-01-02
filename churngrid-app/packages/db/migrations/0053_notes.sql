-- What a restore may not undo (issue 3): who was erased, who was shut out, and what was being deleted. The worker writes
-- each of these down outside the database as well, and compares the two before it does anything else.

-- How far the list outside has come. `line` is the line of its own history that the database was on when the two were
-- last compared. PostgreSQL begins another one with every restore, so nobody has to say that there was one
create table churngrid.notes_kept (
  one  boolean primary key default true check (one),
  last bigint not null default 0 check (last >= 0),
  line text
);
create function churngrid.line_now() returns text language sql volatile set search_path = pg_catalog
  as $$ select left(pg_walfile_name(pg_current_wal_lsn()), 8) $$;

-- What still has to be written outside. Whatever changes here adds its row in the same transaction, so nothing that
-- happened is missing and nothing is written down that was undone
create table churngrid.notes_waiting (
  id           text primary key default gen_random_uuid()::text,
  seq          bigint not null generated always as identity,
  org_id       text not null references churngrid.organisations (id) on delete cascade,
  workspace_id text,
  kind         text not null check (kind in ('erasure', 'member-in', 'member-removed', 'member-suspended', 'key-open',
                 'key-closed', 'token-open', 'token-closed', 'deletion-asked', 'deletion-cancelled', 'deletion-begun')),
  -- What it is about, by its ID
  ref          text not null,
  body         jsonb not null default '{}' check (jsonb_typeof(body) = 'object'),
  at           timestamptz not null default clock_timestamp(),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);
create index notes_waiting_by_seq on churngrid.notes_waiting (seq);

-- What came back with a restore and waits for an Owner. Nobody gets in with it meanwhile
create table churngrid.came_back (
  org_id       text not null references churngrid.organisations (id) on delete cascade,
  workspace_id text,
  kind         text not null check (kind in ('member', 'key', 'token', 'erasure', 'notes')),
  ref          text not null,
  -- What had been done about it before the restore
  what         text not null check (length(what) <= 40),
  detail       jsonb not null default '{}' check (jsonb_typeof(detail) = 'object'),
  found_at     timestamptz not null default now(),
  primary key (org_id, kind, ref),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);

-- A token of a directory was deleted when somebody removed it. One that came back is there again, and lets nobody in
alter table churngrid.scim_tokens add column held_at timestamptz;

-- Everything from before this release that the trail still knows. Only while a backup can bring it back: older than the
-- oldest backup, it is of no use outside
alter table churngrid.organisations   no force row level security;
alter table churngrid.workspaces      no force row level security;
alter table churngrid.record_requests no force row level security;
alter table churngrid.ledger_entries  no force row level security;
alter table churngrid.memberships     no force row level security;
alter table churngrid.api_keys        no force row level security;
alter table churngrid.deletions       no force row level security;
alter table churngrid.programs        no force row level security;
alter table churngrid.org_keys        no force row level security;
insert into churngrid.notes_waiting (org_id, workspace_id, kind, ref, body, at)
select w.org_id, w.workspace_id, w.kind, w.ref, w.body, w.at from (
  select r.org_id, r.workspace_id, 'erasure' as kind, r.id as ref, r.confirmed_at as at,
         jsonb_build_object('goal', r.goal_id, 'number', r.number, 'record', coalesce(r.record_id, said.ref),
                            'alike', r.alike, 'person', r.person, 'confirmed', r.confirmed_at) as body
    from churngrid.record_requests r
    left join lateral (
      -- The request no longer has the ID once it is erased, and the trail keeps it (FR-155)
      select l.ref from churngrid.ledger_entries l
       where l.chain = r.workspace_id and l.org_id = r.org_id and l.type = 'privacy.erased' and l.ref is not null
         and (l.detail ->> 'request' = r.id
              or l.text = 'ERA-' || lpad(r.number::text, greatest(3, length(r.number::text)), '0') || ' was confirmed')
       order by l.seq desc limit 1
    ) said on true
   where r.kind = 'erasure' and r.number is not null and coalesce(r.record_id, said.ref) is not null
  union all
  select k.org_id, k.workspace_id, 'key-closed', k.id, coalesce(k.revoked_at, k.replaced_at),
         jsonb_build_object('revoked', k.revoked_at is not null, 'expires', k.expires_at)
    from churngrid.api_keys k where k.revoked_at is not null or k.replaced_at is not null
  union all
  select m.org_id, null, 'member-suspended', m.user_id, m.changed_at, '{}'
    from churngrid.memberships m where m.status = 'suspended'
  union all
  select l.org_id, null, 'member-removed', l.ref, max(l.at), '{}'
    from churngrid.ledger_entries l
   where l.chain = l.org_id and l.ref like 'usr\_%'
     and (l.type = 'member.removed' or (l.type = 'scim.changed' and l.text = 'Removed someone from the team'))
     and not exists (select 1 from churngrid.memberships m where m.org_id = l.org_id and m.user_id = l.ref)
   group by l.org_id, l.ref
  union all
  select d.org_id, d.workspace_id, case when d.removing_since is null then 'deletion-asked' else 'deletion-begun' end,
         coalesce(d.workspace_id, d.org_id), coalesce(d.removing_since, d.asked_at),
         jsonb_build_object('person', d.person, 'asked', d.asked_at, 'due', d.due_at, 'since', d.removing_since)
    from churngrid.deletions d
) w
  join churngrid.organisations o on o.id = w.org_id
  left join churngrid.workspaces s on s.org_id = w.org_id and s.id = w.workspace_id
 where (w.workspace_id is null or s.id is not null)
   and w.at >= coalesce((select (p.told ->> 'from')::timestamptz from churngrid.programs p where p.name = 'backup'), '-infinity')
 order by w.at, w.ref;
-- An organisation gets its key with the first thing that is sealed for it. One that has none yet gets it with this note,
-- or a backup from before that could not open the later ones. Everyone who comes after this release brings a note along
insert into churngrid.notes_waiting (org_id, kind, ref)
select distinct on (m.org_id) m.org_id, 'member-in', m.user_id from churngrid.memberships m
 where m.status = 'active' and not exists (select 1 from churngrid.org_keys k where k.org_id = m.org_id)
 order by m.org_id, m.user_id;
-- This can be a backup from before this release. `prepare` looks whether there is a list already, and then holds everything
insert into churngrid.notes_kept (line) values (churngrid.line_now());
alter table churngrid.organisations   force row level security;
alter table churngrid.workspaces      force row level security;
alter table churngrid.record_requests force row level security;
alter table churngrid.ledger_entries  force row level security;
alter table churngrid.memberships     force row level security;
alter table churngrid.api_keys        force row level security;
alter table churngrid.deletions       force row level security;
alter table churngrid.programs        force row level security;
alter table churngrid.org_keys        force row level security;

alter table churngrid.notes_kept    enable row level security;
alter table churngrid.notes_kept    force  row level security;
alter table churngrid.notes_waiting enable row level security;
alter table churngrid.notes_waiting force  row level security;
alter table churngrid.came_back     enable row level security;
alter table churngrid.came_back     force  row level security;
create policy lookup on churngrid.notes_kept to churngrid_lookup using (true) with check (true);
create policy everyone on churngrid.notes_kept for select to churngrid_privacy using (true);
grant select, update (last, line) on churngrid.notes_kept to churngrid_lookup;
grant select on churngrid.notes_kept to churngrid_privacy;
-- The application has no business here at all. Only the worker knows the password of the role that reads them
create policy lookup on churngrid.notes_waiting to churngrid_lookup using (true) with check (true);
create policy tenant on churngrid.notes_waiting for select to churngrid_privacy using (org_id = churngrid.org_id());
grant select, insert, delete on churngrid.notes_waiting to churngrid_lookup;
grant select on churngrid.notes_waiting to churngrid_privacy;
create policy tenant on churngrid.came_back to churngrid_app
  using (org_id = churngrid.org_id()) with check (org_id = churngrid.org_id());
grant select, insert, delete, update (workspace_id, what, detail, found_at) on churngrid.came_back to churngrid_app;

-- Whether the database went back and has not been compared since. Until then nothing may be copied, scored, sent or deleted
create function churngrid.went_back() returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce((select k.line is distinct from churngrid.line_now() from churngrid.notes_kept k), true)
$$;
-- As it was, and everything is closed until the two were compared. Whatever gives work asks this already
create or replace function churngrid.closed(p_org text, p_workspace text) returns boolean language sql stable
  as $$ select churngrid.went_back() or exists (select 1 from churngrid.deletions d
                        where d.org_id = p_org and (d.workspace_id is null or d.workspace_id = p_workspace)) $$;

-- Adds one to what has to be written. Nothing for what goes with its workspace or its organisation: that it is being
-- removed was written down before
create function churngrid.note(p_org text, p_workspace text, p_kind text, p_ref text, p_body jsonb) returns void
language plpgsql security definer set search_path = pg_catalog as $$
begin
  insert into churngrid.notes_waiting (org_id, workspace_id, kind, ref, body)
  select p_org, p_workspace, p_kind, p_ref, p_body
   where exists (select 1 from churngrid.organisations o where o.id = p_org)
     and (p_workspace is null
          or exists (select 1 from churngrid.workspaces w where w.org_id = p_org and w.id = p_workspace));
end $$;
create function churngrid.note_member() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op = 'DELETE' then
    perform churngrid.note(old.org_id, null, 'member-removed', old.user_id, '{}');
  elsif tg_op = 'INSERT' or new.status <> old.status then
    perform churngrid.note(new.org_id, null, case new.status when 'suspended' then 'member-suspended' else 'member-in' end,
                           new.user_id, '{}');
  end if;
  return null;
end $$;
create trigger note_member after insert or delete or update of status on churngrid.memberships
  for each row execute function churngrid.note_member();
create function churngrid.note_key() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.revoked_at is distinct from old.revoked_at or new.replaced_at is distinct from old.replaced_at then
    perform churngrid.note(new.org_id, new.workspace_id,
      case when new.revoked_at is null and new.replaced_at is null then 'key-open' else 'key-closed' end, new.id,
      jsonb_build_object('revoked', new.revoked_at is not null, 'expires', new.expires_at));
  end if;
  return null;
end $$;
create trigger note_key after update of revoked_at, replaced_at on churngrid.api_keys
  for each row execute function churngrid.note_key();
create function churngrid.note_token() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op = 'DELETE' then
    perform churngrid.note(old.org_id, null, 'token-closed', old.id, '{}');
  elsif (new.held_at is null) <> (old.held_at is null) then
    perform churngrid.note(new.org_id, null, case when new.held_at is null then 'token-open' else 'token-closed' end,
                           new.id, '{}');
  end if;
  return null;
end $$;
create trigger note_token after delete or update of held_at on churngrid.scim_tokens
  for each row execute function churngrid.note_token();
create function churngrid.note_erasure() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.kind = 'erasure' and new.number is not null and new.record_id is not null
     and (tg_op = 'INSERT' or old.number is null) then
    perform churngrid.note(new.org_id, new.workspace_id, 'erasure', new.id,
      jsonb_build_object('goal', new.goal_id, 'number', new.number, 'record', new.record_id, 'alike', new.alike,
                         'person', new.person, 'confirmed', new.confirmed_at));
  end if;
  return null;
end $$;
create trigger note_erasure after insert or update of number on churngrid.record_requests
  for each row execute function churngrid.note_erasure();
create function churngrid.note_deletion() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  d churngrid.deletions := case when tg_op = 'DELETE' then old else new end;
begin
  if tg_op = 'UPDATE' and (old.removing_since is not null or new.removing_since is null) then
    return null;
  end if;
  perform churngrid.note(d.org_id, d.workspace_id,
    case when tg_op = 'DELETE' then 'deletion-cancelled' when d.removing_since is null then 'deletion-asked'
         else 'deletion-begun' end,
    coalesce(d.workspace_id, d.org_id),
    jsonb_build_object('person', d.person, 'asked', d.asked_at, 'due', d.due_at, 'since', d.removing_since));
  return null;
end $$;
create trigger note_deletion after insert or delete or update of removing_since on churngrid.deletions
  for each row execute function churngrid.note_deletion();

-- The oldest that wait, in the order in which they happened. Only IDs cross from one tenant to the next
create function churngrid.notes_due(p_most integer) returns table (id text, org_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select n.id, n.org_id from churngrid.notes_waiting n order by n.seq limit p_most
$$;
-- These are outside now, and the last of them has this number. Refused if another worker was here in the meantime
create function churngrid.notes_written(p_ids text[], p_last bigint) returns void
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update churngrid.notes_kept k set last = p_last where k.last = p_last - cardinality(p_ids);
  if not found then
    raise exception 'Another worker wrote these down';
  end if;
  delete from churngrid.notes_waiting n where n.id = any (p_ids);
end $$;
-- The two were compared, up to this number. What had been written and not been crossed off here goes too
create function churngrid.notes_compared(p_ids text[], p_last bigint) returns void
language plpgsql security definer set search_path = pg_catalog as $$
begin
  delete from churngrid.notes_waiting n where n.id = any (p_ids);
  update churngrid.notes_kept k set last = p_last, line = churngrid.line_now();
end $$;
-- The list outside has more than this database knows of. From here on nothing runs until they are compared
create function churngrid.notes_hold() returns void
language sql security definer set search_path = pg_catalog as $$
  update churngrid.notes_kept set line = null
$$;
-- Goes on with a removal that had begun before the restore. Its 30 days were over then, and much of it was gone for good.
-- Only while the two are being compared, and the checks of the table hold here as well. False if it is going on already
create function churngrid.deletion_goes_on(p_person text, p_asked timestamptz, p_due timestamptz, p_since timestamptz)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
begin
  if not churngrid.went_back() or churngrid.org_id() is null or p_since > now() then
    raise exception 'Nothing went back here';
  end if;
  insert into churngrid.deletions as d (org_id, workspace_id, person, asked_at, due_at, waited, removing_since)
  values (churngrid.org_id(), churngrid.workspace_id(), p_person, p_asked, p_due, 2592000000, p_since)
  on conflict (org_id, workspace_id) do update set asked_at = excluded.asked_at, due_at = excluded.due_at,
    waited = excluded.waited, removing_since = excluded.removing_since
   where d.removing_since is null;
  return found;
end $$;
grant insert, update (asked_at, due_at) on churngrid.deletions to churngrid_lookup;

-- As they were, but nothing is removed before the two were compared
create or replace function churngrid.deletions_over() returns table (org_id text, workspace_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select d.org_id, d.workspace_id from churngrid.deletions d
   where (d.removing_since is not null or (d.due_at <= now() and d.waited >= 2592000000))
     and not churngrid.went_back()
   order by d.workspace_id is not null, d.due_at, d.org_id, d.workspace_id
$$;
create or replace function churngrid.deletion_begin() returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update churngrid.deletions d set removing_since = now()
   where d.org_id = churngrid.org_id() and d.workspace_id is not distinct from churngrid.workspace_id()
     and d.removing_since is null and d.due_at <= now() and d.waited >= 2592000000
     and not churngrid.went_back();
  return found;
end $$;
-- As it was, without a token that is held, and for nobody before the two were compared
create or replace function churngrid.directory_of(p_hash bytea) returns table (org_id text, token_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select t.org_id, t.id from churngrid.scim_tokens t
   where t.hash = p_hash and t.held_at is null and not churngrid.went_back()
$$;
grant select (held_at) on churngrid.scim_tokens to churngrid_lookup;

-- Every organisation that has to be told when the two could not be compared
create function churngrid.organisations_all() returns table (org_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select o.id from churngrid.organisations o order by o.id
$$;

grant create on schema churngrid to churngrid_lookup;
do $$
declare f text;
begin
  foreach f in array array['went_back()', 'note(text, text, text, text, jsonb)', 'note_member()', 'note_key()',
                           'note_token()', 'note_erasure()', 'note_deletion()', 'notes_due(integer)',
                           'notes_written(text[], bigint)', 'notes_compared(text[], bigint)', 'notes_hold()',
                           'deletion_goes_on(text, timestamptz, timestamptz, timestamptz)', 'organisations_all()'] loop
    execute format('alter function churngrid.%s owner to churngrid_lookup', f);
    execute format('revoke execute on function churngrid.%s from public', f);
  end loop;
end $$;
revoke create on schema churngrid from churngrid_lookup;
grant execute on function churngrid.went_back() to churngrid_app, churngrid_privacy, churngrid_auth, churngrid_ledger;
-- Only the worker knows the password of this role
grant execute on function churngrid.notes_due(integer), churngrid.notes_written(text[], bigint),
  churngrid.notes_compared(text[], bigint), churngrid.notes_hold(),
  churngrid.deletion_goes_on(text, timestamptz, timestamptz, timestamptz), churngrid.organisations_all()
  to churngrid_privacy;
