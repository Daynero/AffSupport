-- 079 US6: a catalog whose new video is being copied to R2 becomes ready as
-- soon as the copy is, not on the next minute of the cron.
--
-- Beta 2026-11-29..12-02: a 3 MB copy took 3 s of work, yet the launch or
-- quick catalog waiting on it resumed only when
-- * its own retry gate passed (15 s for a launch, 12 s x claims for a quick
--   row), and then
-- * the per-minute catalog-updater cron next fired, because quick catalog
--   rows were never part of the "is recovery due" check that lets an earlier
--   wake dispatch the worker.
--
-- Now a copy turning ready opens the retry gate of what waits in that space
-- and wakes the recovery worker at once, and due quick rows count as due
-- recovery. Waking early is harmless: a waiter whose copies are not all
-- ready yet simply waits again.

alter function private.launch_catalog_recovery_due()
  rename to launch_catalog_recovery_due_before_quick_wake;

create function private.launch_catalog_recovery_due()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.launch_catalog_recovery_due_before_quick_wake()
    or exists (
      select 1 from private.quick_catalog_rows r
       where r.state in ('pending', 'running')
         and r.next_attempt_at <= clock_timestamp()
         and (r.lease_until is null or r.lease_until <= clock_timestamp())
    )
$$;

create function private.catalog_video_r2_ready_wakes_waiters()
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
       and (lease_expires_at is null or lease_expires_at <= clock_timestamp());
  exception when others then null;
  end;
  begin
    update private.quick_catalog_rows
       set next_attempt_at = clock_timestamp()
     where team_id = new.team_id
       and state in ('pending', 'running')
       and next_attempt_at > clock_timestamp()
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

create trigger catalog_video_r2_ready_wakes_waiters
  after update of state on private.catalog_video_r2_copies
  for each row
  when (new.state = 'ready' and old.state is distinct from 'ready')
  execute function private.catalog_video_r2_ready_wakes_waiters();

revoke all on function
  private.launch_catalog_recovery_due(),
  private.launch_catalog_recovery_due_before_quick_wake(),
  private.catalog_video_r2_ready_wakes_waiters()
  from public, anon, authenticated, service_role;
