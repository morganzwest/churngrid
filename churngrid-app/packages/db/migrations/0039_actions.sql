-- What somebody does about a score, and what came of it (section 9.4 of the plan).

create table churngrid.actions (
  id           text primary key check (id ~ '^act_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  -- Its name is read from its newest score, so that it is kept in one place only
  record_id    text not null check (length(record_id) between 1 and 200),
  kind         text not null check (kind in ('call', 'review', 'renewal', 'issues', 'price')),
  note         text not null default '' check (length(note) <= 500),
  -- Who does it
  owner        text not null,
  due          text not null check (due ~ '^\d{4}-\d{2}-\d{2}$'),
  status       text not null default 'todo' check (status in ('todo', 'doing', 'done')),
  outcome      text check (outcome in ('stayed', 'left', 'early')),
  -- The day of the contact, which may be before the day on which somebody wrote it down
  done_on      text check (done_on ~ '^\d{4}-\d{2}-\d{2}$'),
  -- The score that it was made for, as it was then
  chance       double precision not null check (chance between 0 and 1),
  version_id   text,
  -- How often it was changed. Whoever saves says which one they saw, so that nobody overwrites what they have not read
  changes      integer not null default 0,
  -- Who made it
  person       text not null,
  created_at   timestamptz not null default now(),
  check ((status = 'done') = (outcome is not null) and (outcome is null) = (done_on is null)),
  foreign key (org_id, workspace_id, goal_id)
    references churngrid.goals (org_id, workspace_id, id) on delete cascade,
  foreign key (org_id, workspace_id, goal_id, version_id)
    references churngrid.model_versions (org_id, workspace_id, goal_id, id) on delete set null (version_id)
);
-- The same thing is never to be done twice at once for one record
create unique index actions_open on churngrid.actions (goal_id, record_id, kind) where status <> 'done';
create index actions_goal on churngrid.actions (goal_id, status, due);
create index actions_record on churngrid.actions (goal_id, record_id);
create index actions_version on churngrid.actions (version_id);

alter table churngrid.actions enable row level security;
alter table churngrid.actions force row level security;
create policy tenant on churngrid.actions to churngrid_app
  using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
  with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id());
-- What it was made for stays as it was
grant select, insert, delete, update (kind, note, owner, due, status, outcome, done_on, changes) on churngrid.actions to churngrid_app;
