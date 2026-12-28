-- SQL Server beside them (T8.5)
alter table churngrid.connections drop constraint connections_kind_check;
alter table churngrid.connections add constraint connections_kind_check check (kind in ('postgres', 'mysql', 'sqlserver'));
alter table churngrid.sources drop constraint sources_kind_check;
alter table churngrid.sources add constraint sources_kind_check
  check (kind in ('file', 'postgres', 'mysql', 'sqlserver'));
