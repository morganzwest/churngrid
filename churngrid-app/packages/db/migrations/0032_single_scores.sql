-- Scores that were asked for one at a time (9.1 in the plan). Each is kept as it was answered, so that "why did we say
-- that in March?" can be answered (FR-83). A "what if" is never here
create table churngrid.single_scores (
  id           text not null check (id ~ '^scr_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  version_id   text not null,
  at           timestamptz not null default date_trunc('milliseconds', clock_timestamp()),
  -- Null for a new record without an ID
  record_id    text check (length(record_id) between 1 and 200),
  person       text not null,
  route        text not null check (length(route) between 1 and 60),
  -- It is about values that somebody sent, and not about what is known here
  sent         boolean not null,
  chance       double precision not null check (chance between 0 and 1),
  -- The whole answer, with every reason
  answer       jsonb not null check (length(answer::text) <= 1000000),
  primary key (at, id),
  foreign key (org_id, workspace_id, goal_id, version_id)
    references churngrid.model_versions (org_id, workspace_id, goal_id, id) on delete cascade
) partition by range (at);
create index single_scores_goal on churngrid.single_scores (goal_id, at desc);
create index single_scores_record on churngrid.single_scores (goal_id, record_id, at desc);
alter table churngrid.single_scores enable row level security;
alter table churngrid.single_scores force row level security;
create policy tenant on churngrid.single_scores to churngrid_app
  using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
  with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id());
grant select, insert on churngrid.single_scores to churngrid_app;
select churngrid.months_ahead();
