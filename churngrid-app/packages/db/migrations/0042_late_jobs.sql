-- For whoever runs the installation: which kinds of work wait too long. Counts only, and never whose they are.
-- One that finds no free place is tried again every few seconds, so what counts is when it was tried first
create function churngrid.jobs_late() returns table (kind text, jobs integer, minutes integer)
language sql stable security definer set search_path = pg_catalog as $$
  select j.kind, count(*)::integer, (max(extract(epoch from now() - least(j.run_after, j.started_at))) / 60)::integer
    from churngrid.jobs j
   where j.status = 'waiting' and least(j.run_after, j.started_at) < now() - interval '15 minutes'
   group by j.kind order by j.kind
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.jobs_late() owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.jobs_late() from public;
grant execute on function churngrid.jobs_late() to churngrid_app;
