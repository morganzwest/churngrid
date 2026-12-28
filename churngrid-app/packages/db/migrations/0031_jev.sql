-- Jev reads notes for a workspace that allows it, up to a limit in pounds each month (7.4 in the plan)
alter table churngrid.outside_services
  add column monthly_limit integer check (monthly_limit between 1 and 1000),
  drop constraint outside_services_kind_check,
  add constraint outside_services_kind_check check (kind in ('companies', 'jev')),
  add constraint outside_services_limit_check check ((kind = 'jev') = (monthly_limit is not null)),
  drop constraint outside_services_problem_check,
  add constraint outside_services_problem_check check (problem in ('refused', 'away', 'broken', 'limit')),
  -- The newest answers of which the live version has heard, so that it scores with each once
  add column told_at timestamptz;
grant update (monthly_limit, told_at) on churngrid.outside_services to churngrid_app;

-- One answer to one question about one note. Both are kept as hashes only, never as text. A row is written before the
-- note is sent, so the same one is never sent twice, and one without a value stays unknown
create table churngrid.jev_answers (
  org_id       text not null,
  workspace_id text not null,
  question     text not null check (question ~ '^[0-9a-f]{16}$'),
  note         text not null check (note ~ '^[0-9a-f]{16}$'),
  -- 1 or 0 for yes or no, or the place of the answer among those that were given
  value        smallint check (value between 0 and 9),
  -- How likely Jev says that is
  sure         real check (sure between 0 and 1),
  asked_at     timestamptz not null default now(),
  primary key (org_id, workspace_id, question, note),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);
-- What was read each month, in tokens, which is what Jev charges for
create table churngrid.jev_spend (
  org_id       text not null,
  workspace_id text not null,
  month        date not null check (extract(day from month) = 1),
  tokens       bigint not null check (tokens >= 0),
  primary key (org_id, workspace_id, month),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);

do $$
declare t text;
begin
  foreach t in array array['jev_answers', 'jev_spend'] loop
    execute format('alter table churngrid.%I enable row level security', t);
    execute format('alter table churngrid.%I force row level security', t);
    execute format('create policy tenant on churngrid.%I to churngrid_app
      using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
      with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())', t);
  end loop;
end $$;
grant select, insert, delete, update (value, sure) on churngrid.jev_answers to churngrid_app;
grant select, insert, update (tokens) on churngrid.jev_spend to churngrid_app;
