-- Records that a HubSpot workflow sent to be scored, and what it was told (FR-131 to FR-137)
create table churngrid.hubspot_calls (
  portal_id    bigint not null,
  -- HubSpot's own name for one step of one record. A repeat has the same one, and no other workspace may answer it
  callback_id  text not null check (length(callback_id) between 1 and 200),
  org_id       text not null,
  workspace_id text not null,
  -- When HubSpot sent it, or was last told to wait
  at           timestamptz not null default now(),
  goal_id      text,
  record       text check (record in ('companies', 'deals', 'contacts', 'tickets')),
  object_id    text,
  -- The ID that this record has here, once HubSpot has said it
  record_id    text,
  answer       jsonb,
  -- Why there is no answer
  problem      text check (length(problem) <= 500),
  -- HubSpot was told to wait, so somebody has to call it back
  waiting      boolean not null default false,
  -- The answer is still to be written on the record in HubSpot
  saving       boolean not null default false,
  -- What an answer did not reach: the workflow, or the record
  missed       text check (missed in ('answer', 'save')),
  -- When the worker looks at it next. Nothing is left to do without one
  run_at       timestamptz,
  primary key (portal_id, callback_id),
  check (answer is null or problem is null),
  check (run_at is not null or not (waiting or saving)),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);
create index hubspot_calls_newest on churngrid.hubspot_calls (workspace_id, at desc);
create index hubspot_calls_due on churngrid.hubspot_calls (org_id, workspace_id, run_at) where run_at is not null;
create index hubspot_calls_old on churngrid.hubspot_calls (at) where object_id is not null;

-- Whether answers are saved on the records in HubSpot too (FR-134)
alter table churngrid.hubspot_connections add column save boolean not null default false;
grant update (save) on churngrid.hubspot_connections to churngrid_app;

alter table churngrid.hubspot_calls enable row level security;
alter table churngrid.hubspot_calls force row level security;
create policy tenant on churngrid.hubspot_calls to churngrid_app
  using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
  with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id());
grant select, insert, update (at, record_id, answer, problem, waiting, saving, missed, run_at)
  on churngrid.hubspot_calls to churngrid_app;

create policy lookup on churngrid.hubspot_calls to churngrid_lookup using (true) with check (true);
grant select (org_id, workspace_id, run_at, at, object_id),
  update (goal_id, record, object_id, record_id, answer, problem) on churngrid.hubspot_calls to churngrid_lookup;
-- Every workspace with something to do. Whoever asks then binds that one to read the rest
create function churngrid.hubspot_calls_due() returns table (org_id text, workspace_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select c.org_id, c.workspace_id from churngrid.hubspot_calls c
   where c.run_at <= now() group by c.org_id, c.workspace_id order by min(c.run_at) limit 100
$$;
-- After four days only the callback ID is left, so that an old request can still be refused (FR-136)
create function churngrid.hubspot_calls_tidy() returns void
language sql security definer set search_path = pg_catalog as $$
  update churngrid.hubspot_calls
     set goal_id = null, record = null, object_id = null, record_id = null, answer = null, problem = null
   where at < now() - interval '4 days' and object_id is not null
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.hubspot_calls_due() owner to churngrid_lookup;
alter function churngrid.hubspot_calls_tidy() owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.hubspot_calls_due(), churngrid.hubspot_calls_tidy() from public;
grant execute on function churngrid.hubspot_calls_due(), churngrid.hubspot_calls_tidy() to churngrid_app;
