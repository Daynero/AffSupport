-- R2: the last re-stitched variation of a creation wakes whoever waits for it (perf/catalog-many,
-- 2026-12-07).
--
-- In an R2 space a creation's variations are `private.space_catalog_variants`; one becomes
-- registered when its output is finalized (`private.space_catalog_variant_finalized` sets
-- `output_material_id`). Nothing woke anyone then. The Drive sets have their triggers
-- (catalog_ready_set_wakes_creation, …_launch, 20261226920000); the R2 ones had none:
-- - a quick catalog row waiting for its variations sat out its 15 s park, then waited for a drain
--   that was still asking or for the per-minute cron;
-- - a Launch catalog parked by service_wait_launch_catalog_video waited the same way;
-- - a creation finished by service_list_space_catalog_completions waited for the cron.
--
-- 1. When a variation is registered and every set of its creation (one per video) is ready,
--    the waiter is due now and its route is woken: the quick drain for a quick row
--    (private.wake_quick_catalog_drain, 20261230310000), the recovery route otherwise
--    (private.wake_launch_recovery, the dispatch every other hand-off uses):
--    - a quick catalog row (the creation's key is `product-catalog:<row child_key>`);
--    - a Launch generation (`launch:<generation>:catalog`);
--    - any other `product-catalog:` creation, through its intent's retry gate.
--    A quick row's own creation is not woken through the intent as well: the row's pass would
--    then race the completions pass for the same creation and, losing, park another 15 s.
--    Variations are finished one at a time, so the wakes come as fast as the agent works, never
--    in a burst. A failed wake never fails the finalize that set it off.
-- 2. A quick row whose creation was registered by another pass (the completions pass, or a
--    cron pass) is due now and woken, instead of reading «ready» on its next 15 s turn.
-- 3. A quick row that yields after one of its variations was registered during its pass is due
--    again at once, as one whose R2 copy turned ready during its pass already is (20261227500000):
--    the wake in 1. skipped it while it held its lease.
--
-- Additive: two triggers and their functions; 3. patches the settle in place and refuses to
-- apply if its seam moved. Rollback: ROLLBACK.md.
begin;

create function private.wake_space_variant_waiters(p_set uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  variant_set private.space_catalog_variant_sets%rowtype;
  intent private.catalog_generation_intents%rowtype;
  woke integer := 0;
  quick_woke integer := 0;
  changed integer;
  quick_row boolean;
begin
  select * into variant_set from private.space_catalog_variant_sets where id = p_set;
  if variant_set.id is null or variant_set.catalog_intent_id is null then
    return 0;
  end if;
  -- Every video of the creation: the catalog waits for all of them.
  if exists (
    select 1 from private.space_catalog_variant_sets other
     where other.catalog_intent_id = variant_set.catalog_intent_id
       and other.state <> 'canceled'
       and coalesce(private.space_catalog_variant_progress(other.id) ->> 'state', '') <> 'ready'
  ) then
    return 0;
  end if;
  select * into intent from private.catalog_generation_intents
   where id = variant_set.catalog_intent_id;
  if intent.id is null or intent.state in ('registered', 'canceled') then
    return 0;
  end if;

  if intent.request_key ~ '^product-catalog:[0-9a-f-]{36}$' then
    quick_row := exists (
      select 1 from private.quick_catalog_rows r
       where r.child_key = pg_catalog.substr(intent.request_key, 17)::uuid
    );
    if quick_row then
      update private.quick_catalog_rows r
         set next_attempt_at = pg_catalog.clock_timestamp()
       where r.child_key = pg_catalog.substr(intent.request_key, 17)::uuid
         and r.team_id = intent.team_id
         and r.state = 'pending' and r.canceled_at is null
         and r.next_attempt_at > pg_catalog.clock_timestamp()
         and (r.lease_until is null or r.lease_until <= pg_catalog.clock_timestamp());
      get diagnostics changed = row_count;
      quick_woke := quick_woke + changed;
    else
      update private.catalog_generation_intents i
         set next_attempt_at = pg_catalog.clock_timestamp(), updated_at = pg_catalog.clock_timestamp()
       where i.id = intent.id
         and i.state in ('interrupted', 'create_started', 'created', 'finalized')
         and (i.lease_expires_at is null or i.lease_expires_at <= pg_catalog.clock_timestamp())
         and i.next_attempt_at > pg_catalog.clock_timestamp();
      get diagnostics changed = row_count;
      woke := woke + changed;
      -- Already due (no gate, or a gate behind it): it only needs the route running.
      if changed = 0 and intent.state in ('interrupted', 'create_started', 'created', 'finalized')
         and (intent.lease_expires_at is null or intent.lease_expires_at <= pg_catalog.clock_timestamp())
         and coalesce(intent.next_attempt_at, '-infinity') <= pg_catalog.clock_timestamp() then
        woke := woke + 1;
      end if;
    end if;
  elsif intent.request_key ~ '^launch:[0-9a-f-]{36}:catalog$' then
    update public.team_launch_generations g
       set next_attempt_at = least(g.next_attempt_at, pg_catalog.clock_timestamp()),
           updated_at = pg_catalog.clock_timestamp()
     where g.id = pg_catalog.substr(intent.request_key, 8, 36)::uuid
       and g.team_id = intent.team_id
       and g.state in ('accepted', 'running', 'interrupted')
       and (g.lease_expires_at is null or g.lease_expires_at <= pg_catalog.clock_timestamp());
    get diagnostics changed = row_count;
    woke := woke + changed;
  end if;

  if quick_woke > 0 then
    perform private.wake_quick_catalog_drain();
  end if;
  if woke > 0 then
    perform private.wake_launch_recovery();
  end if;
  return woke + quick_woke;
end;
$$;
revoke all on function private.wake_space_variant_waiters(uuid)
  from public, anon, authenticated, service_role;

create function private.space_variant_registered_wakes_waiters()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform private.wake_space_variant_waiters(new.set_id);
  exception when others then
    -- The per-minute pass still finds the waiter; a wake never undoes a finished variation.
    -- Said in the log, though: a wake that always fails looks exactly like the cron's wait.
    raise warning 'space_variant_registered_wakes_waiters: % %', sqlstate, sqlerrm;
  end;
  return null;
end;
$$;
revoke all on function private.space_variant_registered_wakes_waiters()
  from public, anon, authenticated, service_role;

create trigger space_variant_registered_wakes_waiters
  after update of output_material_id on private.space_catalog_variants
  for each row
  when (new.output_material_id is not null
        and old.output_material_id is distinct from new.output_material_id)
  execute function private.space_variant_registered_wakes_waiters();

create function private.catalog_registered_wakes_quick_row()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  changed integer;
begin
  if new.request_key ~ '^product-catalog:[0-9a-f-]{36}$' then
    update private.quick_catalog_rows r
       set next_attempt_at = pg_catalog.clock_timestamp()
     where r.child_key = pg_catalog.substr(new.request_key, 17)::uuid
       and r.team_id = new.team_id
       and r.state = 'pending' and r.canceled_at is null
       and r.next_attempt_at > pg_catalog.clock_timestamp()
       and (r.lease_until is null or r.lease_until <= pg_catalog.clock_timestamp());
    get diagnostics changed = row_count;
    if changed > 0 then
      begin
        perform private.wake_quick_catalog_drain();
      exception when others then
        raise warning 'catalog_registered_wakes_quick_row: % %', sqlstate, sqlerrm;
      end;
    end if;
  end if;
  return null;
end;
$$;
revoke all on function private.catalog_registered_wakes_quick_row()
  from public, anon, authenticated, service_role;

create trigger catalog_registered_wakes_quick_row
  after update of state on private.catalog_generation_intents
  for each row
  when (new.state = 'registered' and old.state is distinct from 'registered')
  execute function private.catalog_registered_wakes_quick_row();

-- 3. The settle's yield: a variation registered during this pass counts as a copy turned ready.
do $patch$
declare
  definition text;
  seam text := $seam$         and c.ready_at >= row_record.updated_at
    );$seam$;
begin
  definition := pg_catalog.pg_get_functiondef(
    'public.service_settle_quick_catalog_row(uuid,integer,uuid,text,boolean,boolean,boolean)'::regprocedure
  );
  if (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, seam, '')))
       / pg_catalog.length(seam) <> 1 then
    raise exception 'QUICK_CATALOG_SETTLE_SEAM_CHANGED';
  end if;
  execute pg_catalog.replace(definition, seam, seam || $add$
    -- 20261230320000: or one of its re-stitched variations was registered during this pass;
    -- the wake that comes with it skipped this row while it held its lease.
    copy_turned_ready := copy_turned_ready or exists (
      select 1 from private.catalog_generation_intents i
        join private.space_catalog_variant_sets s on s.catalog_intent_id = i.id
        join private.space_catalog_variants v on v.set_id = s.id
       where i.team_id = attempt.team_id and i.actor_id = attempt.actor_id
         and i.request_key = 'product-catalog:' || row_record.child_key
         and v.output_material_id is not null
         and v.updated_at >= row_record.updated_at
    );$add$);
end
$patch$;

commit;
