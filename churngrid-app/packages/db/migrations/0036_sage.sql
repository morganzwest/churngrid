-- Sage Accounting as a source, in the same way as those before it (FR-139)
alter table churngrid.approval_trips
  drop constraint approval_trips_kind_check,
  add constraint approval_trips_kind_check check (kind in ('xero', 'quickbooks', 'sage'));
alter table churngrid.connections
  drop constraint connections_kind_check,
  add constraint connections_kind_check check (kind in ('postgres', 'mysql', 'sqlserver', 's3', 'hubspot', 'xero', 'quickbooks', 'sage')),
  drop constraint connections_port_check,
  add constraint connections_port_check
    check (port between 1024 and 65535 or (kind in ('s3', 'hubspot', 'xero', 'quickbooks', 'sage') and port = 443));
alter table churngrid.sources
  drop constraint sources_kind_check,
  add constraint sources_kind_check
    check (kind in ('file', 'postgres', 'mysql', 'sqlserver', 's3', 'hubspot', 'xero', 'quickbooks', 'sage'));
