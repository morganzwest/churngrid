-- HubSpot as a source (T8.4). What opens the account is the workspace's connection to it, and is kept there
alter table churngrid.connections
  drop constraint connections_kind_check,
  add constraint connections_kind_check check (kind in ('postgres', 'mysql', 'sqlserver', 's3', 'hubspot')),
  drop constraint connections_port_check,
  add constraint connections_port_check
    check (port between 1024 and 65535 or (kind in ('s3', 'hubspot') and port = 443)),
  drop constraint connections_credential_check,
  add constraint connections_credential_check check (
    case kind when 'hubspot' then credential is null when 's3' then credential is not null or username like 'arn:%'
    else credential is not null end
  );
alter table churngrid.sources drop constraint sources_kind_check;
alter table churngrid.sources add constraint sources_kind_check
  check (kind in ('file', 'postgres', 'mysql', 'sqlserver', 's3', 'hubspot'));
