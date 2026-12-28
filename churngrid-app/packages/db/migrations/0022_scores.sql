-- Scoring everyone (sections 9.3 and 12 of the plan).

-- One row for each time that everybody was scored. It is only there once it has finished. What stopped half way is in
-- the queue. The whole answer, with every fact and reason, is a file. `scores` has what lists are sorted and searched by
create table churngrid.runs (
  id             text primary key check (id ~ '^run_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id         text not null,
  workspace_id   text not null,
  goal_id        text not null,
  version_id     text not null,
  at             timestamptz not null default now(),
  why            text not null check (why in ('live', 'sync', 'schedule', 'hand')),
  person         text not null,
  -- What the facts were worked out as of
  day            text not null check (day ~ '^\d{4}-\d{2}-\d{2}$'),
  -- When the main table was copied last
  copied         text not null check (copied ~ '^\d{4}-\d{2}-\d{2}$'),
  horizon        integer not null check (horizon in (30, 60, 90, 180)),
  -- Where the bands began on that day
  high           double precision not null,
  medium         double precision not null,
  records        integer not null check (records >= 0),
  high_records   integer not null check (high_records >= 0),
  medium_records integer not null check (medium_records >= 0),
  -- Chance times amount over everybody. Null when no amounts are known
  value          double precision,
  -- How many of them have no amount, and are not in the value
  unvalued       integer not null check (unvalued >= 0),
  starting_point double precision not null,
  facts          jsonb not null check (length(facts::text) <= 1000000),
  windows        jsonb not null check (jsonb_typeof(windows) = 'array'),
  -- Fingerprint and size of the file with the answers
  results        jsonb not null check (length(results::text) <= 1000),
  -- The rows of each table with whose they are, until a newer run has some
  rows           jsonb check (length(rows::text) <= 2000000),
  -- What each table was called then, and the names and kinds of its columns
  tables         jsonb not null check (length(tables::text) <= 2000000),
  -- The newest run of an earlier day, if the same version made it. Two versions are never compared (FR-92)
  before         text,
  unique (org_id, workspace_id, goal_id, id),
  foreign key (org_id, workspace_id, goal_id, before)
    references churngrid.runs (org_id, workspace_id, goal_id, id) on delete set null (before),
  foreign key (org_id, workspace_id, goal_id, version_id)
    references churngrid.model_versions (org_id, workspace_id, goal_id, id) on delete cascade
);
create index runs_goal on churngrid.runs (goal_id, at desc, id desc);
create index runs_before on churngrid.runs (before);

create table churngrid.scores (
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  run_id       text not null,
  at           timestamptz not null,
  record_id    text not null check (length(record_id) between 1 and 200),
  name         text,
  owner        text,
  -- By value at risk, and by chance where that is not known. 1 comes first
  rank         integer not null check (rank > 0),
  chance       double precision not null check (chance between 0 and 1),
  -- In the shortest time that the version can tell, when that is shorter than its own
  soon         double precision,
  -- In the run before that it can be compared with
  was          double precision,
  money        double precision,
  term         double precision,
  value        double precision,
  -- The strongest few each way: the place of the fact in the run, its value and its push in points
  reasons      jsonb not null check (length(reasons::text) <= 4000),
  primary key (at, run_id, record_id),
  foreign key (org_id, workspace_id, goal_id, run_id)
    references churngrid.runs (org_id, workspace_id, goal_id, id) on delete cascade
) partition by range (at);
create index scores_rank on churngrid.scores (run_id, rank);
create index scores_record on churngrid.scores (goal_id, record_id, at desc);

do $$
declare t text;
begin
  foreach t in array array['runs', 'scores'] loop
    execute format('alter table churngrid.%I enable row level security', t);
    execute format('alter table churngrid.%I force row level security', t);
    execute format('create policy tenant on churngrid.%I to churngrid_app
      using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
      with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())', t);
  end loop;
end $$;
-- What was said stays as it was said
grant select, insert, update (rows) on churngrid.runs to churngrid_app;
grant select, insert on churngrid.scores to churngrid_app;

-- A part for this month and one for the next, of each table that is split, made ahead of time by the worker. The
-- application reaches the rows only through the whole table. Each part is closed by itself as well. Months are those of
-- UTC, and whoever is in the way of a new part is not kept waiting for long
create function churngrid.months_ahead() returns void
language plpgsql security definer set search_path = pg_catalog set timezone = 'UTC' set lock_timeout = '2s' as $$
declare
  t text; part text; first timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended('churngrid:months', 0));
  for t in select c.relname from pg_class c
            where c.relkind = 'p' and c.relnamespace = 'churngrid'::regnamespace order by c.relname loop
    for i in 0..1 loop
      first := date_trunc('month', now()) + make_interval(months => i);
      part := format('%s_%s', t, to_char(first, 'YYYY_MM'));
      if to_regclass(format('churngrid.%I', part)) is null then
        execute format('create table churngrid.%I partition of churngrid.%I for values from (%L) to (%L)',
          part, t, first, first + interval '1 month');
        execute format('alter table churngrid.%I enable row level security', part);
        execute format('alter table churngrid.%I force row level security', part);
        execute format('create policy nobody on churngrid.%I using (false)', part);
      end if;
    end loop;
  end loop;
end $$;
select churngrid.months_ahead();
revoke execute on function churngrid.months_ahead() from public;
grant execute on function churngrid.months_ahead() to churngrid_app;

-- Questions with a live version that were not scored since then, or whose last try failed. A few tries are enough. The
-- worker binds each tenant to do it
create policy lookup on churngrid.model_versions for select to churngrid_lookup using (true);
grant select (org_id, workspace_id, goal_id, stage) on churngrid.model_versions to churngrid_lookup;
create function churngrid.scores_due(p_since timestamptz) returns table (org_id text, workspace_id text, goal_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select v.org_id, v.workspace_id, v.goal_id from churngrid.model_versions v
   where v.stage = 'live' and not exists (
     select 1 from (
       select j.status, count(*) filter (where j.status = 'failed') over () as failed from churngrid.jobs j
        where j.workspace_id = v.workspace_id and j.kind = 'score' and j.refs ->> 'goal' = v.goal_id
          and j.created_at >= p_since
        order by j.created_at desc, j.id desc limit 1) last
      where last.status <> 'failed' or last.failed >= 3)
   order by v.org_id, v.goal_id
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.scores_due(timestamptz) owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.scores_due(timestamptz) from public;
grant execute on function churngrid.scores_due(timestamptz) to churngrid_app;
