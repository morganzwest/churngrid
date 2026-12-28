-- Several questions in a workspace, and how far the setup guide is with each (FR-29 to FR-31).

-- How many of its steps are behind a question. Null once it is finished, as it is for those that were here before
alter table churngrid.goals add setup smallint check (setup between 0 and 6);
grant update (setup) on churngrid.goals to churngrid_app;

-- Which copies everyone was scored from, so that a score leads back to the exact rows (FR-101). Null for older runs
alter table churngrid.runs add copies jsonb check (length(copies::text) <= 1000000);

-- "Version 3" and "new names in Calls" say nothing without the question they belong to
alter table churngrid.notifications add goal_id text,
  add foreign key (org_id, workspace_id, goal_id) references churngrid.goals (org_id, workspace_id, id) on delete cascade;
create index notifications_by_goal on churngrid.notifications (goal_id) where goal_id is not null;
-- Every workspace has had one question until now
alter table churngrid.notifications no force row level security;
alter table churngrid.goals no force row level security;
update churngrid.notifications n set goal_id = g.id from churngrid.goals g
 where g.workspace_id = n.workspace_id
   and (n.kind like 'model.%' or n.kind in ('names.waiting', 'run.failed'));
alter table churngrid.goals force row level security;
alter table churngrid.notifications force row level security;
