-- Two trails: one for the organisation, and one for each workspace (FR-108). A chain is named by the ID it belongs to.
create table churngrid.ledger_entries (
  org_id         text   not null references churngrid.organisations (id) on delete cascade,
  chain          text   not null,
  seq            bigint not null check (seq > 0),
  at             timestamptz not null,
  type           text   not null,
  actor          jsonb  not null,
  goal           text,
  text           text   not null,
  ref            text,
  detail         jsonb,
  detail_hash    bytea  not null check (length(detail_hash) = 32),
  detail_removed boolean not null default false,
  prev           bytea  not null check (length(prev) = 32),
  hash           bytea  not null check (length(hash) = 32),
  primary key (chain, seq)
);
create index ledger_entries_by_type on churngrid.ledger_entries (chain, type, seq desc);

alter table churngrid.ledger_entries enable row level security;
alter table churngrid.ledger_entries force  row level security;
create policy tenant on churngrid.ledger_entries for select to churngrid_app, churngrid_privacy
  using (org_id = churngrid.org_id() and chain = coalesce(churngrid.workspace_id(), churngrid.org_id()));
create policy writer on churngrid.ledger_entries to churngrid_ledger using (true) with check (true);

grant select on churngrid.ledger_entries to churngrid_app, churngrid_privacy;
grant select, insert, update (detail, detail_removed) on churngrid.ledger_entries to churngrid_ledger;

-- The writer checks that a workspace really belongs to the organisation before adding to its chain
create policy writer on churngrid.workspaces for select to churngrid_ledger using (true);
grant select on churngrid.workspaces to churngrid_ledger;

-- One place works out a fingerprint, for writing and for checking. A JSON array keeps the parts apart,
-- so two different entries can never look the same.
create function churngrid.ledger_hash(e churngrid.ledger_entries) returns bytea
language sql stable set search_path = pg_catalog as $$
  select sha256(convert_to(jsonb_build_array(
    encode(e.prev, 'hex'), e.org_id, e.chain, e.seq, extract(epoch from e.at), e.type, e.actor,
    e.goal, e.text, e.ref, encode(e.detail_hash, 'hex'))::text, 'UTF8'))
$$;
create function churngrid.ledger_detail_hash(detail jsonb) returns bytea
language sql immutable set search_path = pg_catalog as $$
  select sha256(convert_to(coalesce(detail, 'null'::jsonb)::text, 'UTF8'))
$$;

create function churngrid.ledger_append(p_type text, p_actor jsonb, p_goal text, p_text text, p_ref text, p_detail jsonb)
returns bigint language plpgsql security definer set search_path = pg_catalog as $$
declare
  e churngrid.ledger_entries;
begin
  e.org_id := churngrid.org_id();
  if e.org_id is null then
    raise exception 'An audit entry needs a tenant';
  end if;
  e.chain := coalesce(churngrid.workspace_id(), e.org_id);
  if e.chain <> e.org_id and not exists
     (select 1 from churngrid.workspaces w where w.id = e.chain and w.org_id = e.org_id) then
    raise exception 'This workspace does not belong to this organisation';
  end if;

  -- One writer at a time for each chain, held until the transaction ends
  perform pg_advisory_xact_lock(hashtextextended('ledger:' || e.chain, 0));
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

-- Works out every fingerprint again and names the first entry that does not fit (FR-109).
-- Runs as whoever calls it, so it only ever sees the chain that person may read.
create function churngrid.ledger_check()
returns table (entries bigint, removed bigint, broken_at bigint, reason text, head bytea)
language sql stable set search_path = pg_catalog as $$
  with walked as (
    select l.seq, l.hash, l.detail_removed,
           case when l.seq <> row_number() over w then 'An entry is missing'
                when l.prev <> coalesce(lag(l.hash) over w, decode(repeat('00', 32), 'hex')) then 'It does not follow the entry before'
                when l.hash <> churngrid.ledger_hash(l) then 'It was changed'
                when l.detail_removed and l.detail is not null then 'Its detail was changed'
                when not l.detail_removed and l.detail_hash <> churngrid.ledger_detail_hash(l.detail) then 'Its detail was changed'
           end as fault
      from churngrid.ledger_entries l window w as (order by l.seq)
  ), first_fault as (select w.seq, w.fault from walked w where w.fault is not null order by w.seq limit 1)
  select count(*), count(*) filter (where w.detail_removed), (select f.seq from first_fault f), (select f.fault from first_fault f),
         (select x.hash from walked x order by x.seq desc limit 1)
    from walked w
$$;

-- For a legal reason only. The entry and its fingerprint stay, so the chain still checks (FR-112).
create function churngrid.ledger_remove_detail(p_seq bigint) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if churngrid.org_id() is null then
    raise exception 'Removing detail needs a tenant';
  end if;
  update churngrid.ledger_entries l set detail = null, detail_removed = true
   where l.org_id = churngrid.org_id() and l.chain = coalesce(churngrid.workspace_id(), churngrid.org_id()) and l.seq = p_seq;
  return found;
end $$;

-- The newest fingerprint of every chain, for anchoring outside the database. No text, no names (FR-110).
create function churngrid.ledger_heads() returns table (chain text, seq bigint, hash bytea)
language sql stable security definer set search_path = pg_catalog as $$
  select distinct on (l.chain) l.chain, l.seq, l.hash from churngrid.ledger_entries l order by l.chain, l.seq desc
$$;

-- PostgreSQL asks for this right while a function changes hands, and at no other time
grant create on schema churngrid to churngrid_ledger;
alter function churngrid.ledger_append(text, jsonb, text, text, text, jsonb) owner to churngrid_ledger;
alter function churngrid.ledger_remove_detail(bigint) owner to churngrid_ledger;
alter function churngrid.ledger_heads() owner to churngrid_ledger;
revoke create on schema churngrid from churngrid_ledger;
revoke execute on function churngrid.ledger_append(text, jsonb, text, text, text, jsonb),
  churngrid.ledger_remove_detail(bigint), churngrid.ledger_heads() from public;
grant execute on function churngrid.ledger_append(text, jsonb, text, text, text, jsonb) to churngrid_app, churngrid_privacy;
grant execute on function churngrid.ledger_heads() to churngrid_app;
grant execute on function churngrid.ledger_remove_detail(bigint) to churngrid_privacy;
