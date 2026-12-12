-- A re-stitch job that keeps failing stops after its fifth failure in a row.
--
-- `service_complete_restitch_job` (20261206149100) returns a failed job to the queue with a pause
-- of 1, 5, then 15 minutes, and there is no last try: a job that cannot succeed is handed to a
-- computer every 15 minutes for ever (20261230650000 recorded 60 claims in one night for the
-- lease-lapse variant of the same loop).
--
-- Now the fifth failure in a row parks the job: it stays `queued` with its `last_error_code` and
-- `next_attempt_at = 'infinity'`, so no claim takes it (both claims read `next_attempt_at <=
-- now`), and the manager keeps showing the code (`catalog_restitch_visible_error`, status
-- «blocked»). The catalog's scheduled rounds do not wait for the job: they go on and keep the
-- previous video. A person's own run of the catalog starts the job again — `run_team_catalog_update_now`
-- already resets a queued job (`attempts = 0`, `last_error_code = null`, due now), which also
-- clears this count.
--
-- Why five: the updater's rounds on production never needed more than two tries to succeed
-- (2 724 rounds, see 20261231931000), and five failures span the whole ladder (1 + 5 + 15 + 15 =
-- 36 minutes). Production keeps no history of a job's tries (a job row is deleted when its video
-- is ready), so the number is the rounds' number, not a measured one.
--
-- What counts as a failure: the job leaves its lease for the queue with a code and keeps its try.
-- A deferral gives the try back (`service_defer_restitch_job`: attempts - 1) and is not one; a
-- stale result (`STALE_RESULT`) is not one; a lapsed lease is counted by `lease_lapses`.
--
-- Additive: one column, one function, one trigger. No existing function is changed.

begin;

alter table private.catalog_restitch_jobs
  add column if not exists failed_tries smallint not null default 0;

create or replace function private.catalog_restitch_try_limit() returns integer
language sql immutable set search_path = '' as $$ select 5 $$;
revoke all on function private.catalog_restitch_try_limit() from public, anon, authenticated, service_role;

create or replace function private.cap_catalog_restitch_tries()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.last_error_code is null then
    new.failed_tries := 0;
  elsif old.state = 'leased' and new.state = 'queued' and new.attempts = old.attempts
        and new.last_error_code <> 'STALE_RESULT' then
    new.failed_tries := least(old.failed_tries + 1, 1000);
    if new.failed_tries >= private.catalog_restitch_try_limit() then
      new.next_attempt_at := 'infinity'::timestamptz;
    end if;
  end if;
  return new;
end $$;
revoke all on function private.cap_catalog_restitch_tries() from public, anon, authenticated, service_role;

create or replace trigger catalog_restitch_tries_cap before update on private.catalog_restitch_jobs
  for each row execute function private.cap_catalog_restitch_tries();

commit;
