-- Work that takes a while. A job names what to work on and never holds data or secrets (SEC-4).
create table churngrid.jobs (
  id           text primary key check (id ~ '^job_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null references churngrid.organisations (id) on delete cascade,
  workspace_id text not null,
  kind         text not null check (length(kind) between 1 and 60),
  refs         jsonb not null default '{}' check (jsonb_typeof(refs) = 'object' and length(refs::text) <= 4000),
  -- Asking twice with the same key gives the same job
  request_key  text check (length(request_key) between 1 and 200),
  actor        jsonb not null,
  status       text not null default 'waiting' check (status in ('waiting', 'running', 'done', 'failed', 'cancelled')),
  stage        text,
  progress     smallint not null default 0 check (progress between 0 and 100),
  -- What each finished stage gave back. A job that is picked up again does not repeat them
  stages       jsonb not null default '{}' check (length(stages::text) <= 100000),
  result       jsonb check (length(result::text) <= 100000),
  -- In words for the person who asked
  problem      text check (length(problem) <= 500),
  tries        integer not null default 0,
  most_tries   integer not null default 3 check (most_tries between 1 and 10),
  cancel_asked boolean not null default false,
  run_after    timestamptz not null default now(),
  -- Whoever holds the lease is doing the work. It has to be renewed, so a worker that dies lets go
  lease        text,
  lease_until  timestamptz,
  created_at   timestamptz not null default now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  unique (workspace_id, kind, request_key),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade,
  check ((status = 'running') = (lease is not null and lease_until is not null)),
  check ((status in ('done', 'failed', 'cancelled')) = (finished_at is not null))
);
create index jobs_open on churngrid.jobs (run_after) where status in ('waiting', 'running');
create index jobs_by_workspace on churngrid.jobs (workspace_id, created_at desc);
alter table churngrid.jobs enable row level security;
alter table churngrid.jobs force  row level security;
create policy tenant on churngrid.jobs to churngrid_app
  using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
  with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id());
create policy lookup on churngrid.jobs to churngrid_lookup using (true) with check (true);
grant select, insert, delete,
  update (status, stage, progress, stages, result, problem, cancel_asked, run_after, lease, lease_until, finished_at)
  on churngrid.jobs to churngrid_app;
grant select, update (status, lease, lease_until, tries, started_at) on churngrid.jobs to churngrid_lookup;

-- Hands out the next job, whoever's it is, and says only whose it is. The worker then binds that tenant to read it.
-- The organisation with the least running goes first, and none may have more than its share at once.
create function churngrid.job_claim(p_kinds text[], p_lease text, p_seconds integer, p_share integer)
returns table (id text, org_id text, workspace_id text)
language plpgsql security definer set search_path = pg_catalog as $$
begin
  -- One at a time, so that two workers cannot both think there is room for one more
  perform pg_advisory_xact_lock(hashtextextended('churngrid:job-claim', 0));
  return query
    with running as (
      select j.org_id, count(*) as n from churngrid.jobs j
       where j.status = 'running' and j.lease_until > now() group by j.org_id
    ), next as (
      select j.id from churngrid.jobs j left join running r on r.org_id = j.org_id
       where j.kind = any (p_kinds) and coalesce(r.n, 0) < p_share
         and ((j.status = 'waiting' and j.run_after <= now()) or (j.status = 'running' and j.lease_until <= now()))
       order by coalesce(r.n, 0), j.run_after, j.id
       limit 1 for update of j skip locked
    )
    update churngrid.jobs j
       set status = 'running', lease = p_lease, lease_until = now() + make_interval(secs => p_seconds),
           tries = j.tries + 1, started_at = coalesce(j.started_at, now())
      from next where j.id = next.id
    returning j.id, j.org_id, j.workspace_id;
end $$;

-- Work that belongs to the installation and not to a tenant, such as anchoring the audit chains every hour
create table churngrid.schedules (
  name        text primary key check (length(name) between 1 and 60),
  due_at      timestamptz not null default now(),
  lease       text,
  lease_until timestamptz,
  last_ok_at  timestamptz
);
alter table churngrid.schedules enable row level security;
alter table churngrid.schedules force  row level security;
create policy everyone on churngrid.schedules to churngrid_app using (true) with check (true);
grant select, insert, update on churngrid.schedules to churngrid_app;

grant create on schema churngrid to churngrid_lookup;
alter function churngrid.job_claim(text[], text, integer, integer) owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.job_claim(text[], text, integer, integer) from public;
grant execute on function churngrid.job_claim(text[], text, integer, integer) to churngrid_app;
