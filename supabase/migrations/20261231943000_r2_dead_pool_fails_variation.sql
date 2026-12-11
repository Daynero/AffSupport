-- Beta click-test 2026-12-10 (R2 space): the re-stitch pool held only pictures the member's computer
-- had refused (a broken JPEG: RESTITCH_SCREEN_UNSUPPORTED, kept in TeamScreens/index.json). Every
-- claim of a round's variation drew around them, found nothing and held the variation for an hour
-- without spending an attempt (`service_defer_space_catalog_variant_job`), so
-- `private.catalog_r2_round_set_failed` (attempt 3) never saw it. The manager said «Перезашиваємо
-- відео · 0 з 2» for the round's half hour; the round then ended «partial» with no reason and its
-- set was cancelled, its variations still holding their hour-long leases.
--
-- What changes:
--
-- 1. `private.space_catalog_variants.failure_code`: why a variation failed without a run of its own.
-- 2. `public.service_fail_space_catalog_variant_job(actor, job, lease hash, code)`: space-storage
--    calls it when the variation's pool has no picture this computer can read. Under the live
--    lease, a variation with no run working (or a run handed out again that never started, which is
--    failed with the same code) is out of attempts at once: attempt 3, the code kept, the lease
--    released. Only RESTITCH_SCREEN_UNSUPPORTED is taken; a passing trouble (the network, R2, an
--    empty pool) is still held as before.
-- 3. `private.close_catalog_r2_round_sets()` takes a failed variation's own code before an earlier
--    run's (anchored fragment, marker `20261231943000`): the round ends «failed» with
--    RESTITCH_SCREEN_UNSUPPORTED at the next tick, not «partial» after half an hour.
-- 4. A set that is cancelled releases the leases of its variations that have no run working
--    (trigger `space_catalog_variant_sets_canceled_releases`); a variation with a live run keeps its
--    lease, so the agent's heartbeat is still the one told to stop. Leases already held by
--    cancelled sets are released on apply.
-- 5. `public.restitch_pool_refused(team, scope, slot, refused)`: how many pictures a pool has and how
--    many of them are in a computer's refusal list (material id and checksum), for the settings
--    panel's warning. Reads only.
--
-- Additive: one nullable column, three functions, one trigger, one anchored replacement that fails
-- loudly when its anchor moved. Applying it twice changes nothing. Forward-only; ROLLBACK.md names
-- the reverse steps.
begin;

-- 1. The reason a variation failed without a run ----------------------------------------------
alter table private.space_catalog_variants
  add column if not exists failure_code text;
do $check$
begin
  if not exists (select 1 from pg_catalog.pg_constraint
                 where conname = 'space_catalog_variants_failure_code_check') then
    alter table private.space_catalog_variants
      add constraint space_catalog_variants_failure_code_check
      check (failure_code is null or failure_code ~ '^[A-Z_]{2,64}$');
  end if;
end $check$;

