-- Deleting a workspace or a whole organisation, with 30 days to change one's mind (FR-157).

-- One that is closed and will be gone. Without a workspace it is the whole organisation. The row goes when somebody
-- cancels, and with what it is about when that is removed
create table churngrid.deletions (
  org_id         text not null references churngrid.organisations (id) on delete cascade,
  workspace_id   text,
  person         text not null,
  asked_at       timestamptz not null default now(),
  due_at         timestamptz not null default now() + interval '720 hours',
  -- How long the worker itself has seen it wait, in milliseconds. A clock that is put forward adds nothing to this, and
  -- neither does a time in which nothing ran and nobody could cancel
  waited         bigint not null default 0 check (waited >= 0),
  looked_at      timestamptz,
  looked_by      text,
  -- From here on it can no longer be cancelled
  removing_since timestamptz,
  unique nulls not distinct (org_id, workspace_id),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade,
  check (due_at >= asked_at + interval '720 hours'),
  -- Nothing can begin before the 30 days are over, by the clock and by what the worker has seen, whoever asks
  check (removing_since is null or (removing_since >= due_at and waited >= 2592000000))
);
alter table churngrid.deletions enable row level security;
alter table churngrid.deletions force  row level security;
create policy tenant on churngrid.deletions to churngrid_app
  using (org_id = churngrid.org_id()) with check (org_id = churngrid.org_id());
create policy still on churngrid.deletions as restrictive for delete to churngrid_app using (removing_since is null);
create policy lookup on churngrid.deletions to churngrid_lookup using (true) with check (true);
create policy writer on churngrid.deletions for select to churngrid_ledger using (true);
-- The application says what should go and who asked. When that is over is not for it to say
grant select, insert (org_id, workspace_id, person), delete on churngrid.deletions to churngrid_app;
grant select, update (waited, looked_at, looked_by, removing_since) on churngrid.deletions to churngrid_lookup;
grant select on churngrid.deletions to churngrid_ledger;

-- Whether a workspace is closed, by itself or with its organisation. Without one it is about the organisation
create function churngrid.closed(p_org text, p_workspace text) returns boolean language sql stable
  as $$ select exists (select 1 from churngrid.deletions d
                        where d.org_id = p_org and (d.workspace_id is null or d.workspace_id = p_workspace)) $$;
-- Whether the 30 days are over and it is being removed
create function churngrid.removing(p_org text, p_workspace text) returns boolean language sql stable
  as $$ select exists (select 1 from churngrid.deletions d
                        where d.org_id = p_org and (d.workspace_id is null or d.workspace_id = p_workspace)
                          and d.removing_since is not null) $$;

-- No mistake in the application can delete one that nobody has asked about 30 days ago
create policy over on churngrid.workspaces as restrictive for delete to churngrid_app
  using (churngrid.removing(org_id, id));
create policy over on churngrid.organisations as restrictive for delete to churngrid_app
  using (churngrid.removing(id, null));

-- Counts how long each has waited. `p_by` is one run of the worker, and `p_passed` the milliseconds since it was here
-- last, by a clock that nobody can set. The smaller of that and of what the database says counts. Another worker only
-- takes over once the first has not been here for a while, and begins with nothing
create function churngrid.deletions_waited(p_by text, p_passed bigint) returns void
language sql security definer set search_path = pg_catalog as $$
  update churngrid.deletions d
     set waited = d.waited + case when d.looked_by = p_by and d.looked_at <= now()
           then least(greatest(p_passed, 0), floor(extract(epoch from now() - d.looked_at) * 1000)::bigint) else 0 end,
         looked_at = now(), looked_by = p_by
   where d.removing_since is null
     and (d.looked_by is null or d.looked_by = p_by or d.looked_at < now() - interval '10 minutes' or d.looked_at > now())
