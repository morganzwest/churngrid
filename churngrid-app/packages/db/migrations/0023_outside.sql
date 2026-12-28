-- Outside services that a workspace has switched on, each with the organisation's own key (7.3 in the plan). Without a
-- row nothing is asked.
create table churngrid.outside_services (
  org_id       text not null,
  workspace_id text not null,
  kind         text not null check (kind in ('companies')),
  -- Checked at the end, so that a workspace and everything in it can be deleted in one go
  key          text not null references churngrid.sealed_values (id) deferrable initially deferred,
  person       text not null check (length(person) between 1 and 80),
  created_at   timestamptz not null default now(),
  -- Why the last question was not answered: the key was refused, nobody was there, or something broke over here
  problem      text check (problem in ('refused', 'away', 'broken')),
  -- How many are still to be asked about, as the last job left it
  left_over    integer not null default 0 check (left_over >= 0),
  -- The service allows only so many questions at a time
  rest_until   timestamptz,
  -- When the last answers came. Whatever was worked out before then could be different now
  answered_at  timestamptz,
  primary key (org_id, workspace_id, kind),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);

-- What Companies House said about each number, as days. Public facts only, kept for 30 days
create table churngrid.company_answers (
  org_id       text not null,
  workspace_id text not null,
  number       text not null check (number ~ '^[A-Z0-9]{8}$'),
  answer       jsonb not null check (length(answer::text) <= 10000),
  asked_at     timestamptz not null default now(),
  -- When something is due over there, or before the 30 days are over
  again_at     timestamptz not null,
  primary key (org_id, workspace_id, number),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);
create index company_answers_asked on churngrid.company_answers (asked_at);
create index company_answers_again on churngrid.company_answers (again_at);

do $$
declare t text;
begin
  foreach t in array array['outside_services', 'company_answers'] loop
    execute format('alter table churngrid.%I enable row level security', t);
    execute format('alter table churngrid.%I force row level security', t);
    execute format('create policy tenant on churngrid.%I to churngrid_app
      using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
      with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())', t);
    execute format('create policy lookup on churngrid.%I to churngrid_lookup using (true)', t);
  end loop;
end $$;
grant select, insert, delete, update (key, person, created_at, problem, left_over, rest_until, answered_at)
  on churngrid.outside_services to churngrid_app;
grant select, insert, delete, update (answer, asked_at, again_at) on churngrid.company_answers to churngrid_app;
grant select (org_id, workspace_id, kind, problem) on churngrid.outside_services to churngrid_lookup;
grant select (org_id, workspace_id, asked_at, again_at), delete on churngrid.company_answers to churngrid_lookup;

-- Workspaces with something to ask again, whoever's they are. The worker then binds that tenant to do it
create function churngrid.companies_due(p_most integer) returns table (org_id text, workspace_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select s.org_id, s.workspace_id from churngrid.outside_services s
    join churngrid.company_answers a on a.org_id = s.org_id and a.workspace_id = s.workspace_id
   where s.kind = 'companies' and s.problem is distinct from 'refused' and a.again_at <= now()
   group by s.org_id, s.workspace_id
   order by min(a.again_at)
   limit p_most
$$;
create function churngrid.companies_tidy() returns void
language sql security definer set search_path = pg_catalog as $$
  delete from churngrid.company_answers where asked_at < now() - interval '30 days'
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.companies_due(integer) owner to churngrid_lookup;
alter function churngrid.companies_tidy() owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.companies_due(integer) from public;
revoke execute on function churngrid.companies_tidy() from public;
grant execute on function churngrid.companies_due(integer), churngrid.companies_tidy() to churngrid_app;
