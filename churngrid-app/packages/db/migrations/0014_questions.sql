-- Questions and their settings, as versions that nothing changes (FR-29, FR-30, FR-53, FR-100), and which rows of
-- other tables belong to which record (FR-52, FR-114 to FR-118).

-- What points at a table can then never point at somebody else's
alter table churngrid.source_tables add unique (org_id, workspace_id, id);

create table churngrid.goals (
  id           text primary key check (id ~ '^goal_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  created_at   timestamptz not null default now(),
  unique (org_id, workspace_id, id),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);

create table churngrid.setting_versions (
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  kind         text not null check (kind in ('question', 'bands', 'policy', 'map', 'recipe')),
  number       integer not null check (number > 0),
  body         jsonb not null check (length(body::text) <= 4000000),
  note         text not null check (length(note) between 1 and 400),
  -- Of what it says, so that two versions with the same contents have the same one
  fingerprint  bytea not null check (octet_length(fingerprint) = 32),
  -- For a recipe, the version of the map it was made for (FR-56)
  map_number   integer check (map_number is null or kind = 'recipe'),
  person       text not null,
  created_at   timestamptz not null default now(),
  primary key (org_id, workspace_id, goal_id, kind, number),
  foreign key (org_id, workspace_id, goal_id) references churngrid.goals (org_id, workspace_id, id) on delete cascade
);

-- What somebody is working on. Nothing that scores or trains ever reads it (FR-53)
create table churngrid.setting_drafts (
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  kind         text not null check (kind in ('map', 'recipe')),
  body         jsonb not null check (length(body::text) <= 4000000),
  person       text not null,
  changed_at   timestamptz not null default now(),
  primary key (org_id, workspace_id, goal_id, kind),
  foreign key (org_id, workspace_id, goal_id) references churngrid.goals (org_id, workspace_id, id) on delete cascade
);

-- What a person decided about one exact spelling (FR-116). It belongs to the map versions from `since` up to `until`.
-- While `since` is null it is in the draft only, and `dropped` says that the draft leaves it out. `about` is the
-- fingerprint of the main table, its ID, the joined table and its column of names: with others a decision says nothing
create table churngrid.name_links (
  id           bigint generated always as identity primary key,
  org_id       text not null,
  workspace_id text not null,
  goal_id      text not null,
  main_id      text not null,
  table_id     text not null,
  about        bytea not null check (octet_length(about) = 32),
  name         text not null check (length(name) between 1 and 300),
  -- Null when it is none of them
  record       text check (length(record) between 1 and 200),
  person       text not null,
  decided_at   timestamptz not null default now(),
  since        integer,
  until        integer,
  dropped      boolean not null default false,
  check (until > since),
  foreign key (org_id, workspace_id, goal_id) references churngrid.goals (org_id, workspace_id, id) on delete cascade,
  foreign key (org_id, workspace_id, main_id) references churngrid.source_tables (org_id, workspace_id, id) on delete cascade,
  foreign key (org_id, workspace_id, table_id) references churngrid.source_tables (org_id, workspace_id, id) on delete cascade
);
create unique index name_links_now on churngrid.name_links (org_id, workspace_id, goal_id, about, name)
  where until is null and not dropped;
create index name_links_record on churngrid.name_links (goal_id, record);

-- How many rows of a table find their record, counted over whole copies. `what` is the fingerprint of the question
-- that was counted, and `copies` of the copies it was counted in, so a newer copy takes the place of an older one
create table churngrid.match_counts (
  org_id       text not null,
  workspace_id text not null,
  what         bytea not null check (octet_length(what) = 32),
  copies       bytea not null check (octet_length(copies) = 32),
  main_id      text not null,
  -- The same for what was counted in the main table alone
  table_id     text not null,
  result       jsonb not null check (length(result::text) <= 4000),
  counted_at   timestamptz not null default now(),
  primary key (org_id, workspace_id, what),
  foreign key (org_id, workspace_id, main_id) references churngrid.source_tables (org_id, workspace_id, id) on delete cascade,
  foreign key (org_id, workspace_id, table_id) references churngrid.source_tables (org_id, workspace_id, id) on delete cascade,
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);
-- Each different name in it, with the records it might be. Suggestions only: `name_links` holds what was decided
create table churngrid.name_guesses (
  org_id       text not null,
  workspace_id text not null,
  what         bytea not null,
  position     integer not null,
  name         text not null check (length(name) between 1 and 300),
  rows         bigint not null check (rows > 0),
  close        text not null check (close in ('same', 'close', 'possible', 'several', 'none')),
  records      jsonb not null check (length(records::text) <= 8000),
  primary key (org_id, workspace_id, what, name),
  foreign key (org_id, workspace_id, what) references churngrid.match_counts (org_id, workspace_id, what) on delete cascade
);

do $$
declare t text;
begin
  foreach t in array array['goals', 'setting_versions', 'setting_drafts', 'name_links', 'match_counts', 'name_guesses'] loop
    execute format('alter table churngrid.%I enable row level security', t);
    execute format('alter table churngrid.%I force row level security', t);
    execute format('create policy tenant on churngrid.%I to churngrid_app
      using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
      with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())', t);
  end loop;
end $$;
-- A decision that was saved with a version stays, until a table it is about has been removed
create policy keep on churngrid.name_links as restrictive for delete to churngrid_app using (
  since is null or exists (
    select 1 from churngrid.source_tables t join churngrid.sources s on s.id = t.source_id
     where t.id in (main_id, table_id) and s.removed_at is not null
  )
);
-- A version is never changed or deleted, whatever the application does (plan, section 12)
grant select, insert on churngrid.goals, churngrid.setting_versions to churngrid_app;
grant select, insert, delete, update (body, person, changed_at) on churngrid.setting_drafts to churngrid_app;
grant select, insert, delete, update (since, until, dropped) on churngrid.name_links to churngrid_app;
grant select, insert, delete, update (copies, result, counted_at) on churngrid.match_counts to churngrid_app;
grant select, insert, delete on churngrid.name_guesses to churngrid_app;

-- Workspaces that are here already get the first question too. Its ID is made out of the workspace's own
alter table churngrid.workspaces no force row level security;
alter table churngrid.goals no force row level security;
alter table churngrid.setting_versions no force row level security;
with made as (
  insert into churngrid.goals (id, org_id, workspace_id)
  select 'goal_' || substr(w.id, 4), w.org_id, w.id from churngrid.workspaces w
   where not exists (select 1 from churngrid.goals g where g.workspace_id = w.id)
  returning id, org_id, workspace_id
), first (kind, note, body) as (values
  ('question', 'First version', '{"horizon":90,"name":"Clients who may leave","noun":"client","nouns":"clients","past":"left","stay":"stayed","value_months":12,"will":"leave"}'),
  ('bands', 'Starting bands', '{"high":0.25,"medium":0.1}'),
  ('policy', 'Starting rules', '{"auto":true,"drift_at":0.25,"every_days":90}')
)
insert into churngrid.setting_versions (org_id, workspace_id, goal_id, kind, number, body, note, fingerprint, person)
select m.org_id, m.workspace_id, m.id, f.kind, 1, f.body::jsonb, f.note,
       sha256(convert_to('{"body":' || f.body || ',"kind":"' || f.kind || '"}', 'utf8')), 'system'
  from made m cross join first f;
alter table churngrid.workspaces force row level security;
alter table churngrid.goals force row level security;
alter table churngrid.setting_versions force row level security;
