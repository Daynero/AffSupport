-- A copy turning ready no longer loses its Launch wake to the route's 2 s throttle
-- (perf/catalog-many, 2026-12-08; perf-bench pair a4b7da5c / 397b83cd, launch ab4).
--
-- Copy 6c1bcf6e turned ready at 05:58:11.289, 1.6 s after the Launch route was woken for the
-- launch's previous copy. That pass (drive-ops 05:58:09.66) found one copy still copying and
-- parked the generation accepted for 15 s. The ready trigger (20261230360000) made it due again,
-- but the 2 s throttle (20261230300000) dropped the wake, and nothing wakes the route when the
-- window ends: the next pass came from the 10 s safety net at 05:58:24.26. That is 13.1 s idle
-- in a 92.6 s launch. Faster passes make the 2 s window easier to hit.
--
-- Now a Launch wake is held back only while another one is on its way: from that wake until the
-- pass it starts begins, and for at most 10 s (a wake lost on the way; the safety net's own
-- bound). Every /launches/recover pass begins with service_settle_launch_authority_losses,
-- before it lists the queue, so that function now marks the start. Holding back is safe: the
-- pass on its way lists the queue after this transaction commits. The decision is taken under
-- the share lock of the route's row, and a pass that marks its start holds that row. So the
-- caller waits for the pass's mark and then wakes, or the pass waits for the caller's commit
-- and then sees it.
--
-- Also:
-- - a wake for a Launch just accepted (p_accepted) still skips the throttle, and now records
--   itself, so the ready copies behind it do not send their own;
-- - a pass's own fan-out and hand-off wakes (drive-ops) follow the same rule. The pass that asks
--   has already begun, so the wake that started it does not hold them back (before, the 2 s
--   window often did). The fan-out cap of six running generations stays;
-- - the copy trigger no longer reads the 2 s window itself. service_wake_launch_recovery reads
--   the wake on its way before it lists anything, so a batch of copies lists once.
--
-- Rollback: ROLLBACK.md.
begin;

alter table private.recovery_route_wakes add column pass_started_at timestamptz;
comment on column private.recovery_route_wakes.pass_started_at is
  'Route launch: when a recovery pass last began after a wake (service_settle_launch_authority_losses). A later wake, under 10 s old, is still on its way.';

