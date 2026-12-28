-- What was sent about a record that no copy has stays until a copy has it. Everything else goes with the next copy
alter table churngrid.record_changes
  -- Whether it had never been scored when something was first sent about it, so that no source had it
  add column fresh boolean not null default false;
grant update (fresh) on churngrid.record_changes to churngrid_app;
