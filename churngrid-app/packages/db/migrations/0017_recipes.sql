-- What the engine said about the steps of a recipe last, and what it showed of them (FR-55). It can always be asked
-- again. `look` is `steps`, `facts` or the number of one step. `what` is the fingerprint of the map, the recipe and the
-- copies that it is about, and `day` the day that its facts are as of.
create table churngrid.recipe_answers (
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  look         text not null check (length(look) between 1 and 40),
  what         bytea not null check (octet_length(what) = 32),
  day          text not null check (day ~ '^\d{4}-\d{2}-\d{2}$'),
  result       jsonb not null check (length(result::text) <= 10000000),
  primary key (org_id, workspace_id, goal_id, look),
  foreign key (org_id, workspace_id, goal_id) references churngrid.goals (org_id, workspace_id, id) on delete cascade
);
alter table churngrid.recipe_answers enable row level security;
alter table churngrid.recipe_answers force  row level security;
create policy tenant on churngrid.recipe_answers to churngrid_app
  using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
  with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id());
grant select, insert, delete, update (what, day, result) on churngrid.recipe_answers to churngrid_app;
