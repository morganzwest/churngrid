-- Another system can send an erased record again by an ID that is written in another way. That is refused, as it was before
-- the erasure. A copy can still have a row with that ID, because a source can tell two records apart by it
alter table churngrid.suppressed_ids add column near boolean not null default false;
alter table churngrid.suppressed_ids drop constraint suppressed_ids_pkey;
alter table churngrid.suppressed_ids
  add primary key (org_id, workspace_id, table_id, column_name, own, tidied, near, hash);
