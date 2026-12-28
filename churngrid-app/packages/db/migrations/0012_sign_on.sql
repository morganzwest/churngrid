-- Company sign-on: domains, one identity provider for each organisation, and who has to use it (FR-21 to FR-24).
create table churngrid.domains (
  org_id     text not null references churngrid.organisations (id) on delete cascade,
  name       text not null check (name = lower(name) and length(name) between 4 and 253),
  -- What the text record has to say. It is not secret, because everybody can read DNS
  record     text not null check (length(record) between 40 and 100),
  proved_at  timestamptz,
  created_at timestamptz not null default now(),
  primary key (org_id, name)
);
-- Anybody may ask for a domain. Only one organisation can have proved it (FR-21)
create unique index domains_proved on churngrid.domains (name) where proved_at is not null;

create table churngrid.sso_connections (
  org_id       text primary key references churngrid.organisations (id) on delete cascade,
  protocol     text not null check (protocol in ('saml', 'oidc')),
  name         text not null check (length(trim(name)) between 1 and 60),
  -- The provider's entity ID, or its issuer
  issuer       text not null check (length(issuer) between 1 and 1000),
  -- SAML: where people are sent, and what answers are signed with
  entry        text,
  certificates text[],
  -- OpenID Connect
  client_id    text,
  secret_id    text,
  tested_at    timestamptz,
  -- Whether the test showed that it signs people in anew when it is asked to, and says when (FR-18)
  asks_again   boolean not null default false,
  is_on        boolean not null default false,
  required     boolean not null default false,
  -- The Owner who keeps other access, in case the provider fails (FR-23)
  keeper       text references churngrid.users (id) on delete restrict,
  check (case protocol when 'saml' then num_nonnulls(entry, certificates) = 2 and num_nonnulls(client_id, secret_id) = 0
                       else num_nonnulls(client_id, secret_id) = 2 and num_nonnulls(entry, certificates) = 0 end),
  check (not is_on or tested_at is not null),
  check (not required or (is_on and keeper is not null))
);

-- A sign-in that has gone to the provider and not come back. The secret is in the browser, and this is its fingerprint
create table churngrid.sign_ons (
  hash       bytea primary key check (length(hash) = 32),
  org_id     text not null references churngrid.organisations (id) on delete cascade,
  kind       text not null check (kind in ('sign-in', 'test', 'again')),
  session_id text references churngrid.sessions (id) on delete cascade,
  expires_at timestamptz not null,
  check ((kind = 'sign-in') = (session_id is null))
);

do $$ declare name text; begin
  foreach name in array array['domains', 'sso_connections', 'sign_ons'] loop
    execute format('alter table churngrid.%I enable row level security', name);
    execute format('alter table churngrid.%I force row level security', name);
    execute format('create policy tenant on churngrid.%I to churngrid_app
      using (org_id = churngrid.org_id()) with check (org_id = churngrid.org_id())', name);
    execute format('grant select, insert, update, delete on churngrid.%I to churngrid_app', name);
  end loop;
end $$;

-- What somebody gets who signs on for the first time (FR-24)
alter table churngrid.organisations
  add column first_role text not null default 'viewer' check (first_role in ('analyst', 'manager', 'viewer'));
alter table churngrid.memberships
  add column source text not null default 'invited' check (source in ('invited', 'sso', 'scim'));

-- Set when the organisation's own sign-on made the session. It then opens that organisation and nothing else, because
-- whoever runs the provider can become anybody there, and has no say over the other organisations of the same person
alter table churngrid.sessions
  add column through text references churngrid.organisations (id) on delete cascade;

create policy lookup on churngrid.domains for select to churngrid_lookup using (true);
create policy lookup on churngrid.sso_connections for select to churngrid_lookup using (true);
create policy lookup on churngrid.users for select to churngrid_lookup using (true);
grant select on churngrid.domains to churngrid_lookup;
grant select (org_id, name, is_on, required, keeper) on churngrid.sso_connections to churngrid_lookup;
grant select (id, email) on churngrid.users to churngrid_lookup;

-- Which organisation signs on the people of a domain. Asked before anybody is known
create function churngrid.sign_on_for(p_domain text) returns table (org_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select s.org_id from churngrid.domains d join churngrid.sso_connections s on s.org_id = d.org_id
   where d.name = p_domain and d.proved_at is not null and s.is_on
$$;

-- Who proved a domain and has no text record for it any more. Asked by an organisation that has just shown its own
create function churngrid.domain_lost_by(p_domain text, p_found text[]) returns table (org_id text)
language sql stable security definer set search_path = pg_catalog as $$
  select d.org_id from churngrid.domains d
   where d.name = p_domain and d.proved_at is not null and d.record <> all (p_found)
$$;

-- `company` is the name of the provider this person has to go through, if they have to
drop function churngrid.organisations_of(text);
create function churngrid.organisations_of(p_user text)
returns table (org_id text, name text, role text, status text, trust_days smallint, session_hours smallint, company text)
language sql stable security definer set search_path = pg_catalog as $$
  select m.org_id, o.name, m.role, m.status, o.trust_days, o.session_hours,
         (select s.name from churngrid.sso_connections s join churngrid.domains d on d.org_id = s.org_id
           where s.org_id = m.org_id and s.required and s.keeper <> m.user_id
             and d.proved_at is not null and d.name = split_part(u.email, '@', 2))
    from churngrid.memberships m
    join churngrid.organisations o on o.id = m.org_id
    join churngrid.users u on u.id = m.user_id
   where m.user_id = p_user order by o.name, o.id
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.sign_on_for(text) owner to churngrid_lookup;
alter function churngrid.domain_lost_by(text, text[]) owner to churngrid_lookup;
alter function churngrid.organisations_of(text) owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.sign_on_for(text), churngrid.domain_lost_by(text, text[]),
  churngrid.organisations_of(text) from public;
grant execute on function churngrid.sign_on_for(text), churngrid.domain_lost_by(text, text[]) to churngrid_app;
grant execute on function churngrid.organisations_of(text) to churngrid_auth;

-- While sign-on is required, the Owner who keeps other access stays an active Owner. Checked here, as for the last Owner
create function churngrid.keep_the_keeper() returns trigger language plpgsql as $$
begin
  if (tg_op = 'DELETE' or new.role <> 'owner' or new.status <> 'active')
     and exists (select 1 from churngrid.organisations o where o.id = old.org_id)
     and exists (select 1 from churngrid.sso_connections s
                  where s.org_id = old.org_id and s.required and s.keeper = old.user_id) then
    raise exception 'The owner who keeps other access has to stay' using errcode = 'CG002';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger keep_the_keeper before update or delete on churngrid.memberships
  for each row execute function churngrid.keep_the_keeper();
