-- A kick of the R2 copy worker starts one invocation for each copy waiting, up to four in flight
-- (perf/catalog-many, 2026-12-07; coordinator: «при плануванні будити min(неготових копій, 4)
-- ланцюжків»).
--
-- perf-bench on beta (joint-d2850e0e, launch with three new videos): the pass that planned the
-- three copies kicked the worker once, and each invocation claims one copy and chains one next,
-- so the copies ran one at a time: 22.8 + 22.0 + 21.6 s of work in a row plus 17.9 s of
-- hand-offs, copies 24.4 -> 101.5 s of a 104.8 s launch. In same-video-5, where different rows
-- planned the copies and kicked several times, two to four ran at once at the same ~22-24 s
-- each.
--
-- Now `service_catalog_video_r2_kick('claim')` invokes the worker
--   least(copies due and free, 4 - copies with a live lease)
-- times, at least once (as before). More than one invocation at most once in 2 s across callers
-- (route 'copy-fan-out' of private.recovery_route_wakes, 20261230300000); otherwise one, as
-- before. Every planning site in drive-ops and catalog-updater kicks through this function, so no
-- Edge Function changes. The worker's own chain kicks through it too and may start another copy
-- when one is waiting and there is room. The 4 is perf/catalog-big's claim cap
-- (20261230210000: a claim refuses a fifth copy with a live lease); until that lands this bound
-- holds it, give or take invocations started but not yet claimed. 'sweep' and the 30 s cron
-- (it calls private.invoke_catalog_video_r2_worker directly) are unchanged.
--
-- Same signature and grants. Rollback: ROLLBACK.md.
begin;

create or replace function public.service_catalog_video_r2_kick(p_route text default 'claim')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  free_copies integer := 0;
  leased integer := 0;
  chains integer := 1;
begin
  if p_route = 'claim' then
    begin
      select pg_catalog.count(*) into free_copies
        from (
          select 1 from private.catalog_video_r2_copies c
           where c.state in ('planned', 'uploading', 'verifying')
             and c.next_attempt_at <= pg_catalog.clock_timestamp()
             and (c.lease_until is null or c.lease_until <= pg_catalog.clock_timestamp())
           limit 4
        ) due;
      if free_copies > 1 then
        select pg_catalog.count(*) into leased
          from private.catalog_video_r2_copies c
         where c.state in ('planned', 'uploading', 'verifying')
           and c.lease_until > pg_catalog.clock_timestamp();
        chains := least(free_copies, 4 - leased);
      end if;
      -- Stamped at the update, not the statement; the plain read keeps a crowd off the row lock.
      if chains > 1 and exists (
        select 1 from private.recovery_route_wakes w
         where w.route = 'copy-fan-out'
           and w.woken_at > pg_catalog.clock_timestamp() - interval '2 seconds'
      ) then
        chains := 1;
      elsif chains > 1 then
        insert into private.recovery_route_wakes as w (route, woken_at)
        values ('copy-fan-out', pg_catalog.clock_timestamp())
        on conflict (route) do update set woken_at = pg_catalog.clock_timestamp()
         where w.woken_at <= pg_catalog.clock_timestamp() - interval '2 seconds';
        if not found then
          chains := 1;
        end if;
      end if;
    exception when others then
      raise warning 'service_catalog_video_r2_kick fan-out: % %', sqlstate, sqlerrm;
      chains := 1;
    end;
  end if;
  for i in 1 .. greatest(chains, 1) loop
    perform private.invoke_catalog_video_r2_worker(p_route);
  end loop;
end
$$;
revoke all on function public.service_catalog_video_r2_kick(text) from public, anon, authenticated;
grant execute on function public.service_catalog_video_r2_kick(text) to service_role;

commit;
