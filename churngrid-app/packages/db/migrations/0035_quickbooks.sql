-- QuickBooks Online as a source, in the same way as the accounting system before it (FR-139)
alter table churngrid.approval_trips
  drop constraint approval_trips_kind_check,
  add constraint approval_trips_kind_check check (kind in ('xero', 'quickbooks'));
alter table churngrid.connections
  drop constraint connections_kind_check,
  add constraint connections_kind_check check (kind in ('postgres', 'mysql', 'sqlserver', 's3', 'hubspot', 'xero', 'quickbooks')),
  drop constraint connections_port_check,
  add constraint connections_port_check
    check (port between 1024 and 65535 or (kind in ('s3', 'hubspot', 'xero', 'quickbooks') and port = 443));
alter table churngrid.sources
  drop constraint sources_kind_check,
  add constraint sources_kind_check
    check (kind in ('file', 'postgres', 'mysql', 'sqlserver', 's3', 'hubspot', 'xero', 'quickbooks'));
