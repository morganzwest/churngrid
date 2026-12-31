-- Another system that goes wrong, or means harm, could write one ID in so many ways that nobody could say any more whose
-- each of them is, and then nobody could be erased. So only a few are taken in single scores (FR-175), and this counts them
alter table churngrid.single_scores
  add column record_like integer generated always as (churngrid.like_id(record_id)) stored;
create index single_scores_like on churngrid.single_scores (goal_id, record_like);

-- Room for as many ways to write one ID as a search can find
alter table churngrid.record_requests
  drop constraint record_requests_alike_check,
  add constraint record_requests_alike_check check (length(alike::text) <= 20000000);
