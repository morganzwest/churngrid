-- Addresses of other systems that are told when something happens (13.3 in the plan)
create table churngrid.webhooks (
  id           text primary key check (id ~ '^wh_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  url          text not null check (url like 'https://%' and length(url) <= 2000),
  events       text[] not null check (cardinality(events) > 0 and events <@
                 array['score.high', 'run.finished', 'model.live', 'source.drift', 'model.suggested']),
  -- Checked at the end, so that a workspace and everything in it can be deleted in one go
  secret       text not null references churngrid.sealed_values (id) deferrable initially deferred,
  created_at   timestamptz not null default now(),
  paused_at    timestamptz,
  -- Whether somebody paused it, or ChurnGrid did because every call failed for a day
  paused_by    text check (paused_by in ('hand', 'failures')),
  -- Since something last worked. After a few, one call at a time finds out whether it works again
  failures     integer not null default 0,
  hold_until   timestamptz,
  check ((paused_at is null) = (paused_by is null)),
  unique (org_id, workspace_id, id),
  foreign key (org_id, workspace_id) references churngrid.workspaces (org_id, id) on delete cascade
);

-- What is sent, or was in the last week. The words are kept only until they have arrived
create table churngrid.webhook_calls (
  webhook_id   text not null,
  event_id     text not null check (event_id ~ '^evt_[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text not null,
  workspace_id text not null,
  type         text not null check (length(type) between 1 and 60),
  test         boolean not null default false,
  body         text check (length(body) <= 65536),
  status       text not null default 'waiting' check (status in ('waiting', 'sent', 'failed')),
  tries        integer not null default 0,
  created_at   timestamptz not null default now(),
  run_at       timestamptz not null default now(),
  lease_until  timestamptz,
  tried_at     timestamptz,
  -- What came back the last time: a status, or why there was none
  answer       smallint,
  problem      text check (length(problem) <= 60),
  primary key (webhook_id, event_id),
  check ((status = 'waiting') = (body is not null)),
  foreign key (org_id, workspace_id, webhook_id)
    references churngrid.webhooks (org_id, workspace_id, id) on delete cascade
);
create index webhook_calls_waiting on churngrid.webhook_calls (webhook_id, run_at, event_id) where status = 'waiting';
create index webhook_calls_under_way on churngrid.webhook_calls (lease_until) where lease_until is not null;
create index webhook_calls_newest on churngrid.webhook_calls (webhook_id, created_at desc);

do $$
declare t text;
begin
  foreach t in array array['webhooks', 'webhook_calls'] loop
    execute format('alter table churngrid.%I enable row level security', t);
    execute format('alter table churngrid.%I force row level security', t);
    execute format('create policy tenant on churngrid.%I to churngrid_app
      using      (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())
      with check (org_id = churngrid.org_id() and workspace_id = churngrid.workspace_id())', t);
    execute format('create policy lookup on churngrid.%I to churngrid_lookup using (true)', t);
  end loop;
end $$;
grant select, insert, delete, update (paused_at, paused_by, failures, hold_until)
  on churngrid.webhooks to churngrid_app;
grant select, insert, delete, update (status, body, tries, run_at, lease_until, tried_at, answer, problem)
  on churngrid.webhook_calls to churngrid_app;
grant select (id, org_id, paused_at, hold_until) on churngrid.webhooks to churngrid_lookup;
grant select (webhook_id, event_id, org_id, workspace_id, status, created_at, run_at, lease_until, tries),
  update (lease_until, tries, tried_at), delete on churngrid.webhook_calls to churngrid_lookup;

-- The next call to make, over every organisation. Whoever has the fewest under way goes first, so an address that
-- never answers takes nobody else's turn
create function churngrid.webhook_claim(p_seconds integer, p_share integer)
returns table (webhook_id text, event_id text, org_id text, workspace_id text)
language plpgsql security definer set search_path = pg_catalog as $$
begin
  -- One at a time, so that two workers cannot both think there is room for one more
  perform pg_advisory_xact_lock(hashtextextended('churngrid:webhook-claim', 0));
  return query
    with under_way as (
      select c.org_id, c.webhook_id, count(*) as n from churngrid.webhook_calls c
       where c.status = 'waiting' and c.lease_until > now() group by c.org_id, c.webhook_id
    ), by_org as (
      select u.org_id, sum(u.n) as n from under_way u group by u.org_id
    ), next as (
      -- The oldest of each webhook, so it makes no difference how many of them wait
      select c.webhook_id, c.event_id, row_number() over (
               order by coalesce(o.n, 0), coalesce(u.n, 0), c.run_at, c.event_id) as place
        from churngrid.webhooks w
        left join under_way u on u.webhook_id = w.id
        left join by_org o on o.org_id = w.org_id
        cross join lateral (
          select c.webhook_id, c.event_id, c.run_at from churngrid.webhook_calls c
           where c.webhook_id = w.id and c.status = 'waiting' and c.run_at <= now()
             and (c.lease_until is null or c.lease_until <= now())
           order by c.run_at, c.event_id limit 1
        ) c
       where w.paused_at is null and (w.hold_until is null or w.hold_until <= now())
         and coalesce(o.n, 0) < p_share
         and coalesce(u.n, 0) < case when w.hold_until is null then 2 else 1 end
    ), free as (
      -- Somebody may be pausing or removing the first of them at this moment
      select c.webhook_id, c.event_id from churngrid.webhook_calls c join next using (webhook_id, event_id)
       where c.status = 'waiting' order by next.place limit 1 for update of c skip locked
    )
    update churngrid.webhook_calls c
       set lease_until = now() + make_interval(secs => p_seconds), tries = c.tries + 1, tried_at = now()
      from free where c.webhook_id = free.webhook_id and c.event_id = free.event_id
    returning c.webhook_id, c.event_id, c.org_id, c.workspace_id;
end $$;

-- Calls are kept for a week, whatever became of them
create function churngrid.webhook_tidy() returns void
language sql security definer set search_path = pg_catalog as $$
  delete from churngrid.webhook_calls where (webhook_id, event_id) in (
    select webhook_id, event_id from churngrid.webhook_calls where created_at < now() - interval '7 days'
       for update skip locked)
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.webhook_claim(integer, integer) owner to churngrid_lookup;
alter function churngrid.webhook_tidy() owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.webhook_claim(integer, integer) from public;
revoke execute on function churngrid.webhook_tidy() from public;
grant execute on function churngrid.webhook_claim(integer, integer), churngrid.webhook_tidy() to churngrid_app;
