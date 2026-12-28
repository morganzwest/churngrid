-- Google Sheets and links to a CSV as sources (FR-175 to FR-177)
alter table churngrid.approval_trips
  drop constraint approval_trips_kind_check,
  add constraint approval_trips_kind_check check (kind in ('xero', 'quickbooks', 'sage', 'sheets'));
alter table churngrid.connections
  drop constraint connections_kind_check,
  add constraint connections_kind_check check (kind in
    ('postgres', 'mysql', 'sqlserver', 's3', 'hubspot', 'xero', 'quickbooks', 'sage', 'sheets', 'link')),
  drop constraint connections_port_check,
  add constraint connections_port_check check (port between 1024 and 65535
    or (kind in ('s3', 'hubspot', 'xero', 'quickbooks', 'sage', 'sheets', 'link') and port = 443)),
  -- Whose approval it is at Google, which can only end all of a person's at once
  add column account text check (length(account) between 1 and 200),
  add constraint connections_account_check check ((kind = 'sheets') = (account is not null)),
  -- What somebody corrected in the preview of a sheet or a link
  add column choices jsonb not null default '{}' check (jsonb_typeof(choices) = 'object');
grant update (choices) on churngrid.connections to churngrid_app;
alter table churngrid.sources
  drop constraint sources_kind_check,
  add constraint sources_kind_check check (kind in
    ('file', 'postgres', 'mysql', 'sqlserver', 's3', 'hubspot', 'xero', 'quickbooks', 'sage', 'sheets', 'link'));

-- An approval is of a company, or of a person at Google with all of their sheets
grant select (account) on churngrid.connections to churngrid_lookup;
grant create on schema churngrid to churngrid_lookup;
create or replace function churngrid.approval_used(p_kind text, p_company text) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select exists (select 1 from churngrid.connections c
                  where c.kind = p_kind and coalesce(c.account, c.username) = p_company)
$$;
revoke create on schema churngrid from churngrid_lookup;