$$;
-- Those that are over, and those that were begun before. An organisation comes before its workspaces, which go with it
create function churngrid.deletions_over() returns table (org_id text, workspace_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select d.org_id, d.workspace_id from churngrid.deletions d
   where d.removing_since is not null or (d.due_at <= now() and d.waited >= 2592000000)
   order by d.workspace_id is not null, d.due_at, d.org_id, d.workspace_id
$$;
-- Says of the one that the worker is bound to that it is being removed now. False if somebody has cancelled it
create function churngrid.deletion_begin() returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update churngrid.deletions d set removing_since = now()
   where d.org_id = churngrid.org_id() and d.workspace_id is not distinct from churngrid.workspace_id()
     and d.removing_since is null and d.due_at <= now() and d.waited >= 2592000000;
  return found;
end $$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.deletions_waited(text, bigint) owner to churngrid_lookup;
alter function churngrid.deletions_over() owner to churngrid_lookup;
alter function churngrid.deletion_begin() owner to churngrid_lookup;
revoke execute on function churngrid.deletions_waited(text, bigint), churngrid.deletions_over(),
  churngrid.deletion_begin() from public;
-- Only the worker knows the password of this role
grant execute on function churngrid.deletions_waited(text, bigint), churngrid.deletions_over(),
  churngrid.deletion_begin() to churngrid_privacy;

-- The whole trail of a workspace that is being removed. Gives what is needed to check a copy of it later on: the number
-- of its last entry, and the fingerprint of that
create function churngrid.ledger_forget() returns table (seq bigint, hash bytea)
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_chain text := churngrid.workspace_id();
begin
  if v_chain is null or not churngrid.removing(churngrid.org_id(), v_chain) then
    raise exception 'This workspace is not being removed';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ledger:' || v_chain, 0));
  return query select l.seq, l.hash from churngrid.ledger_entries l
    where l.chain = v_chain and l.org_id = churngrid.org_id() order by l.seq desc limit 1;
  delete from churngrid.ledger_entries l where l.chain = v_chain and l.org_id = churngrid.org_id();
  delete from churngrid.ledger_starts s where s.chain = v_chain and s.org_id = churngrid.org_id();
end $$;
grant delete on churngrid.ledger_starts to churngrid_ledger;
grant create on schema churngrid to churngrid_ledger;
alter function churngrid.ledger_forget() owner to churngrid_ledger;
revoke create on schema churngrid from churngrid_ledger;
revoke execute on function churngrid.ledger_forget() from public;
grant execute on function churngrid.ledger_forget() to churngrid_app;

-- As it was, but it looks whether the workspace is there once it is its turn. One that waited while the workspace was
-- removed would otherwise leave an entry behind
create or replace function churngrid.ledger_append(p_type text, p_actor jsonb, p_goal text, p_text text, p_ref text, p_detail jsonb)
returns bigint language plpgsql security definer set search_path = pg_catalog as $$
declare
  e churngrid.ledger_entries;
begin
  e.org_id := churngrid.org_id();
  if e.org_id is null then
    raise exception 'An audit entry needs a tenant';
  end if;
  e.chain := coalesce(churngrid.workspace_id(), e.org_id);

  -- One writer at a time for each chain, held until the transaction ends
  perform pg_advisory_xact_lock(hashtextextended('ledger:' || e.chain, 0));
  if e.chain <> e.org_id and not exists
     (select 1 from churngrid.workspaces w where w.id = e.chain and w.org_id = e.org_id) then
    raise exception 'This workspace does not belong to this organisation';
  end if;
  select l.seq, l.hash into e.seq, e.prev from churngrid.ledger_entries l
   where l.chain = e.chain order by l.seq desc limit 1;
  e.seq    := coalesce(e.seq, 0) + 1;
  e.prev   := coalesce(e.prev, decode(repeat('00', 32), 'hex'));
  e.at     := clock_timestamp();
  e.type   := p_type;
  e.actor  := p_actor;
  e.goal   := p_goal;
  e.text   := p_text;
  e.ref    := p_ref;
  e.detail := p_detail;
  e.detail_hash    := churngrid.ledger_detail_hash(p_detail);
  e.detail_removed := false;
  e.hash   := churngrid.ledger_hash(e);
  insert into churngrid.ledger_entries select e.*;
  return e.seq;
end $$;

-- Everybody whose account the organisation has to do with before it goes: who is in it, and whose second step is sealed
-- with its key. `next_org` is another one of theirs, which can take that over
create policy lookup on churngrid.authenticators for select to churngrid_lookup using (true);
grant select (user_id, org_id) on churngrid.authenticators to churngrid_lookup;
create function churngrid.people_leaving() returns table (user_id text, next_org text)
language sql stable security definer set search_path = pg_catalog as $$
  select p.user_id, (select m.org_id from churngrid.memberships m
                      where m.user_id = p.user_id and m.org_id <> churngrid.org_id()
                      order by churngrid.closed(m.org_id, null), m.status, m.org_id limit 1)
    from (select m.user_id from churngrid.memberships m where m.org_id = churngrid.org_id()
          union
          select a.user_id from churngrid.authenticators a where a.org_id = churngrid.org_id()) p
   order by p.user_id
$$;
alter function churngrid.people_leaving() owner to churngrid_lookup;
revoke execute on function churngrid.people_leaving() from public;
grant execute on function churngrid.people_leaving() to churngrid_app;

-- Which organisation looks after the installation (FR-177) was the oldest one that is there. When that one goes, the
-- next would be a customer. So it is written down now, and nobody takes it over
create function churngrid.is_first() returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select not exists (select 1 from churngrid.organisations)
$$;
alter function churngrid.is_first() owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.is_first() from public;
grant execute on function churngrid.is_first() to churngrid_app;
alter table churngrid.organisations add column runs_installation boolean not null default false;
alter table churngrid.organisations no force row level security;
update churngrid.organisations set runs_installation = true
 where id = (select o.id from churngrid.organisations o order by o.created_at, o.id limit 1);
alter table churngrid.organisations force row level security;
alter table churngrid.organisations alter column runs_installation set default churngrid.is_first();
-- Of two that were made in the same moment, the older one
create or replace function churngrid.runs_installation() returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce(churngrid.org_id() = (select o.id from churngrid.organisations o where o.runs_installation
                                         order by o.created_at, o.id limit 1), false)
$$;

-- As it was, without an organisation that is being removed. Nobody can open it any more
create or replace function churngrid.organisations_of(p_user text)
returns table (org_id text, name text, role text, status text, trust_days smallint, session_hours smallint, company text)
language sql stable security definer set search_path = pg_catalog as $$
  select m.org_id, o.name, m.role, m.status, o.trust_days, o.session_hours,
         (select s.name from churngrid.sso_connections s join churngrid.domains d on d.org_id = s.org_id
           where s.org_id = m.org_id and s.required and s.keeper <> m.user_id
             and d.proved_at is not null and d.name = split_part(u.email, '@', 2))
    from churngrid.memberships m
    join churngrid.organisations o on o.id = m.org_id
    join churngrid.users u on u.id = m.user_id
   where m.user_id = p_user and not churngrid.removing(m.org_id, null)
   order by o.name, o.id
$$;

-- What the worker asks for, as it was, without what is closed
create or replace function churngrid.job_claim(p_kinds text[], p_lease text, p_seconds integer, p_share integer)
returns table (id text, org_id text, workspace_id text)
language plpgsql security definer set search_path = pg_catalog as $$
begin
  -- One at a time, so that two workers cannot both think there is room for one more
  perform pg_advisory_xact_lock(hashtextextended('churngrid:job-claim', 0));
  return query
    with running as (
      select j.org_id, count(*) as n, bool_or(j.kind = 'train') as trains from churngrid.jobs j
       where j.status = 'running' and j.lease_until > now() group by j.org_id
    ), next as (
      select j.id from churngrid.jobs j left join running r on r.org_id = j.org_id
       where j.kind = any (p_kinds) and coalesce(r.n, 0) < p_share
         and not churngrid.closed(j.org_id, j.workspace_id)
         and not (j.kind = 'train' and coalesce(r.trains, false))
         and ((j.status = 'waiting' and j.run_after <= now()) or (j.status = 'running' and j.lease_until <= now()))
         and not exists (
           select 1 from churngrid.jobs o where o.workspace_id = j.workspace_id and o.id <> j.id
              and case when j.kind in ('erase', 'clear') then o.status = 'running' and o.lease_until > now()
                       else o.kind = 'erase' and o.status = 'waiting'
                            or o.kind in ('erase', 'clear') and o.status = 'running' end)
       order by coalesce(r.n, 0), j.run_after, j.id
       limit 1 for update of j skip locked
    )
    update churngrid.jobs j
       set status = 'running', lease = p_lease, lease_until = now() + make_interval(secs => p_seconds),
           tries = j.tries + 1, started_at = coalesce(j.started_at, now())
      from next where j.id = next.id
    returning j.id, j.org_id, j.workspace_id;
end $$;
create or replace function churngrid.jobs_late() returns table (kind text, jobs integer, minutes integer)
language sql stable security definer set search_path = pg_catalog as $$
  select j.kind, count(*)::integer, (max(extract(epoch from now() - least(j.run_after, j.started_at))) / 60)::integer
    from churngrid.jobs j
   where j.status = 'waiting' and least(j.run_after, j.started_at) < now() - interval '15 minutes'
     and not churngrid.closed(j.org_id, j.workspace_id)
   group by j.kind order by j.kind
$$;
create or replace function churngrid.webhook_claim(p_seconds integer, p_share integer)
returns table (webhook_id text, event_id text, org_id text, workspace_id text)
language plpgsql security definer set search_path = pg_catalog as $$
begin
  -- One at a time, so that two workers cannot both think there is room for one more
  perform pg_advisory_xact_lock(hashtextextended('churngrid:webhook-claim', 0));
  return query
    with under_way as (
      select c.org_id, c.webhook_id, count(*) as n from churngrid.webhook_calls c
       where c.status = 'waiting' and c.lease_until > now() group by c.org_id, c.webhook_id
    ), by_org as (
      select u.org_id, sum(u.n) as n from under_way u group by u.org_id
    ), next as (
      -- The oldest of each webhook, so it makes no difference how many of them wait
      select c.webhook_id, c.event_id, row_number() over (
               order by coalesce(o.n, 0), coalesce(u.n, 0), c.run_at, c.event_id) as place
        from churngrid.webhooks w
        left join under_way u on u.webhook_id = w.id
        left join by_org o on o.org_id = w.org_id
        cross join lateral (
          select c.webhook_id, c.event_id, c.run_at from churngrid.webhook_calls c
           where c.webhook_id = w.id and c.status = 'waiting' and c.run_at <= now()
             and (c.lease_until is null or c.lease_until <= now())
           order by c.run_at, c.event_id limit 1
        ) c
       where w.paused_at is null and (w.hold_until is null or w.hold_until <= now())
         and not churngrid.closed(w.org_id, w.workspace_id)
         and coalesce(o.n, 0) < p_share
         and coalesce(u.n, 0) < case when w.hold_until is null then 2 else 1 end
    ), free as (
      -- Somebody may be pausing or removing the first of them at this moment
      select c.webhook_id, c.event_id from churngrid.webhook_calls c join next using (webhook_id, event_id)
       where c.status = 'waiting' order by next.place limit 1 for update of c skip locked
    )
    update churngrid.webhook_calls c
       set lease_until = now() + make_interval(secs => p_seconds), tries = c.tries + 1, tried_at = now()
      from free where c.webhook_id = free.webhook_id and c.event_id = free.event_id
    returning c.webhook_id, c.event_id, c.org_id, c.workspace_id;
end $$;
create or replace function churngrid.sources_due(p_most integer) returns table (org_id text, workspace_id text, id text)
language sql stable security definer set search_path = pg_catalog as $$
  select s.org_id, s.workspace_id, s.id from churngrid.sources s
   where s.due_at <= now() and s.removed_at is null and not churngrid.closed(s.org_id, s.workspace_id)
   order by s.due_at limit p_most
$$;
create or replace function churngrid.scores_due(p_since timestamptz) returns table (org_id text, workspace_id text, goal_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select v.org_id, v.workspace_id, v.goal_id from churngrid.model_versions v
   where v.stage = 'live' and not churngrid.closed(v.org_id, v.workspace_id) and not exists (
     select 1 from (
       select j.status, count(*) filter (where j.status = 'failed') over () as failed from churngrid.jobs j
        where j.workspace_id = v.workspace_id and j.kind = 'score' and j.refs ->> 'goal' = v.goal_id
          and j.created_at >= p_since
        order by j.created_at desc, j.id desc limit 1) last
      where last.status <> 'failed' or last.failed >= 3)
   order by v.org_id, v.goal_id
$$;
create or replace function churngrid.companies_due(p_most integer) returns table (org_id text, workspace_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select s.org_id, s.workspace_id from churngrid.outside_services s
    join churngrid.company_answers a on a.org_id = s.org_id and a.workspace_id = s.workspace_id
   where s.kind = 'companies' and s.problem is distinct from 'refused' and a.again_at <= now()
     and not churngrid.closed(s.org_id, s.workspace_id)
   group by s.org_id, s.workspace_id
   order by min(a.again_at)
   limit p_most
$$;
create or replace function churngrid.hubspot_calls_due() returns table (org_id text, workspace_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select c.org_id, c.workspace_id from churngrid.hubspot_calls c
   where c.run_at <= now() and not churngrid.closed(c.org_id, c.workspace_id)
   group by c.org_id, c.workspace_id order by min(c.run_at) limit 100
$$;
create or replace function churngrid.notifications_due(p_most integer)
returns table (org_id text, workspace_id text, user_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select n.org_id, n.workspace_id, n.user_id from churngrid.notifications n
   where n.mail_at <= now() and not churngrid.closed(n.org_id, n.workspace_id)
   group by n.org_id, n.workspace_id, n.user_id order by min(n.mail_at) limit p_most
$$;
create or replace function churngrid.digests_due(p_most integer)
returns table (org_id text, workspace_id text, goal_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select d.org_id, d.workspace_id, d.goal_id from churngrid.digests d
   where d.next_at <= now() and not churngrid.closed(d.org_id, d.workspace_id)
   order by d.next_at limit p_most
$$;
create or replace function churngrid.digest_sends_due(p_most integer)
returns table (org_id text, workspace_id text, id text)
language sql stable security definer set search_path = pg_catalog as $$
  select s.org_id, s.workspace_id, s.id from churngrid.digest_sends s
   where s.mail_at <= now() and not churngrid.closed(s.org_id, s.workspace_id)
   order by s.mail_at limit p_most
$$;
create or replace function churngrid.reports_due(p_month text) returns table (org_id text, workspace_id text, goal_id text)
language sql stable security definer set search_path = pg_catalog as $$
  -- Some wait for a copy of their data for days, and must not keep the others from their turn
  select s.org_id, s.workspace_id, s.goal_id from churngrid.report_settings s
   where s.done < p_month and not churngrid.closed(s.org_id, s.workspace_id)
   order by random() limit 1000
$$;
create or replace function churngrid.workspaces_to_clear(p_day date, p_most integer) returns table (org_id text, workspace_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select w.org_id, w.id from churngrid.workspaces w
    left join churngrid.privacy_rules r on r.org_id = w.org_id and r.workspace_id = w.id
   where (r.done is null or r.done < p_day) and not churngrid.closed(w.org_id, w.id)
   order by r.done nulls first, w.id limit p_most
$$;