-- 2. space-storage fails a variation whose pool it cannot read -----------------------------------
create or replace function public.service_fail_space_catalog_variant_job(
  p_actor uuid, p_job uuid, p_lease_hash bytea, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v private.space_catalog_variants%rowtype;
  v_state text;
begin
  if p_code is null or p_code not in ('RESTITCH_SCREEN_UNSUPPORTED') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  v := private.space_catalog_variant_job(p_actor, p_job, p_lease_hash);
  if v.set_id is null or v.lease_expires_at <= clock_timestamp() then
    return jsonb_build_object('failed', false);
  end if;
  v_state := private.space_catalog_variant_state(v);
  if v_state = 'working' then
    -- Only a run handed out again by this claim that never started (20261226830000): judged as it
    -- was before the hand-out counted, as the defer does.
    if v.unstarted_handouts < 1 then
      return jsonb_build_object('failed', false);
    end if;
    v.unstarted_handouts := v.unstarted_handouts - 1;
    if not private.space_catalog_variant_rehand(v) then
      return jsonb_build_object('failed', false);
    end if;
    perform public.service_transition_team_operation(
      v.operation_id, 'failed', 'failed', 100, null, p_code, true);
  elsif v_state <> 'pending' then
    return jsonb_build_object('failed', false);
  end if;
  update private.space_catalog_variants
     set attempt = 3, failure_code = p_code,
         unstarted_handouts = v.unstarted_handouts,
         job_id = null, lease_hash = null, lease_expires_at = null,
         updated_at = clock_timestamp()
   where set_id = v.set_id and ordinal = v.ordinal;
  return jsonb_build_object('failed', true);
end;
$$;
revoke all on function public.service_fail_space_catalog_variant_job(uuid, uuid, bytea, text)
  from public, anon, authenticated, service_role;
grant execute on function public.service_fail_space_catalog_variant_job(uuid, uuid, bytea, text)
  to service_role;

-- 3. A round ends with the variation's own reason -----------------------------------------------
do $close$
declare
  d text;
  find text := $find$        select o.error_code into code
          from private.space_catalog_variants as variant
          join public.team_operations as o on o.id = variant.operation_id
         where variant.set_id = dead.id and private.space_catalog_variant_state(variant) = 'failed'
         order by o.updated_at desc nulls last
         limit 1;$find$;
  n integer;
begin
  d := pg_catalog.pg_get_functiondef('private.close_catalog_r2_round_sets()'::regprocedure);
  if pg_catalog.strpos(d, '20261231943000') > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, find, ''))) / pg_catalog.length(find);
  if n <> 1 then raise exception 'PATCH_1231943_ANCHOR close_catalog_r2_round_sets (found % times)', n; end if;
  execute pg_catalog.replace(d, find, $repl$        -- 20261231943000: a variation failed without a run (its pool held no picture the computer
        -- could read) carries its own code, the reason before any earlier run's.
        select coalesce(variant.failure_code, o.error_code) into code
          from private.space_catalog_variants as variant
          left join public.team_operations as o on o.id = variant.operation_id
         where variant.set_id = dead.id and private.space_catalog_variant_state(variant) = 'failed'
         order by variant.failure_code is not null desc, o.updated_at desc nulls last
         limit 1;$repl$);
end $close$;

-- 4. A cancelled set holds no lease nobody works under -------------------------------------------
create or replace function private.space_catalog_variant_set_canceled_releases()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update private.space_catalog_variants as v
     set job_id = null, lease_hash = null, lease_expires_at = null, updated_at = clock_timestamp()
   where v.set_id = new.id and v.job_id is not null
     and not exists (select 1 from public.team_operations as o
                     where o.id = v.operation_id and o.state in ('pending', 'running'));
  return null;
end;
$$;
revoke all on function private.space_catalog_variant_set_canceled_releases()
  from public, anon, authenticated, service_role;
drop trigger if exists space_catalog_variant_sets_canceled_releases on private.space_catalog_variant_sets;
create trigger space_catalog_variant_sets_canceled_releases
  after update of state on private.space_catalog_variant_sets
  for each row when (new.state = 'canceled' and old.state is distinct from 'canceled')
  execute function private.space_catalog_variant_set_canceled_releases();

update private.space_catalog_variants as v
   set job_id = null, lease_hash = null, lease_expires_at = null, updated_at = clock_timestamp()
  from private.space_catalog_variant_sets as s
 where s.id = v.set_id and s.state = 'canceled' and v.job_id is not null
   and not exists (select 1 from public.team_operations as o
                   where o.id = v.operation_id and o.state in ('pending', 'running'));

-- 5. How much of a pool a computer refused ---------------------------------------------------------
create or replace function public.restitch_pool_refused(
  p_team uuid, p_scope text, p_slot text, p_refused jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_images integer;
  v_refused integer;
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'RESTITCH_FORBIDDEN' using errcode = '42501';
  end if;
  if p_scope is null or p_scope not in ('owner', 'self') or p_slot is null or p_slot not in ('start', 'end')
     or p_refused is null or jsonb_typeof(p_refused) <> 'array' or jsonb_array_length(p_refused) > 1024 then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  -- The pool the draw takes from (the first 500 pictures, as private.draw_restitch_screens_for).
  select count(*)::integer,
         (count(*) filter (where exists (
            select 1 from jsonb_array_elements(p_refused) as item
            where jsonb_typeof(item) = 'object'
              and item ->> 'materialId' = pool.material_id::text
              and lower(item ->> 'checksum') = lower(pool.checksum))))::integer
    into v_images, v_refused
  from (select * from private.restitch_pool_images(
          p_team, case when p_scope = 'self' then auth.uid() else null end, p_slot) limit 500) as pool;
  return jsonb_build_object('images', v_images, 'refused', v_refused);
end;
$$;
revoke all on function public.restitch_pool_refused(uuid, text, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.restitch_pool_refused(uuid, text, text, jsonb) to authenticated;

commit;
