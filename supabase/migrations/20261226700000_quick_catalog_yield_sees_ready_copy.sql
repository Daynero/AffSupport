-- 079 US6 / T012: a quick catalog whose videos finish copying while it runs
-- resumes at once, not on the next minute of the cron.
--
-- Beta 2026-12-02, space «R2 bc тест»: two 90 KB copies turned ready 4 s and
-- 7 s after generation started. The rows were running then, holding their
-- lease, so the copy-ready wake (20261226610000) rightly left them alone. Two
-- seconds later each row yielded and got a 15 s gate; when the gate passed,
-- nothing dispatched the worker until the per-minute cron. Ready copies, a
-- catalog up to 75 s later.
--
-- A launch has no such gap: its yield opens the gate and dispatches recovery
-- itself. A quick row now does the same, but only when a copy in its space
-- turned ready since the row was claimed, i.e. when the wake it missed would
-- have woken it. A yield for any other reason keeps the 15 s gate.
-- Wraps the settle of 20261226660000 (which hands the creation lease back)
-- without restating it.

alter function public.service_settle_quick_catalog_row(uuid, integer, uuid, text, boolean, boolean, boolean)
  set schema private;
alter function private.service_settle_quick_catalog_row(uuid, integer, uuid, text, boolean, boolean, boolean)
  rename to quick_catalog_settle_before_copy_wake;
revoke all on function
  private.quick_catalog_settle_before_copy_wake(uuid, integer, uuid, text, boolean, boolean, boolean)
  from public, anon, authenticated, service_role;

create function public.service_settle_quick_catalog_row(
  p_attempt uuid, p_ordinal integer, p_owner uuid, p_code text, p_retry boolean,
  p_yield boolean default false, p_release_intent boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed_at timestamptz;
  team uuid;
  settled boolean;
begin
  -- The claim stamps updated_at; nothing else touches a leased row.
  select r.updated_at, r.team_id into claimed_at, team
    from private.quick_catalog_rows r
   where r.attempt_id = p_attempt and r.ordinal = p_ordinal;

  settled := private.quick_catalog_settle_before_copy_wake(
    p_attempt, p_ordinal, p_owner, p_code, p_retry, p_yield, p_release_intent);

  if settled and coalesce(p_yield, false) and exists (
    select 1 from private.catalog_video_r2_copies c
     where c.team_id = team and c.state = 'ready' and c.ready_at >= claimed_at
  ) then
    update private.quick_catalog_rows
       set next_attempt_at = clock_timestamp()
     where attempt_id = p_attempt and ordinal = p_ordinal and state = 'pending';
    -- Never let a wake fail the settle that asked for it.
    begin
      perform private.invoke_catalog_updater_worker();
    exception when others then null;
    end;
  end if;
  return settled;
end
$$;

revoke all on function public.service_settle_quick_catalog_row(uuid, integer, uuid, text, boolean, boolean, boolean)
  from public, anon, authenticated;
grant execute on function public.service_settle_quick_catalog_row(uuid, integer, uuid, text, boolean, boolean, boolean)
  to service_role;
