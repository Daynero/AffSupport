-- catalog-flow 2.2 (2026-12-11): a quick catalog the server stopped for a silent computer and
-- whose creation then finished is shown as made, not as failed.
--
-- 20261231939600 ends the ROW of a quick catalog after thirty minutes of silence (failed,
-- AGENT_REQUIRED) and deliberately keeps its creation and its videos for «Повторити». When the
-- computer wakes it finishes them: the video set turns ready, the creation registers the catalog.
-- Nothing told the row. Beta 2026-12-10: the row stood «Не вдалося — комп'ютер не відповідає»
-- for a catalog that was in the manager, and offered no retry (the retry needs an open creation:
-- it answers WRONG_STATE for a registered one). The owner's reading of such a row is «it failed,
-- make it again», and making it again is a second catalog.
--
-- A late registration stays allowed (the creation was kept for exactly this), and the row now
-- follows it, as a worker's own settle would have: private.settle_late_registered_quick_rows
-- ends a row that was stopped for silence (a no_computer closure, not canceled) `ready` with the
-- catalog its creation registered. A creation the server released for good is `canceled`, and a
-- canceled creation cannot register (service_checkpoint_catalog_intent), so no row is ever
-- ready for a catalog the server cleaned up.
--
-- * the creation's registration calls it from a trigger, in its own transaction step and
--   never failing it; it only takes a row nobody holds (skip locked), so it cannot wait on
--   «Повторити» or on a worker, whichever order they lock in;
-- * a job every two minutes takes what the trigger skipped, and what was already stuck.
--
-- Additive and idempotent: one function, one trigger, one job; the run at the end repairs rows
-- that are stuck now. Rollback: ROLLBACK.md.
begin;

create or replace function private.settle_late_registered_quick_rows(p_intent uuid default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_done integer;
begin
  with due as (
    select r.attempt_id, r.ordinal, c.material_id
    from private.quick_catalog_rows r
    join private.quick_catalog_attempts a on a.id = r.attempt_id and a.team_id = r.team_id
    join private.catalog_generation_intents i
      on i.team_id = r.team_id and i.actor_id = a.actor_id and i.request_key = 'product-catalog:' || r.child_key
    join private.creation_closures x on x.intent_id = i.id and x.origin = 'quick' and x.reason = 'no_computer'
    join public.team_product_catalogs c on c.team_id = i.team_id
      and c.material_id = case
        when i.result#>>'{catalog,materialId}' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (i.result#>>'{catalog,materialId}')::uuid
      end
    where r.state = 'failed' and r.error_code = 'AGENT_REQUIRED' and r.catalog_id is null
      and r.canceled_at is null and a.canceled_at is null
      and i.state = 'registered'
      and (p_intent is null or i.id = p_intent)
    order by r.updated_at
    limit 100
    for update of r skip locked
  )
  update private.quick_catalog_rows r
     set state = 'ready', catalog_id = due.material_id, error_code = null,
         lease_owner = null, lease_until = null, updated_at = clock_timestamp()
    from due
   where r.attempt_id = due.attempt_id and r.ordinal = due.ordinal;
  get diagnostics v_done = row_count;
  return v_done;
end;
$$;
revoke all on function private.settle_late_registered_quick_rows(uuid) from public, anon, authenticated, service_role;

create or replace function private.catalog_registered_settles_stopped_quick_row()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.request_key ~ '^product-catalog:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    -- Never let the row's bookkeeping fail the registration; the job takes it up.
    begin
      perform private.settle_late_registered_quick_rows(new.id);
    exception when others then
      raise warning 'catalog_registered_settles_stopped_quick_row: % %', sqlstate, sqlerrm;
    end;
  end if;
  return null;
end;
$$;
revoke all on function private.catalog_registered_settles_stopped_quick_row() from public, anon, authenticated, service_role;

drop trigger if exists catalog_registered_settles_stopped_quick_row on private.catalog_generation_intents;
create trigger catalog_registered_settles_stopped_quick_row
  after update of state on private.catalog_generation_intents
  for each row
  when (new.state = 'registered' and old.state is distinct from 'registered')
  execute function private.catalog_registered_settles_stopped_quick_row();

do $cron$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'soty-quick-late-registered') then
      perform cron.unschedule('soty-quick-late-registered');
    end if;
    perform cron.schedule('soty-quick-late-registered', '*/2 * * * *',
      $job$select private.settle_late_registered_quick_rows()$job$);
  end if;
end $cron$;

-- Rows stopped before this and finished since.
select private.settle_late_registered_quick_rows();

commit;
