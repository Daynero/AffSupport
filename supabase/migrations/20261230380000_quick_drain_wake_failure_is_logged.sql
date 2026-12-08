-- A failed wake of the quick-catalog drain is said in the log (perf/catalog-many, 2026-12-07;
-- coordinator: no exception handler may swallow an error without a trace).
--
-- 20261230310000's private.wake_quick_catalog_drain() ended in `exception when others then
-- null`: a dispatch that always failed looked exactly like the per-minute pass's wait, which is
-- how a wrong route name hid in 20261230370000 until a test counted the invocations. Now the
-- failure is a warning with its SQLSTATE and text, and so is a sync URL the drain endpoint cannot
-- be derived from. The caller still never fails for it: the per-minute pass and the 10 s safety
-- net (20261230340000) take the rows up. Missing secrets (a stack without the worker) stay quiet,
-- as before.
--
-- Same signature and grants. Rollback: ROLLBACK.md.
begin;

create or replace function private.wake_quick_catalog_drain()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare endpoint text; worker_secret text; drain_endpoint text;
begin
  select private.catalog_updater_endpoint(secret.decrypted_secret) into endpoint
  from vault.decrypted_secrets as secret where secret.name = 'wishly_catalog_sync_url'
  order by secret.created_at desc limit 1;
  select secret.decrypted_secret into worker_secret
  from vault.decrypted_secrets as secret where secret.name = 'wishly_catalog_sync_secret'
  order by secret.created_at desc limit 1;
  if endpoint is null or worker_secret is null or char_length(worker_secret) < 32 then return; end if;
  drain_endpoint := regexp_replace(endpoint, '/catalog-updater$', '/drive-ops/quick-catalogs/drain');
  if drain_endpoint = endpoint then
    raise warning 'wake_quick_catalog_drain: the sync URL does not end in /catalog-updater';
    return;
  end if;
  perform net.http_post(
    url := drain_endpoint,
    headers := pg_catalog.jsonb_build_object('content-type', 'application/json', 'x-catalog-sync-secret', worker_secret),
    body := '{}'::jsonb, timeout_milliseconds := 10000
  );
exception when others then
  -- The per-minute pass takes the rows up; a failed dispatch never undoes the caller.
  raise warning 'wake_quick_catalog_drain: % %', sqlstate, sqlerrm;
end $$;
revoke all on function private.wake_quick_catalog_drain() from public, anon, authenticated, service_role;

commit;
