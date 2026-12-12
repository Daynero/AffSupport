-- 079 US6, follow-up to 20261226610000: wake only what waits for a copy.
--
-- A launch or quick catalog row that is waiting for its video copy re-checks
-- 15 s later (service_wait_launch_space_video_copies, the quick row yield).
-- A row backing off after an error waits longer, and waking it early would
-- spend its claims faster than its backoff intends. So the wake now opens
-- only gates that close within those 15 s.

create or replace function private.catalog_video_r2_ready_wakes_waiters()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Never let a wake fail the copy that triggered it.
  begin
    update public.team_launch_generations
       set next_attempt_at = clock_timestamp()
     where team_id = new.team_id
       and state = 'running'
       and next_attempt_at > clock_timestamp()
       and next_attempt_at <= clock_timestamp() + interval '15 seconds'
       and (lease_expires_at is null or lease_expires_at <= clock_timestamp());
  exception when others then null;
  end;
  begin
    update private.quick_catalog_rows
       set next_attempt_at = clock_timestamp()
     where team_id = new.team_id
       and state in ('pending', 'running')
       and next_attempt_at > clock_timestamp()
       and next_attempt_at <= clock_timestamp() + interval '15 seconds'
       and (lease_until is null or lease_until <= clock_timestamp());
  exception when others then null;
  end;
  begin
    perform private.invoke_catalog_updater_worker();
  exception when others then null;
  end;
  return null;
end
$$;
