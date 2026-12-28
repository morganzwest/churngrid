-- Retention, export and erasure (section 15.1 of the plan).

-- How long each kind of data is kept in a workspace (FR-151). A workspace without a row has the standard times. `blocked`
-- is the sealed key of the list below, and `done` the day of the last clearing
create table churngrid.privacy_rules (
  org_id       text not null,
  workspace_id text not null,
  single_days  integer not null default 365 check (single_days between 30 and 1095),
  run_months   integer not null default 24 check (run_months between 3 and 84),
  copy_months  integer not null default 24 check (copy_months between 3 and 84),
  trail_months integer not null default 84 check (trail_months between 12 and 120),
  blocked      text,
  done         date,
  primary key (org_id, workspace_id),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);

-- Everything about one record, for whoever asked to see it or to have it erased (FR-152, FR-153). A look finds what there
-- is, and an erasure only begins once somebody has confirmed it
create table churngrid.record_requests (
  id           text primary key check (id ~ '^prq_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  kind         text not null check (kind in ('export', 'erasure')),
  state        text not null default 'looking' check (state in ('looking', 'ready', 'waiting', 'done', 'failed')),
  -- Gone once it is erased. The audit trail keeps it (FR-155)
  record_id    text check (length(record_id) between 1 and 200),
  -- What was found, with names in it. It goes at the same time
  found        jsonb check (length(found::text) <= 1000000),
  -- What an erasure is called, such as ERA-001, once it is confirmed
  number       integer check (number > 0),
  -- What came of it, in numbers only
  counts       jsonb check (length(counts::text) <= 100000),
  problem      text check (length(problem) <= 500),
  person       text not null,
  job_id       text,
  created_at   timestamptz not null default now(),
  confirmed_at timestamptz,
  ended_at     timestamptz,
  unique (org_id, workspace_id, id),
  unique (org_id, workspace_id, number),
  check ((number is null) = (confirmed_at is null)),
  check (state <> 'done' or (record_id is null and found is null)),
  foreign key (org_id, workspace_id, goal_id) references churngrid.goals (org_id, workspace_id, id) on delete cascade
);
create index record_requests_workspace on churngrid.record_requests (workspace_id, created_at desc);
-- One erasure of a record at a time
create unique index record_requests_open on churngrid.record_requests (workspace_id, goal_id, record_id)
  where state = 'waiting';

-- Values that meant an erased record, so that no later copy brings it back. Only keyed hashes, which name nobody
create table churngrid.suppressed_ids (
  org_id       text not null,
  workspace_id text not null,
  request_id   text not null,
  table_id     text not null,
  column_name  text not null check (length(column_name) between 1 and 200),
  -- Whether it is about rows of this table itself, or of those that are joined to it by this column
  own          boolean not null,
  -- Whether it is the value as it was written, or an ID once it is tidied (FR-114)
  tidied       boolean not null,
  hash         bytea not null check (octet_length(hash) = 32),
  primary key (org_id, workspace_id, table_id, column_name, own, tidied, hash),
  -- Not to the request or its question: when those go, whoever was erased still stays away
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade,
  foreign key (org_id, workspace_id, table_id)
    references churngrid.source_tables (org_id, workspace_id, id) on delete cascade
);

-- The erasures that took rows out of a copy (FR-153)
alter table churngrid.snapshots add erased text[] not null default '{}';

-- Copies that are over, while a later one still uses some of their parts
create table churngrid.old_copies (
  id           text primary key,
  org_id       text not null,
  workspace_id text not null,
  tables       text[] not null,
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);

-- After an erasure, the day from which a version that learned from the record may not be put live (FR-154)
alter table churngrid.model_versions add replace_by timestamptz;
drop trigger stage on churngrid.model_versions;
create trigger stage before update of stage on churngrid.model_versions
  for each row execute function churngrid.model_version_stage();
create function churngrid.model_version_replaced() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.stage in ('waiting', 'live') and new.stage <> old.stage and old.replace_by <= now() then
    raise exception 'A version that has to be replaced cannot become %', new.stage;
  end if;
  return new;
end $$;
create trigger replaced before update of stage on churngrid.model_versions
  for each row execute function churngrid.model_version_replaced();

do $$
declare t text;
begin
  foreach t in array array['privacy_rules', 'record_requests', 'suppressed_ids', 'old_copies'] loop
    execute format('alter table churngrid.%I enable row level security', t);
    execute format('alter table churngrid.%I force row level security', t);
    execute format('create policy tenant on churngrid.%I to churngrid_app
      using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
      with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())', t);
  end loop;
end $$;
grant select, insert, update (single_days, run_months, copy_months, trail_months, blocked, done)
  on churngrid.privacy_rules to churngrid_app;
grant select, insert, delete, update (state, record_id, found, number, counts, problem, job_id, confirmed_at, ended_at)
  on churngrid.record_requests to churngrid_app;
-- One that somebody has confirmed stays in the list
create policy confirmed on churngrid.record_requests as restrictive for delete to churngrid_app using (number is null);
grant select, insert on churngrid.suppressed_ids to churngrid_app;
grant select, insert, delete on churngrid.old_copies to churngrid_app;
-- What was seen by looking back and ahead is about everybody together, so it is worked out again without the record
grant delete on churngrid.watches to churngrid_app;

-- What the application itself can never change or delete, erasing and clearing can. Only the worker knows the password of
-- this role, and it is bound to one tenant at a time as well
do $$
declare t text;
begin
  foreach t in array array['snapshots', 'setting_versions', 'name_links', 'datasets', 'model_versions', 'promotions',
                           'runs', 'scores', 'single_scores', 'hubspot_calls'] loop
    execute format('create policy privacy on churngrid.%I to churngrid_privacy
      using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
      with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())', t);
    execute format('grant select on churngrid.%I to churngrid_privacy', t);
  end loop;
end $$;
grant delete, update (rows, fingerprint, tables, erased) on churngrid.snapshots to churngrid_privacy;
grant update (body, note, fingerprint) on churngrid.setting_versions to churngrid_privacy;
grant delete on churngrid.name_links, churngrid.scores, churngrid.single_scores, churngrid.hubspot_calls to churngrid_privacy;
grant update (result) on churngrid.datasets to churngrid_privacy;
grant update (note, replace_by) on churngrid.model_versions to churngrid_privacy;
grant update (reason, refusal) on churngrid.promotions to churngrid_privacy;
grant delete, update (records, high_records, medium_records, value, unvalued, results, rows)
  on churngrid.runs to churngrid_privacy;

-- For a record that was erased while HubSpot waited for its score. There, that can be the ID itself
grant update (object_id) on churngrid.hubspot_calls to churngrid_app;

-- As it was, with one rule more: an erasure or a clearing changes files that everything else reads, so nothing else of its
-- workspace runs beside it. An erasure that waits lets nothing new begin. A clearing takes its turn when nobody is at work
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

-- Workspaces that were not cleared today, and requests that nobody went on with. The worker binds each tenant to do it
create policy lookup on churngrid.privacy_rules for select to churngrid_lookup using (true);
create policy lookup on churngrid.workspaces for select to churngrid_lookup using (true);
grant select (org_id, workspace_id, done) on churngrid.privacy_rules to churngrid_lookup;
grant select (id, org_id) on churngrid.workspaces to churngrid_lookup;
create function churngrid.workspaces_to_clear(p_day date, p_most integer) returns table (org_id text, workspace_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select w.org_id, w.id from churngrid.workspaces w
    left join churngrid.privacy_rules r on r.org_id = w.org_id and r.workspace_id = w.id
   where r.done is null or r.done < p_day order by r.done nulls first, w.id limit p_most
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.workspaces_to_clear(date, integer) owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.workspaces_to_clear(date, integer) from public;
grant execute on function churngrid.workspaces_to_clear(date, integer) to churngrid_app;

-- Where each audit trail begins, once its oldest entries were cleared: the last one that went, and its fingerprint. The
-- signature is made with the organisation's own key, so that whoever can write to the database and has no key cannot
-- shorten a trail unseen (FR-112)
create table churngrid.ledger_starts (
  chain       text primary key,
  org_id      text not null references churngrid.organisations (id) on delete cascade,
  seq         bigint not null check (seq > 0),
  hash        bytea not null check (length(hash) = 32),
  key_version integer not null,
  signature   bytea not null check (length(signature) = 32)
);
alter table churngrid.ledger_starts enable row level security;
alter table churngrid.ledger_starts force row level security;
create policy tenant on churngrid.ledger_starts for select to churngrid_app, churngrid_privacy
  using (org_id = churngrid.org_id() and chain = coalesce(churngrid.workspace_id(), churngrid.org_id()));
create policy writer on churngrid.ledger_starts to churngrid_ledger using (true) with check (true);
grant select on churngrid.ledger_starts to churngrid_app, churngrid_privacy;
grant select, insert, update on churngrid.ledger_starts to churngrid_ledger;
grant delete on churngrid.ledger_entries to churngrid_ledger;

-- Removes the entries up to one of them. The newest always stays, because the next one follows it
create function churngrid.ledger_clear(p_seq bigint, p_key_version integer, p_signature bytea) returns bigint
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_chain text := coalesce(churngrid.workspace_id(), churngrid.org_id());
  v_gone  bigint;
begin
  if churngrid.org_id() is null then
    raise exception 'Clearing a trail needs a tenant';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ledger:' || v_chain, 0));
  if not exists (select 1 from churngrid.ledger_entries l
                  where l.chain = v_chain and l.org_id = churngrid.org_id() and l.seq > p_seq) then
    raise exception 'The newest entry of a trail stays';
  end if;
  -- The shortest time that a workspace can choose, whoever asks
  if exists (select 1 from churngrid.ledger_entries l
              where l.chain = v_chain and l.org_id = churngrid.org_id() and l.seq = p_seq
                and l.at > now() - interval '12 months') then
    raise exception 'Entries of the last 12 months stay';
  end if;
  insert into churngrid.ledger_starts (chain, org_id, seq, hash, key_version, signature)
  select l.chain, l.org_id, l.seq, l.hash, p_key_version, p_signature from churngrid.ledger_entries l
   where l.chain = v_chain and l.org_id = churngrid.org_id() and l.seq = p_seq
  on conflict (chain) do update set seq = excluded.seq, hash = excluded.hash,
    key_version = excluded.key_version, signature = excluded.signature;
  if not found then
    raise exception 'There is no such entry';
  end if;
  delete from churngrid.ledger_entries l
   where l.chain = v_chain and l.org_id = churngrid.org_id() and l.seq <= p_seq;
  get diagnostics v_gone = row_count;
  return v_gone;
end $$;
grant create on schema churngrid to churngrid_ledger;
alter function churngrid.ledger_clear(bigint, integer, bytea) owner to churngrid_ledger;
revoke create on schema churngrid from churngrid_ledger;
revoke execute on function churngrid.ledger_clear(bigint, integer, bytea) from public;
grant execute on function churngrid.ledger_clear(bigint, integer, bytea) to churngrid_privacy;

-- As it was, from wherever the trail begins
create or replace function churngrid.ledger_check()
returns table (entries bigint, removed bigint, broken_at bigint, reason text, head bytea)
language sql stable set search_path = pg_catalog as $$
  with start as (
    select coalesce(max(s.seq), 0) as seq, coalesce(max(encode(s.hash, 'hex')), repeat('00', 32)) as hash
      from churngrid.ledger_starts s
  ), walked as (
    select l.seq, l.hash, l.detail_removed,
           case when l.seq <> start.seq + row_number() over w then 'An entry is missing'
                when l.prev <> coalesce(lag(l.hash) over w, decode(start.hash, 'hex')) then 'It does not follow the entry before'
                when l.hash <> churngrid.ledger_hash(l) then 'It was changed'
                when l.detail_removed and l.detail is not null then 'Its detail was changed'
                when not l.detail_removed and l.detail_hash <> churngrid.ledger_detail_hash(l.detail) then 'Its detail was changed'
           end as fault
      from churngrid.ledger_entries l cross join start window w as (order by l.seq)
  ), first_fault as (select w.seq, w.fault from walked w where w.fault is not null order by w.seq limit 1)
  select count(*), count(*) filter (where w.detail_removed), (select f.seq from first_fault f), (select f.fault from first_fault f),
         (select x.hash from walked x order by x.seq desc limit 1)
    from walked w
$$;
