-- What the last look at the live version said: the forecast, whether the data has changed, whether past scores came
-- true, and whether contact was followed by more staying (sections 9.3 to 9.5 of the plan).

create table churngrid.watches (
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  look         text not null check (look in ('forecast', 'drift', 'past', 'impact')),
  version_id   text not null,
  -- The run that it began from, and when that was. A look at an older one never takes the place of a newer
  run_id       text not null,
  run_at       timestamptz not null,
  -- The day it is about, in the time of the United Kingdom
  day          text not null check (day ~ '^\d{4}-\d{2}-\d{2}$'),
  at           timestamptz not null default now(),
  result       jsonb not null,
  primary key (goal_id, look),
  foreign key (org_id, workspace_id, goal_id)
    references churngrid.goals (org_id, workspace_id, id) on delete cascade,
  foreign key (org_id, workspace_id, goal_id, version_id)
    references churngrid.model_versions (org_id, workspace_id, goal_id, id) on delete cascade
);
create index watches_version on churngrid.watches (version_id);

alter table churngrid.watches enable row level security;
alter table churngrid.watches force row level security;
create policy tenant on churngrid.watches to churngrid_app
  using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
  with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id());
grant select, insert, update (version_id, run_id, run_at, day, at, result) on churngrid.watches to churngrid_app;
