-- Whether a record was not at high risk in the run before, whatever version that was. Whoever is told that a run found
-- some asks for the list of them (13.3 in the plan)
alter table churngrid.scores add column newly_high boolean not null default false;
create index scores_newly_high on churngrid.scores (run_id, rank) where newly_high;
