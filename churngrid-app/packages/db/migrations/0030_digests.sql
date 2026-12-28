-- The weekly digest of a question (T9.8): what somebody chose, whose list goes to whom, and what was sent. Never what was
-- in an email (FR-159).
create table churngrid.digests (
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null primary key,
  day          text not null check (length(day) <= 10),
  -- In the United Kingdom, whatever its clocks do
  time         text not null check (time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  many         smallint not null check (many between 1 and 50),
  band         text not null check (length(band) <= 10),
  skip         boolean not null,
  names        boolean not null,
  -- When the next one goes out. Null while it is switched off
  next_at      timestamptz,
  foreign key (org_id, workspace_id, goal_id) references churngrid.goals (org_id, workspace_id, id) on delete cascade
);
create index digests_next on churngrid.digests (next_at) where next_at is not null;

-- Who gets the list of an account manager, where somebody chose. The rest goes by their names
create table churngrid.digest_people (
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  -- As the data has it, but in small letters, because the same name can be written in several ways
  manager      text not null check (length(manager) between 1 and 400),
  -- Null when it is switched off, and when whoever got it has left. Then somebody has to choose again
  user_id      text,
  off          boolean not null,
  primary key (goal_id, manager),
  foreign key (org_id, workspace_id, goal_id) references churngrid.goals (org_id, workspace_id, id) on delete cascade,
  foreign key (org_id, user_id) references churngrid.memberships (org_id, user_id) on delete set null (user_id)
);
create index digest_people_by_member on churngrid.digest_people (org_id, user_id);

-- One email to one person
create table churngrid.digest_sends (
  id           text primary key check (id ~ '^dig_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  user_id      text not null,
  due_at       timestamptz not null,
  test         boolean not null default false,
  -- In a test, whose list it shows. Null once it is over, because the name is out of the customer's data
  test_of      text check (test_of <> '' and (test or test_of is null)),
  -- When it is tried next. Null when that is over
  mail_at      timestamptz default now(),
  mail_tries   smallint not null default 0,
  sent_at      timestamptz,
  -- How many records it listed
  records      integer,
  problem      text check (problem in ('refused', 'late', 'stopped')),
  unique (goal_id, user_id, due_at),
  foreign key (org_id, workspace_id, goal_id) references churngrid.goals (org_id, workspace_id, id) on delete cascade,
  foreign key (org_id, user_id) references churngrid.memberships (org_id, user_id) on delete cascade
);
create index digest_sends_newest on churngrid.digest_sends (goal_id, due_at desc);
create index digest_sends_by_member on churngrid.digest_sends (org_id, user_id);
create index digest_sends_to_mail on churngrid.digest_sends (mail_at) where mail_at is not null;

do $$
declare t text;
begin
  foreach t in array array['digests', 'digest_people', 'digest_sends'] loop
    execute format('alter table churngrid.%I enable row level security', t);
    execute format('alter table churngrid.%I force  row level security', t);
    execute format('create policy tenant on churngrid.%I to churngrid_app
      using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
      with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())', t);
  end loop;
end $$;
grant select, insert, update on churngrid.digests to churngrid_app;
grant select, insert, update, delete on churngrid.digest_people to churngrid_app;
grant select, insert, update (test_of, mail_at, mail_tries, sent_at, records, problem) on churngrid.digest_sends to churngrid_app;

create policy lookup on churngrid.digests to churngrid_lookup using (true);
create policy lookup on churngrid.digest_sends to churngrid_lookup using (true);
grant select (org_id, workspace_id, goal_id, next_at) on churngrid.digests to churngrid_lookup;
grant select (org_id, workspace_id, id, due_at, mail_at), delete on churngrid.digest_sends to churngrid_lookup;
-- What is due, whoever's it is. The worker then binds that tenant
create function churngrid.digests_due(p_most integer)
returns table (org_id text, workspace_id text, goal_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select d.org_id, d.workspace_id, d.goal_id from churngrid.digests d
   where d.next_at <= now() order by d.next_at limit p_most
$$;
create function churngrid.digest_sends_due(p_most integer)
returns table (org_id text, workspace_id text, id text)
language sql stable security definer set search_path = pg_catalog as $$
  select s.org_id, s.workspace_id, s.id from churngrid.digest_sends s
   where s.mail_at <= now() order by s.mail_at limit p_most
$$;
create function churngrid.digest_sends_tidy() returns void
language sql security definer set search_path = pg_catalog as $$
  delete from churngrid.digest_sends where due_at < now() - interval '90 days'
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.digests_due(integer) owner to churngrid_lookup;
alter function churngrid.digest_sends_due(integer) owner to churngrid_lookup;
alter function churngrid.digest_sends_tidy() owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.digests_due(integer), churngrid.digest_sends_due(integer),
  churngrid.digest_sends_tidy() from public;
grant execute on function churngrid.digests_due(integer), churngrid.digest_sends_due(integer),
  churngrid.digest_sends_tidy() to churngrid_app;
