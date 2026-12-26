-- Says which anchored entries are gone or have another fingerprint (FR-110). No text and no names leave this function.
create function churngrid.ledger_compare(p_heads jsonb) returns table (chain text, seq bigint, gone boolean)
language sql stable security definer set search_path = pg_catalog as $$
  select a.chain, a.seq, not exists (select 1 from churngrid.ledger_entries x where x.chain = a.chain)
    from jsonb_to_recordset(p_heads) as a (chain text, seq bigint, hash text)
    left join churngrid.ledger_entries l on l.chain = a.chain and l.seq = a.seq
   where l.hash is null or encode(l.hash, 'hex') <> a.hash
$$;
grant create on schema churngrid to churngrid_ledger;
alter function churngrid.ledger_compare(jsonb) owner to churngrid_ledger;
revoke create on schema churngrid from churngrid_ledger;
revoke execute on function churngrid.ledger_compare(jsonb) from public;
grant execute on function churngrid.ledger_compare(jsonb) to churngrid_app;
