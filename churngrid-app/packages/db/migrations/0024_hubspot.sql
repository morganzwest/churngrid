-- Somebody is on the way to HubSpot and back to approve the app (FR-130). What they come back with fits once, and only
-- them and this workspace
create table churngrid.hubspot_trips (
  hash         bytea primary key check (octet_length(hash) = 32),
  org_id       text not null,
  workspace_id text not null,
  person       text not null,
  created_at   timestamptz not null default now(),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);
create index hubspot_trips_by_workspace on churngrid.hubspot_trips (workspace_id, created_at);

-- The HubSpot account of a workspace, and what opens it
create table churngrid.hubspot_connections (
  org_id        text not null,
  workspace_id  text not null,
  portal_id     bigint not null check (portal_id > 0),
  account       text not null check (length(account) between 1 and 200),
  person        text not null,
  connected_at  timestamptz not null default now(),
  -- Checked at the end, so that a workspace and everything in it can be deleted in one go
  access_token  text references churngrid.sealed_values (id) deferrable initially deferred,
  refresh_token text references churngrid.sealed_values (id) deferrable initially deferred,
  access_until  timestamptz not null,
  -- When the worker asks for the next access token. That is also how it notices that the app was removed
  renew_at      timestamptz not null,
  -- HubSpot no longer knows the connection. Its tokens are gone, and the row says so to people
  ended_at      timestamptz,
  primary key (org_id, workspace_id),
  check ((ended_at is null) = (access_token is not null)),
  check ((ended_at is null) = (refresh_token is not null)),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);
-- The account in a request from HubSpot decides the workspace, so it can only be one (FR-132)
create unique index hubspot_portals on churngrid.hubspot_connections (portal_id) where ended_at is null;
create index hubspot_connections_due on churngrid.hubspot_connections (renew_at) where ended_at is null;

-- Which kind of record answers which question, and the property that holds its ID here (FR-133)
create table churngrid.hubspot_maps (
  org_id       text not null,
  workspace_id text not null,
  record       text not null check (record in ('companies', 'deals', 'contacts', 'tickets')),
  goal_id      text not null,
  property     text not null check (length(property) between 1 and 200),
  primary key (org_id, workspace_id, record),
  foreign key (org_id, workspace_id, goal_id) references churngrid.goals (org_id, workspace_id, id) on delete cascade
);

do $$
declare t text;
begin
  foreach t in array array['hubspot_trips', 'hubspot_connections', 'hubspot_maps'] loop
    execute format('alter table churngrid.%I enable row level security', t);
    execute format('alter table churngrid.%I force row level security', t);
    execute format('create policy tenant on churngrid.%I to churngrid_app
      using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
      with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())', t);
  end loop;
end $$;
grant select, insert, delete on churngrid.hubspot_trips to churngrid_app;
grant select, insert, delete, update (access_token, refresh_token, access_until, renew_at, ended_at)
  on churngrid.hubspot_connections to churngrid_app;
grant select, insert, delete, update (goal_id, property) on churngrid.hubspot_maps to churngrid_app;

-- Whose tokens are due, over every organisation, and who has an account. Whoever asks then binds that one to read the rest
create policy lookup on churngrid.hubspot_connections for select to churngrid_lookup using (true);
grant select (org_id, workspace_id, portal_id, renew_at, ended_at) on churngrid.hubspot_connections to churngrid_lookup;
create function churngrid.hubspot_due() returns table (org_id text, workspace_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select c.org_id, c.workspace_id from churngrid.hubspot_connections c
   where c.ended_at is null and c.renew_at <= now() order by c.renew_at limit 500
$$;
create function churngrid.hubspot_holder(portal bigint) returns table (org_id text, workspace_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select c.org_id, c.workspace_id from churngrid.hubspot_connections c where c.ended_at is null and c.portal_id = portal
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.hubspot_due() owner to churngrid_lookup;
alter function churngrid.hubspot_holder(bigint) owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.hubspot_due(), churngrid.hubspot_holder(bigint) from public;
grant execute on function churngrid.hubspot_due(), churngrid.hubspot_holder(bigint) to churngrid_app;
