-- The address of a webhook is often a secret of its own, so it is sealed like the secret that signs its calls (SEC-10).
-- Only the application has the keys. Its worker seals the ones that are here already as soon as it starts.
alter table churngrid.webhooks
  alter column url drop not null,
  add column address text references churngrid.sealed_values (id) deferrable initially deferred,
  add constraint webhooks_one_address check (num_nonnulls(url, address) = 1);
grant update (url, address) on churngrid.webhooks to churngrid_app;

grant select (workspace_id, url) on churngrid.webhooks to churngrid_lookup;
create function churngrid.webhooks_not_sealed() returns table (org_id text, workspace_id text, id text)
language sql stable security definer set search_path = pg_catalog as $$
  select w.org_id, w.workspace_id, w.id from churngrid.webhooks w where w.url is not null order by w.id
$$;
grant create on schema churngrid to churngrid_lookup;
alter function churngrid.webhooks_not_sealed() owner to churngrid_lookup;
revoke create on schema churngrid from churngrid_lookup;
revoke execute on function churngrid.webhooks_not_sealed() from public;
grant execute on function churngrid.webhooks_not_sealed() to churngrid_app;