create or replace function public.service_wake_launch_recovery(
  p_fan_out boolean default false,
  p_accepted boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- A wake on its way: the pass it starts lists the queue after this transaction commits. The
  -- plain read keeps a crowd off the row; the share lock confirms it (a pass marking its start
  -- holds the row: wait for its mark, then wake).
  if not coalesce(p_accepted, false) then
    perform 1 from private.recovery_route_wakes w
     where w.route = 'launch'
       and w.woken_at > pg_catalog.clock_timestamp() - interval '10 seconds'
       and w.woken_at > coalesce(w.pass_started_at, '-infinity'::timestamptz);
    if found then
      perform 1 from private.recovery_route_wakes w
       where w.route = 'launch'
         and w.woken_at > pg_catalog.clock_timestamp() - interval '10 seconds'
         and w.woken_at > coalesce(w.pass_started_at, '-infinity'::timestamptz)
         for share;
      if found then
        return false;
      end if;
    end if;
  end if;
  if pg_catalog.jsonb_array_length(public.service_list_launch_catalog_recovery(1)) = 0 then
    return false;
  end if;
  if coalesce(p_fan_out, false) and (
    select pg_catalog.count(*) from public.team_launch_generations g
     where g.state = 'running' and g.lease_expires_at > pg_catalog.clock_timestamp()
  ) >= 6 then
    return false;
  end if;
  -- Stamped at the update, not the statement (a caller queued behind the row lock would write a
  -- time already past); a caller queued behind another one's wake finds it on its way and stops.
  insert into private.recovery_route_wakes as w (route, woken_at)
  values ('launch', pg_catalog.clock_timestamp())
  on conflict (route) do update set woken_at = pg_catalog.clock_timestamp()
   where coalesce(p_accepted, false)
      or w.woken_at <= pg_catalog.clock_timestamp() - interval '10 seconds'
      or w.woken_at <= coalesce(w.pass_started_at, '-infinity'::timestamptz);
  if not found then
    return false;
  end if;
  perform private.wake_launch_recovery();
  return true;
end;
$$;
revoke all on function public.service_wake_launch_recovery(boolean, boolean) from public, anon, authenticated;
grant execute on function public.service_wake_launch_recovery(boolean, boolean) to service_role;

-- 20261201175000's body, with the mark of the pass's start first.
create or replace function public.service_settle_launch_authority_losses(p_limit integer default 3) returns integer
language plpgsql security definer set search_path='' as $$
declare candidate record;l public.team_launches%rowtype;g public.team_launch_generations%rowtype;code text;n integer:=0;
begin
 if p_limit is null or p_limit not between 1 and 10 then raise exception 'INVALID_INPUT' using errcode='22023';end if;
 -- 20261230390000: every /launches/recover pass begins here, before it lists the queue; the
 -- Launch wake on its way (service_wake_launch_recovery) has arrived.
 update private.recovery_route_wakes set pass_started_at=clock_timestamp()
  where route='launch' and woken_at>coalesce(pass_started_at,'-infinity'::timestamptz);
 for candidate in select x.id,x.launch_id from public.team_launch_generations x
  where x.state in('accepted','running','waiting_dependency','interrupted')
   and (x.lease_expires_at is null or x.lease_expires_at<=clock_timestamp())
   and not private.can(x.team_id,'edit',x.actor_id)
  order by x.updated_at,x.id limit p_limit
 loop
  select * into l from public.team_launches where id=candidate.launch_id for update skip locked;
  if not found then continue;end if;
  select * into g from public.team_launch_generations where id=candidate.id for update skip locked;
  if not found or g.state not in('accepted','running','waiting_dependency','interrupted')
   or g.lease_expires_at>clock_timestamp() or private.can(g.team_id,'edit',g.actor_id) then continue;end if;
  code:=case when not private.team_workspace_allowed(g.team_id) then 'SPACE_BLOCKED' else 'PERMISSION_DENIED' end;
  update public.team_launch_generations set state='failed',safe_error_code=code,retryable=false,
   state_version=state_version+1,lease_owner=null,lease_expires_at=null,next_attempt_at=null,updated_at=clock_timestamp() where id=g.id returning * into g;
  insert into public.team_launch_generation_steps(team_id,generation_id,stage,stable_step_key,state,fence,safe_error_code)
   values(g.team_id,g.id,g.stage,'authority:'||g.state_version::text,'failed',g.fence,code);
  perform private.launch_signal(g.team_id,l.id,l.aggregate_version);n:=n+1;
 end loop;
 return n;
end $$;
revoke all on function public.service_settle_launch_authority_losses(integer) from public,anon,authenticated;
grant execute on function public.service_settle_launch_authority_losses(integer) to service_role;

-- 20261230360000's body without its own 2 s read: service_wake_launch_recovery decides.
create or replace function private.catalog_video_r2_ready_wakes_waiters()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  opened_launches integer := 0;
begin
  begin
    update public.team_launch_generations
       set next_attempt_at = pg_catalog.clock_timestamp()
     where team_id = new.team_id
       and state in ('accepted', 'running')
       and next_attempt_at > pg_catalog.clock_timestamp()
       and next_attempt_at <= pg_catalog.clock_timestamp() + interval '15 seconds'
       and (lease_expires_at is null or lease_expires_at <= pg_catalog.clock_timestamp());
    get diagnostics opened_launches = row_count;
  exception when others then
    raise warning 'catalog_video_r2_ready_wakes_waiters launches: % %', sqlstate, sqlerrm;
  end;
  begin
    update private.quick_catalog_rows
       set next_attempt_at = pg_catalog.clock_timestamp()
     where team_id = new.team_id
       and state in ('pending', 'running')
       and next_attempt_at > pg_catalog.clock_timestamp()
       and next_attempt_at <= pg_catalog.clock_timestamp() + interval '15 seconds'
       and (lease_until is null or lease_until <= pg_catalog.clock_timestamp());
  exception when others then
    raise warning 'catalog_video_r2_ready_wakes_waiters quick rows: % %', sqlstate, sqlerrm;
  end;

  begin
    if exists (
      select 1 from private.quick_catalog_rows r
       where r.team_id = new.team_id
         and r.state in ('pending', 'running')
         and r.next_attempt_at <= pg_catalog.clock_timestamp()
         and (r.lease_until is null or r.lease_until <= pg_catalog.clock_timestamp())
    ) then
      perform public.service_wake_quick_catalogs(p_fan_out => true, p_invocations => 1);
    end if;
    if opened_launches > 0
       or exists (
         select 1 from public.team_launch_generations g
          where g.team_id = new.team_id
            and g.state in ('accepted', 'running')
            and g.next_attempt_at <= pg_catalog.clock_timestamp()
            and g.next_attempt_at > pg_catalog.clock_timestamp() - interval '10 minutes'
            and (g.lease_expires_at is null or g.lease_expires_at <= pg_catalog.clock_timestamp())
       ) then
      perform public.service_wake_launch_recovery();
    end if;
    if exists (
      select 1 from public.team_catalog_updater_items i
       where i.team_id = new.team_id
         and i.round_due_at is not null
         and (i.lease_expires_at is null or i.lease_expires_at <= pg_catalog.clock_timestamp())
    ) then
      perform private.invoke_catalog_updater_worker();
    end if;
  exception when others then
    raise warning 'catalog_video_r2_ready_wakes_waiters wake: % %', sqlstate, sqlerrm;
  end;
  return null;
end
$$;
revoke all on function private.catalog_video_r2_ready_wakes_waiters() from public, anon, authenticated;

commit;
