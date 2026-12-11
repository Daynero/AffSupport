-- Production 2026-12-10 (launch ac854273, generation b4981f2f): after seven minutes of video the
-- catalog step was refused GLOBAL_IMAGE_READINESS_UNKNOWN — the picture pool's public serving had
-- not been proven within 120 s — and the Launch stopped 'interrupted' for good: the recovery pass
-- (service_list_launch_catalog_recovery) takes up only a closed list of codes, and the pool's
-- were not in it. The person pressed Retry at 15:05 and the same generation finished in 22 s
-- from its retained videos.
--
-- Now a Launch whose catalog step meets a pool that is not ready yet waits for it:
-- service_wait_launch_generation_for_images interrupts the generation with the pool's code,
-- counts the wait (team_launch_generations.pool_waits) and makes it due again after 30 s, 60 s,
-- … up to 180 s between tries; the recovery pass takes such a generation up again by itself.
-- The resumed pass is the same executeLaunchCatalog: it restores the registered child or resumes
-- the catalog intent by its key, and the videos it already made are kept (the 15:05 retry).
-- After 20 waits (about 52 minutes) the generation stops with GLOBAL_IMAGE_POOL_UNAVAILABLE,
-- which the recovery pass does not take up, and the person is told. A Retry (attempt_no + 1)
-- starts the count again.
--
-- Codes: GLOBAL_IMAGE_READINESS_UNKNOWN (serving not proven within 120 s, or a drawn picture
-- waiting for its next probe) and GLOBAL_IMAGE_ALLOCATION_UNKNOWN (a draw that met another draw's
-- locks). An empty pool (GLOBAL_IMAGE_POOL_UNAVAILABLE) still stops at once.
--
-- Only a generation that waited through this function (pool_waits ≥ 1) is taken up: a Launch
-- stopped on these codes before this migration stays stopped (none on production 2026-12-10).
-- Forward-only; ROLLBACK.md names the reverse step.
begin;

alter table public.team_launch_generations
  add column if not exists pool_waits smallint not null default 0;

create or replace function private.reset_launch_pool_waits()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.pool_waits := 0;
  return new;
end $$;
revoke all on function private.reset_launch_pool_waits() from public, anon, authenticated, service_role;

drop trigger if exists launch_generation_retry_resets_pool_waits on public.team_launch_generations;
create trigger launch_generation_retry_resets_pool_waits
  before update of attempt_no on public.team_launch_generations
  for each row when (new.attempt_no is distinct from old.attempt_no)
  execute function private.reset_launch_pool_waits();

create or replace function public.service_wait_launch_generation_for_images(
  p_team uuid, p_generation uuid, p_actor uuid, p_owner text, p_fence text, p_code text
) returns text language plpgsql security definer set search_path = '' as $$
declare g public.team_launch_generations%rowtype; waits integer;
begin
  if p_actor is null or not private.can(p_team, 'edit', p_actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_code is null or p_code not in ('GLOBAL_IMAGE_READINESS_UNKNOWN', 'GLOBAL_IMAGE_ALLOCATION_UNKNOWN') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform 1 from public.team_launches
   where id = (select launch_id from public.team_launch_generations where id = p_generation and team_id = p_team)
   for update;
  select * into g from public.team_launch_generations where id = p_generation and team_id = p_team for update;
  if g.id is null or g.actor_id <> p_actor or g.state <> 'running' or g.lease_owner is distinct from p_owner
     or g.fence::text is distinct from p_fence or g.lease_expires_at is null or g.lease_expires_at <= clock_timestamp() then
    raise exception 'LEASE_MISMATCH' using errcode = '55000';
  end if;
  waits := g.pool_waits + 1;
  if waits > 20 then
    -- The bound: the pool has not been usable for about 52 minutes. Stop and say so.
    perform public.service_interrupt_launch_generation(p_team, p_generation, p_actor, p_owner, p_fence,
      'GLOBAL_IMAGE_POOL_UNAVAILABLE');
    return 'stopped';
  end if;
  -- The catalog intent's lease goes with the generation's, so the next pass is not refused.
  update private.catalog_generation_intents set lease_expires_at = clock_timestamp(), updated_at = clock_timestamp()
   where team_id = p_team and request_key = 'launch:' || g.id::text || ':catalog'
     and lease_expires_at > clock_timestamp() and state not in ('registered', 'canceled');
  perform public.service_interrupt_launch_generation(p_team, p_generation, p_actor, p_owner, p_fence, p_code);
  update public.team_launch_generations
     set pool_waits = waits,
         next_attempt_at = clock_timestamp() + pg_catalog.make_interval(secs => least(30 * waits, 180))
   where id = g.id;
  return 'waiting';
end $$;
revoke all on function public.service_wait_launch_generation_for_images(uuid, uuid, uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.service_wait_launch_generation_for_images(uuid, uuid, uuid, text, text, text)
  to service_role;

create function private.patch_function_1231949100(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  if pg_catalog.strpos(d, p_replace) > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231949100_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- The recovery pass takes up a generation that waits for the picture pool, within its bound.
select private.patch_function_1231949100(
  'public.service_list_launch_catalog_recovery(integer)'::regprocedure,
  $f$'LEASE_MISMATCH','UNKNOWN') or (r.config$f$,
  $r$'LEASE_MISMATCH','UNKNOWN') or (g.pool_waits between 1 and 20 and g.safe_error_code in('GLOBAL_IMAGE_READINESS_UNKNOWN','GLOBAL_IMAGE_ALLOCATION_UNKNOWN')) or (r.config$r$);

drop function private.patch_function_1231949100(regprocedure, text, text);

commit;
