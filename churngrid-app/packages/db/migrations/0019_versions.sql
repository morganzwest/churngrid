-- Checking the data, training versions and putting them live (sections 8, 10.2 and 12 of the plan).

-- What a job is busy with, in words, such as `Random forest: pass 2 of 3`
alter table churngrid.jobs add doing text check (length(doing) <= 200);
grant update (doing, refs) on churngrid.jobs to churngrid_app;

-- As it was made with the jobs, and with one rule more. A training can take an hour, and nobody who has several
-- workspaces may keep every place at the engine with them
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
       order by coalesce(r.n, 0), j.run_after, j.id
       limit 1 for update of j skip locked
    )
    update churngrid.jobs j
       set status = 'running', lease = p_lease, lease_until = now() + make_interval(secs => p_seconds),
           tries = j.tries + 1, started_at = coalesce(j.started_at, now())
      from next where j.id = next.id
    returning j.id, j.org_id, j.workspace_id;
end $$;

-- Whether a second person has to approve each version (FR-104)
alter table churngrid.workspaces add second_approval boolean not null default false;

-- What was said last about whether the data is good enough. It can always be asked again. `what` is the fingerprint of
-- the versions and copies it is about, and `day` the day that they were looked at
create table churngrid.data_checks (
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  what         bytea not null check (octet_length(what) = 32),
  day          text not null check (day ~ '^\d{4}-\d{2}-\d{2}$'),
  result       jsonb not null check (length(result::text) <= 1000000),
  primary key (org_id, workspace_id, goal_id),
  foreign key (org_id, workspace_id, goal_id) references churngrid.goals (org_id, workspace_id, id) on delete cascade
);

-- The rows a version learned from (FR-63). `copies` says which copies of which tables they were worked out from, and
-- `result` what the engine said about them, with their fingerprint. Together with the versions of the settings that is
-- enough to make them again
create table churngrid.datasets (
  id              text primary key check (id ~ '^ds_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id          text not null,
  workspace_id    text not null,
  goal_id         text not null,
  question_number integer not null,
  map_number      integer not null,
  recipe_number   integer not null,
  copies          jsonb not null check (length(copies::text) <= 1000000),
  result          jsonb not null check (length(result::text) <= 2000000),
  created_at      timestamptz not null default now(),
  unique (org_id, workspace_id, goal_id, id),
  foreign key (org_id, workspace_id, goal_id) references churngrid.goals (org_id, workspace_id, id) on delete cascade
);

-- `result` is what the engine said about the training, with the fingerprint of the files
create table churngrid.model_versions (
  id           text primary key check (id ~ '^mv_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  dataset_id   text not null,
  number       integer not null check (number > 0),
  stage        text not null default 'candidate' check (stage in ('candidate', 'waiting', 'live', 'retired')),
  note         text not null check (length(note) <= 400),
  result       jsonb not null check (length(result::text) <= 4000000),
  person       text not null,
  created_at   timestamptz not null default now(),
  unique (org_id, workspace_id, goal_id, number),
  unique (org_id, workspace_id, goal_id, id),
  foreign key (org_id, workspace_id, goal_id, dataset_id)
    references churngrid.datasets (org_id, workspace_id, goal_id, id) on delete cascade,
  -- Nothing that is no better than guessing ever answers for real (FR-75)
  check (stage = 'candidate' or coalesce(result #>> '{methods,0,quality}', 'guessing') <> 'guessing')
);
create unique index model_versions_live on churngrid.model_versions (org_id, workspace_id, goal_id)
  where stage = 'live';

-- Which stage may follow which (plan, 10.2)
create function churngrid.model_version_stage() returns trigger language plpgsql set search_path = '' as $$
begin
  if (old.stage, new.stage) not in (
    ('candidate', 'waiting'), ('candidate', 'live'),
    ('waiting', 'live'), ('waiting', 'candidate'), ('waiting', 'retired'),
    ('live', 'retired'),
    ('retired', 'waiting'), ('retired', 'live')
  ) then
    raise exception 'A version that is % cannot become %', old.stage, new.stage;
  end if;
  return new;
end $$;
create trigger stage before update on churngrid.model_versions
  for each row execute function churngrid.model_version_stage();

-- Every time that somebody put a version live, or asked for it, and what came of it (FR-103 to FR-106)
create table churngrid.promotions (
  id           text primary key check (id ~ '^pro_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  version_id   text not null,
  state        text not null check (state in ('waiting', 'live', 'refused', 'withdrawn')),
  reason       text not null check (length(trim(reason)) between 8 and 400),
  requested_by text not null,
  requested_at timestamptz not null default now(),
  -- The stage it had before, which it gets back when it is refused or withdrawn
  was          text not null check (was in ('candidate', 'retired')),
  -- Whoever approved or refused it. Nobody, when no second person was asked for or it was withdrawn
  decided_by   text,
  decided_at   timestamptz,
  -- Why it was refused
  refusal      text check (length(trim(refusal)) between 1 and 400),
  foreign key (org_id, workspace_id, goal_id, version_id)
    references churngrid.model_versions (org_id, workspace_id, goal_id, id) on delete cascade,
  check ((state = 'waiting') = (decided_at is null)),
  check (decided_by <> requested_by),
  check (decided_by is null or state in ('live', 'refused')),
  check ((state = 'refused') = (refusal is not null)),
  check (state <> 'refused' or decided_by is not null)
);
create unique index promotions_waiting on churngrid.promotions (version_id) where state = 'waiting';
create index promotions_goal on churngrid.promotions (goal_id, requested_at desc);

do $$
declare t text;
begin
  foreach t in array array['data_checks', 'datasets', 'model_versions', 'promotions'] loop
    execute format('alter table churngrid.%I enable row level security', t);
    execute format('alter table churngrid.%I force row level security', t);
    execute format('create policy tenant on churngrid.%I to churngrid_app
      using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
      with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())', t);
  end loop;
end $$;
-- What was decided stays decided
create policy decided on churngrid.promotions as restrictive for update to churngrid_app
  using (state = 'waiting') with check (state = 'withdrawn' or decided_by is not null);
-- Neither what a version learned from nor how it did can be changed, whatever the application does (plan, section 12)
grant select, insert, delete, update (what, day, result) on churngrid.data_checks to churngrid_app;
grant select, insert on churngrid.datasets to churngrid_app;
grant select, insert, update (stage) on churngrid.model_versions to churngrid_app;
grant select, insert, update (state, decided_by, decided_at, refusal) on churngrid.promotions to churngrid_app;
