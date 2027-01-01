-- A sign-in to somebody's database may not be given every row of a table. `sight` says why, as the last copy found it, and
-- is empty when it is sure to be all of them. `partly` is set once somebody has said that the rows it may see will do
alter table churngrid.source_tables
  add column sight text check (sight in ('part', 'filtered', 'unknown')),
  add column partly boolean not null default false;
grant update (sight, partly) on churngrid.source_tables to churngrid_app;
