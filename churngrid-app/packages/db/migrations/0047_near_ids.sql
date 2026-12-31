-- An erased ID can come back written in another way, such as 123 for 00123. That is most likely the same record, so it is
-- kept out, and Data health says so (FR-176). Only a person can say that it is somebody else
alter table churngrid.suppressed_ids
  -- Whether an ID is only like an erased one once it is tidied. Its rows are counted apart
  add column near    boolean not null default false,
  -- Whether it is no erased ID at all, but one that is like it and is somebody else. As it is written, and never tidied
  add column allowed boolean not null default false;
alter table churngrid.suppressed_ids drop constraint suppressed_ids_pkey;
alter table churngrid.suppressed_ids
  add primary key (org_id, workspace_id, table_id, column_name, own, tidied, near, allowed, hash),
  add check (not near or tidied),
  add check (not allowed or (own and not tidied));

-- Which IDs mean a record is said by a person before anything is exported or erased (FR-175). It goes with what was found
alter table churngrid.record_requests
  add column alike jsonb check (length(alike::text) <= 1000000),
  drop constraint record_requests_state_check,
  add constraint record_requests_state_check
    check (state in ('looking', 'choosing', 'ready', 'waiting', 'done', 'failed')),
  add check (state <> 'done' or alike is null);
grant update (alike) on churngrid.record_requests to churngrid_app;

-- The same number for every way to write one ID, and for few others, in any alphabet. `tidyId` in packages/sources has the last word. An index
-- of this expression itself would never be used: under row-level security only a comparison that gives nothing away is
create function churngrid.like_id(id text) returns integer
language sql immutable parallel safe
return hashtext(regexp_replace(lower(normalize(id, NFKC) collate "pg_c_utf8"), '[^[:alnum:]]|0', '', 'g'));

-- Without these, looking for one ID would read everybody who was ever scored
alter table churngrid.scores
  add column record_like integer not null generated always as (churngrid.like_id(record_id)) stored;
create index scores_like on churngrid.scores (goal_id, record_like);

-- The same in an audit trail, for records that another system has sent. No column can be added there, because every entry
-- has a fingerprint, so its owner looks in the index for whoever asks, and only in their own trail. Entries from before now
-- do not say which table and column it was, and a person decides about every one that is found
create index ledger_entries_sent on churngrid.ledger_entries (chain, churngrid.like_id(ref)) where type = 'record.sent';
create function churngrid.ledger_sent(p_id text, p_tables text[], p_column text)
returns table (id text, first timestamptz, last timestamptz)
language sql stable security definer set search_path = pg_catalog as $$
  select l.ref, min(l.at), max(l.at) from churngrid.ledger_entries l
   where l.chain = churngrid.workspace_id() and l.org_id = churngrid.org_id() and l.type = 'record.sent'
     and churngrid.like_id(l.ref) = churngrid.like_id(p_id)
     and coalesce(l.detail ->> 'table' = any(p_tables), true) and coalesce(l.detail ->> 'column', p_column) = p_column
   group by l.ref
$$;
grant create on schema churngrid to churngrid_ledger;
alter function churngrid.ledger_sent(text, text[], text) owner to churngrid_ledger;
revoke create on schema churngrid from churngrid_ledger;
revoke execute on function churngrid.ledger_sent(text, text[], text) from public;
grant execute on function churngrid.ledger_sent(text, text[], text) to churngrid_app;
