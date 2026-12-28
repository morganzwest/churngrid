-- Files in a bucket beside the databases (T8.5)
alter table churngrid.connections
  drop constraint connections_kind_check,
  add constraint connections_kind_check check (kind in ('postgres', 'mysql', 'sqlserver', 's3')),
  drop constraint connections_port_check,
  add constraint connections_port_check check (port between 1024 and 65535 or (kind = 's3' and port = 443)),
  -- The name of a role in somebody's account is longer than that of any user
  drop constraint connections_username_check,
  add constraint connections_username_check check (length(username) between 1 and 600),
  add column region text check (length(region) between 1 and 40),
  add column folder text check (length(folder) <= 500),
  add constraint connections_bucket_check check ((kind = 's3') = (region is not null and folder is not null)),
  -- A role is borrowed, so there is no secret to keep
  alter column credential drop not null,
  add constraint connections_credential_check check (credential is not null or (kind = 's3' and username like 'arn:%'));
alter table churngrid.sources drop constraint sources_kind_check;
alter table churngrid.sources add constraint sources_kind_check
  check (kind in ('file', 'postgres', 'mysql', 'sqlserver', 's3'));
