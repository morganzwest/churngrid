-- The monthly report of a question (T9.9).
create table churngrid.report_settings (
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null primary key,
  -- Whether reports show the names of records. Without them they have IDs, and the files do not hold the names either
  names        boolean not null default true,
  -- The newest month whose report was begun by the clock. Null while that is switched off
  done         text check (done ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  foreign key (org_id, workspace_id, goal_id) references churngrid.goals (org_id, workspace_id, id) on delete cascade
);

-- Who is told that one is ready
create table churngrid.report_people (
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  user_id      text not null,
  primary key (goal_id, user_id),
  foreign key (org_id, workspace_id, goal_id) references churngrid.goals (org_id, workspace_id, id) on delete cascade,
  foreign key (org_id, user_id) references churngrid.memberships (org_id, user_id) on delete cascade
);
create index report_people_by_member on churngrid.report_people (org_id, user_id);

-- Its figures and the PDF are encrypted files. Nothing here says anything about a record
create table churngrid.reports (
  id           text primary key check (id ~ '^rep_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  -- What it is called, such as REP-001
  number       integer not null check (number > 0),
  month        text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  -- The version that made its scores
  version      integer not null,
  fingerprint  text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  person       text not null,
  made_at      timestamptz not null default now(),
  -- When a record was last erased from it, the only thing that ever changes one (FR-161)
  changed_at   timestamptz,
  -- What the comparison said, and on which day. A later report gives an answer only when it is the same as here (FR-146)
  contact_day  date,
  contact      text check (contact in ('more_staying', 'more_leaving', 'no_clear_difference', 'too_early')),
  unique (org_id, workspace_id, number),
  foreign key (org_id, workspace_id, goal_id) references churngrid.goals (org_id, workspace_id, id) on delete cascade
);
create index reports_newest on churngrid.reports (goal_id, number desc);

do $$
declare t text;
begin
  foreach t in array array['report_settings', 'report_people', 'reports'] loop
    execute format('alter table churngrid.%I enable row level security', t);
    execute format('alter table churngrid.%I force row level security', t);
    execute format('create policy tenant on churngrid.%I to churngrid_app
      using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
      with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())', t);
  end loop;
end $$;
grant select, insert, update (names, done) on churngrid.report_settings to churngrid_app;
grant select, insert, delete on churngrid.report_people to churngrid_app;
grant select, insert on churngrid.reports to churngrid_app;
-- Only erasing a record changes a report
create policy privacy on churngrid.reports to churngrid_privacy
  using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
  with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id());
grant select, update (fingerprint, changed_at) on churngrid.reports to churngrid_privacy;

-- Questions whose report about this month has not been begun. The worker then binds each tenant
create policy lookup on churngrid.report_settings for select to churngrid_lookup using (true);
grant select (org_id, workspace_id, goal_id, done) on churngrid.report_settings to churngrid_lookup;
create function churngrid.reports_due(p_month text) returns table (org_id text, workspace_id text, goal_id text)
language sql stable security definer set search_path = pg_catalog as $$
  -- Some wait for a copy of their data for days, and must not keep the others from their turn
  select s.org_id, s.workspace_id, s.goal_id from churngrid.report_settings s
   where s.done < p_month order by random() limit 1000
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.reports_due(text) owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.reports_due(text) from public;
grant execute on function churngrid.reports_due(text) to churngrid_app;
