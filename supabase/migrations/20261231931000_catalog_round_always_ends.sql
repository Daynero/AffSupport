-- A catalog's update round always ends, and the schedule opens again.
--
-- Production, 2026-12-10: three rounds stood in `running` for 10, 9 and 1 days (catalogs e8cede75,
-- 64aaf498, 61ab1091). All three have the same shape: the table was written and verified
-- (`delivery_verified_at` set, stages up to `finalizing`), the item keeps the round with no lease
-- and `next_attempt_at = 'infinity'`, and the round's video waits for a publication that will not
-- come (the publication was put on hold, or its target is unavailable). Nothing closes that shape:
--   * `service_sweep_catalog_updater_rounds` (20261207395000) takes a round the item owns only
--     when its `stage_history` is empty;
--   * the video deadline (20261230620000, 20261230660000) takes a round only before its table is
--     written (`regular_verified_at is null`).
-- While the round stands the catalog's schedule cannot open the next one.
--
-- A second way to stand: `service_retry_catalog_update` (20261203110000) backs off 60/300/900 s
-- with no last try. From the third try the catalog shows its error and the attempt is `failed`;
-- the item keeps the round and is claimed again every 15 minutes. A space whose images are in
-- mode v2/global is released at that next claim (`service_park_catalog_update_claim`, called by
-- the worker's claim preparation); any other space is tried without end, and so is a round whose
-- worker dies before it reports (the claim counts the try, nothing reads the count). The limit
-- here does not depend on the image mode or on the worker reporting.
--
-- What production says about the number of tries (every round since 2026-10-24, tries counted as
-- `preparing` entries of `stage_history`): of 2 724 rounds that ended `success` or `partial`,
-- 2 706 needed one try and 18 needed two; none needed a third. Failed rounds that got as far as a
-- stage ended on their third try and were then retried without end. The limit is five tries
-- (0, +1, +6, +21, +36 min): more than twice what any successful round has needed, and the whole
-- ladder ends inside the 45 minutes a scheduled round may wait for its videos, so a round never
-- overlaps the next hourly slot.
--
-- How long a round may be silent: 45 minutes for a scheduled round, 2 hours for a person's own —
-- the limits the video deadline already uses. Production: a verified scheduled round was closed by
-- its publication in at most 6 min 27 s (1 034 rounds, p95 1 min 50 s); a person's in 2 min 4 s at
-- p95 (639 rounds).
--
-- The truthful end of each shape:
--   * table verified, video not delivered  -> `partial`, `actual_changes.videoReplaced = false`
--     (what the manager shows as «Відео попереднє»); `success` if the round's set was delivered;
--   * a write was prepared and its result is not known -> `unknown` + `reconciliation_required`,
--     the convention of `service_mark_catalog_update_unknown`; the reconciliation worker ends it;
--   * nothing written, nobody working -> `failed` with the code the round already carries, else
--     `PROCESS_FAILED` (the code form 3b of the sweep uses).
-- A closed round frees the item and moves `next_run_at` to the nearest slot in the future.
--
-- A verified round whose publication a person holds (the publication dialog, mode 'held') does
-- not wait the 45 minutes: its video will not come while the hold stands, so the first pass after
-- half a minute of quiet ends it `partial` with
-- `actual_changes._videoKeptReason = 'PUBLICATION_HELD'`. The key begins with `_` like every key
-- the server keeps for itself: `service_record_catalog_update_changes` (20261207210000) replaces
-- the visible summary and keeps only those.
-- This is catalog e8cede75 exactly: the hold was saved 21 seconds after the table was written.
-- The round's video request is NOT cancelled. `private.catalog_round_publication_mode`
-- (20261226880000) reads a hold whose job belongs to a cancelled request as «left by a
-- cancellation» and gives the next round 'immediate'; cancelling here would make the next round
-- publish against the person's hold. A request whose attempt has ended is live to nothing (every
-- reader asks for a `running` attempt), and its ready set stays the hold's target, which the
-- person can still publish from the dialog.
--
-- Not touched: a round with a live lease (a worker, or `catalog-variants:` while videos are being
-- prepared — those have their own deadline), a round under reconciliation
-- (`reconciliation_required`, or a publication's own reconciliation row), a round paused by the
-- tariff. Additive: new functions, one new trigger, one new cron job, and
-- `service_retry_catalog_update` re-created from its only definition (20261203110000) with the
-- last try added. One statement touches data, once: the try counters carried over from earlier
-- rounds are set to zero when the per-round trigger is first created (see there).

begin;

create or replace function private.catalog_round_try_limit() returns integer
language sql immutable set search_path = '' as $$ select 5 $$;
revoke all on function private.catalog_round_try_limit() from public, anon, authenticated, service_role;

create or replace function private.catalog_round_idle_limit(p_trigger text) returns interval
language sql immutable set search_path = '' as $$
  select case when p_trigger = 'schedule' then interval '45 minutes' else interval '2 hours' end
$$;
revoke all on function private.catalog_round_idle_limit(text) from public, anon, authenticated, service_role;

-- The last moment a round showed life: its start, its last stage, its verified write, or the time
-- its next try was set for (a try set for the future keeps the round alive; 'infinity' says
-- nothing).
create or replace function private.catalog_round_last_life(
  p_started timestamptz, p_verified timestamptz, p_stages jsonb, p_next_attempt timestamptz
) returns timestamptz
language sql stable set search_path = '' as $$
  select greatest(
    p_started, p_verified,
    case when jsonb_typeof(p_stages) = 'array' and jsonb_array_length(p_stages) > 0
         then (p_stages -> -1 ->> 'at')::timestamptz end,
    case when p_next_attempt < 'infinity'::timestamptz then p_next_attempt end)
$$;
revoke all on function private.catalog_round_last_life(timestamptz, timestamptz, jsonb, timestamptz)
  from public, anon, authenticated, service_role;

-- Tries are counted per round. Some ways of closing or opening a round left the counter where it
-- was (`service_settle_catalog_variant_deliveries`, `service_open_catalog_updater_rounds`), so a
-- limit on it would have counted the previous round's tries too.
create or replace function private.reset_catalog_round_tries() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.round_due_at is distinct from old.round_due_at then new.attempts := 0; end if;
  return new;
end $$;
revoke all on function private.reset_catalog_round_tries() from public, anon, authenticated, service_role;

-- On the day this lands many items hold a number that belongs to earlier rounds: a variant round
-- never set it back (`service_settle_catalog_variant_deliveries`, 20261207175000). Read as this
-- round's tries it would end live rounds on the first pass below and make a worker's first failure
-- the last. So the counters start from zero once, when the trigger is first created; every round
-- under way gets the whole ladder from there.
-- Row by row, and a row that refuses is left: an item whose catalog's video is being replaced
-- refuses every change (`private.guard_catalog_video_replacement` raises
-- CATALOG_PUBLICATION_PENDING), and one statement over all items would stop the migration on it.
-- Such an item keeps its count; while the fence stands nothing can end its round either.
create or replace function private.forget_carried_catalog_round_tries() returns integer
language plpgsql security definer set search_path = '' as $$
declare c record; n integer := 0;
begin
  for c in select item.catalog_material_id from public.team_catalog_updater_items as item
            where item.attempts > 0 loop
    begin
      update public.team_catalog_updater_items set attempts = 0
       where catalog_material_id = c.catalog_material_id and attempts > 0;
      if found then n := n + 1; end if;
    exception when others then
      null;
    end;
  end loop;
  return n;
end $$;
revoke all on function private.forget_carried_catalog_round_tries()
  from public, anon, authenticated, service_role;
do $once$
begin
  if not exists (select 1 from pg_catalog.pg_trigger as t
                  where t.tgrelid = 'public.team_catalog_updater_items'::regclass
                    and t.tgname = 'catalog_round_tries_reset' and not t.tgisinternal) then
    perform private.forget_carried_catalog_round_tries();
  end if;
end $once$;

create or replace trigger catalog_round_tries_reset
  before update of round_due_at on public.team_catalog_updater_items
  for each row execute function private.reset_catalog_round_tries();

-- A person put the catalog's video publication on hold in the publication dialog. A hold left by
-- a cancelled round is not one (20261226880000 reads it as 'immediate').
create or replace function private.catalog_publication_held_by_person(p_catalog uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.catalog_video_publication_policies as p
                  where p.catalog_material_id = p_catalog and p.mode = 'held')
     and private.catalog_round_publication_mode(p_catalog, 'held') = 'held'
$$;
revoke all on function private.catalog_publication_held_by_person(uuid)
  from public, anon, authenticated, service_role;

-- Ends the round the item holds. The attempt is written first: releasing the item cancels an
-- attempt that is still `running` (private.track_catalog_update_round). The caller holds the
-- updater's row lock (the order of adoption and release: updater, item, attempt).
create or replace function private.end_catalog_round(
  p_catalog uuid, p_round timestamptz, p_result text, p_code text, p_worker text default null
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare i public.team_catalog_updater_items%rowtype;
begin
  if p_catalog is null or p_round is null or p_result not in ('success', 'partial', 'failed')
     or (p_result = 'failed' and (p_code is null or p_code !~ '^[A-Z_]{2,64}$')) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into i from public.team_catalog_updater_items
   where catalog_material_id = p_catalog for update;
  if i.catalog_material_id is null or i.round_due_at is distinct from p_round then return false; end if;
  if p_worker is not null and (i.lease_owner is distinct from p_worker
      or i.lease_expires_at is null or i.lease_expires_at <= clock_timestamp()) then
    return false;
  end if;
  if p_result = 'failed' then
    update public.team_catalog_update_attempts
       set result = 'failed', failure_code = p_code, ended_at = coalesce(ended_at, clock_timestamp())
     where catalog_material_id = p_catalog and team_id = i.team_id and round_due_at = p_round
       and result in ('running', 'failed');
    update public.team_product_catalogs
       set last_update_error = p_code, last_update_error_at = clock_timestamp()
     where material_id = p_catalog and team_id = i.team_id;
  else
    update public.team_catalog_update_attempts
       set result = p_result, failure_code = null, ended_at = coalesce(ended_at, clock_timestamp()),
           actual_changes = case when p_result = 'partial'
             then coalesce(actual_changes, '{}'::jsonb) || jsonb_build_object('videoReplaced', false)
             else actual_changes end
     where catalog_material_id = p_catalog and team_id = i.team_id and round_due_at = p_round
       and result = 'running';
  end if;
  update public.team_catalog_updater_items as item
     set round_due_at = null, attempts = 0, lease_owner = null, lease_expires_at = null,
         next_attempt_at = clock_timestamp(),
         -- The slot this round stood through is gone; the schedule goes on from the next one.
         next_run_at = case
           when item.update_interval is not null and item.next_run_at <= clock_timestamp() then
             private.next_catalog_schedule(item.update_interval,
               (select profile.schedule from public.team_catalog_update_profiles as profile
                 where profile.catalog_material_id = item.catalog_material_id),
               clock_timestamp(), item.next_run_at)
           else item.next_run_at end
   where item.catalog_material_id = p_catalog and item.round_due_at = p_round;
  perform private.sync_catalog_updater(i.team_id);
  insert into public.team_catalog_events (team_id, material_id, event_kind)
  values (i.team_id, p_catalog, 'upserted');
  return true;
end $$;
revoke all on function private.end_catalog_round(uuid, timestamptz, text, text, text)
  from public, anon, authenticated, service_role;

-- Every minute: rounds that nobody works on and nobody will.
create or replace function private.close_stalled_catalog_rounds(p_limit integer default 20) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c record; i public.team_catalog_updater_items%rowtype;
  a public.team_catalog_update_attempts%rowtype; life timestamptz; held boolean;
  tries constant integer := private.catalog_round_try_limit();
  kept integer := 0; failed integer := 0; uncertain integer := 0; delivered integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  for c in
    select i0.team_id, i0.catalog_material_id, a0.attempt_id
    from public.team_catalog_updater_items as i0
    join public.team_catalog_update_attempts as a0
      on a0.catalog_material_id = i0.catalog_material_id and a0.team_id = i0.team_id
     and a0.round_due_at = i0.round_due_at
    where i0.round_due_at is not null and not i0.reconciliation_required
      and i0.tariff_pause_id is null
      and (i0.lease_expires_at is null or i0.lease_expires_at <= clock_timestamp())
      and a0.result in ('running', 'failed')
      and (i0.attempts >= tries
        -- A person holds the publication: the video will not come, there is nothing to wait for.
        -- Half a minute of quiet first, and no prepared write left: the worker that verified the
        -- table may still be finishing.
        or (a0.result = 'running'
          and a0.delivery_verified_at <= clock_timestamp() - interval '30 seconds'
          and private.catalog_publication_held_by_person(i0.catalog_material_id)
          and not exists (select 1 from private.catalog_update_reconciliations as rec
                           where rec.catalog_material_id = i0.catalog_material_id))
        or (coalesce(jsonb_array_length(a0.stage_history), 0) > 0
          and private.catalog_round_last_life(a0.started_at, a0.delivery_verified_at,
                a0.stage_history, i0.next_attempt_at)
              < clock_timestamp() - private.catalog_round_idle_limit(a0.trigger_kind)))
      -- A publication's own reconciliation belongs to the publication.
      and not exists (select 1 from private.catalog_update_reconciliations as rec
                       where rec.catalog_material_id = i0.catalog_material_id
                         and rec.publication_job_id is not null)
      and not private.settle_row_deferred('catalog_round_end', a0.attempt_id)
    order by a0.started_at limit p_limit
  loop
    begin
      perform 1 from public.team_catalog_updaters where team_id = c.team_id for update;
      select * into i from public.team_catalog_updater_items
       where catalog_material_id = c.catalog_material_id and team_id = c.team_id for update;
      select * into a from public.team_catalog_update_attempts
       where attempt_id = c.attempt_id for update;
      -- Read again under the locks: a worker may have claimed the round meanwhile.
      if i.catalog_material_id is null or a.attempt_id is null
         or i.round_due_at is distinct from a.round_due_at or i.reconciliation_required
         or i.tariff_pause_id is not null
         or (i.lease_expires_at is not null and i.lease_expires_at > clock_timestamp())
         or a.result not in ('running', 'failed') then
        continue;
      end if;
      life := private.catalog_round_last_life(a.started_at, a.delivery_verified_at,
        a.stage_history, i.next_attempt_at);
      held := a.result = 'running'
        and a.delivery_verified_at <= clock_timestamp() - interval '30 seconds'
        and private.catalog_publication_held_by_person(i.catalog_material_id)
        and not exists (select 1 from private.catalog_update_reconciliations as rec
                         where rec.catalog_material_id = i.catalog_material_id);
      if i.attempts < tries and not held
         and not (coalesce(jsonb_array_length(a.stage_history), 0) > 0
           and life < clock_timestamp() - private.catalog_round_idle_limit(a.trigger_kind)) then
        continue;
      end if;
      if exists (select 1 from private.catalog_update_reconciliations as rec
                  where rec.catalog_material_id = i.catalog_material_id
                    and rec.publication_job_id is not null) then
        continue;
      end if;

      if a.result = 'running' and a.delivery_verified_at is not null then
        -- The table is written and verified; only the video is awaited.
        if exists (
          select 1 from private.catalog_updater_variant_requests as v
          join private.catalog_video_deliveries as d
            on d.catalog_material_id = v.catalog_material_id and d.team_id = v.team_id
          join private.catalog_publication_targets as t on t.id = d.target_id and t.team_id = d.team_id
          where v.attempt_id = a.attempt_id and v.canceled_at is null
            and ((t.video_set_id = v.set_id and t.recipe_revision = 1)
              or exists (select 1 from private.catalog_publication_target_segments as g
                          where g.target_id = t.id and g.video_set_id = v.set_id
                            and g.recipe_revision = 1))
        ) then
          perform private.end_catalog_round(i.catalog_material_id, i.round_due_at, 'success', null);
          delivered := delivered + 1;
        elsif life >= clock_timestamp() - interval '6 hours' and exists (
          -- A publication on its way may still deliver; the sweep's six hours is the last limit.
          select 1 from private.catalog_video_publication_jobs as job
          where job.catalog_material_id = i.catalog_material_id and job.team_id = i.team_id
            and job.state in ('waiting', 'preparing', 'applying', 'verifying', 'retry_wait',
                              'unknown', 'cancel_requested')
        ) then
          continue;
        else
          if held then
            -- The reason travels with the result (the web reads actual_changes).
            update public.team_catalog_update_attempts
               set actual_changes = coalesce(actual_changes, '{}'::jsonb)
                     || jsonb_build_object('_videoKeptReason', 'PUBLICATION_HELD')
             where attempt_id = a.attempt_id;
          end if;
          perform private.end_catalog_round(i.catalog_material_id, i.round_due_at, 'partial', null);
          kept := kept + 1;
        end if;
      elsif exists (select 1 from private.catalog_update_reconciliations as rec
                     where rec.catalog_material_id = i.catalog_material_id) then
        -- A write was prepared and nobody reported its result: the sheet decides.
        update public.team_catalog_update_attempts
           set result = 'unknown', failure_code = 'PROCESS_RESULT_UNCERTAIN',
               ended_at = clock_timestamp()
         where attempt_id = a.attempt_id;
        update public.team_catalog_updater_items
           set lease_owner = null, lease_expires_at = null, reconciliation_required = true,
               next_attempt_at = 'infinity'::timestamptz
         where catalog_material_id = i.catalog_material_id and round_due_at = a.round_due_at;
        update private.catalog_update_reconciliations
           set next_check_at = least(next_check_at, clock_timestamp())
         where catalog_material_id = i.catalog_material_id;
        insert into public.team_catalog_events (team_id, material_id, event_kind)
        values (i.team_id, i.catalog_material_id, 'sync_state');
        uncertain := uncertain + 1;
      else
        perform private.end_catalog_round(i.catalog_material_id, i.round_due_at, 'failed',
          coalesce(a.failure_code, 'PROCESS_FAILED'));
        failed := failed + 1;
      end if;
      perform private.clear_settle_row_failure('catalog_round_end', c.attempt_id);
    exception when others then
      perform private.note_settle_row_failure('catalog_round_end', c.attempt_id, sqlstate, sqlerrm);
    end;
  end loop;
  return jsonb_build_object('videoKept', kept, 'delivered', delivered, 'failed', failed,
    'unknown', uncertain);
end $$;
revoke all on function private.close_stalled_catalog_rounds(integer)
  from public, anon, authenticated, service_role;

-- The last try ends the round with the error it failed on; the schedule goes on.
create or replace function public.service_retry_catalog_update(
  p_item uuid, p_worker text, p_error text, p_next_attempt_at timestamptz
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare owning_team uuid; tries integer; due_at timestamptz;
begin
  if p_error is null or p_error !~ '^[A-Z_]{2,64}$' or p_next_attempt_at is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- 20261231931000: the worker holds the lease, so the count cannot move under this read.
  select item.team_id, item.attempts, item.round_due_at into owning_team, tries, due_at
  from public.team_catalog_updater_items as item
  where item.catalog_material_id = p_item and item.lease_owner = p_worker
    and item.lease_expires_at > clock_timestamp();
  if owning_team is not null and due_at is not null
     and tries >= private.catalog_round_try_limit()
     and not exists (select 1 from private.catalog_update_reconciliations as pending
                      where pending.catalog_material_id = p_item) then
    perform 1 from public.team_catalog_updaters where team_id = owning_team for update;
    return private.end_catalog_round(p_item, due_at, 'failed', p_error, p_worker);
  end if;
  owning_team := null; tries := null;
  update public.team_catalog_updater_items as item
     set lease_owner = null, lease_expires_at = null, next_attempt_at = p_next_attempt_at
   where item.catalog_material_id = p_item and item.lease_owner = p_worker
     and item.lease_expires_at > clock_timestamp()
  returning item.team_id, item.attempts into owning_team, tries;
  if owning_team is null then return false; end if;
  if tries >= 3 then
    update public.team_product_catalogs as record
       set last_update_error = p_error, last_update_error_at = clock_timestamp()
     where record.material_id = p_item;
    insert into public.team_catalog_events (team_id, material_id, event_kind)
    values (owning_team, p_item, 'upserted');
  end if;
  return true;
end;
$$;

do $cron$
begin
 if exists(select 1 from pg_namespace where nspname='cron') then
  if exists(select 1 from cron.job where jobname='soty-catalog-round-ends') then
   perform cron.unschedule('soty-catalog-round-ends');
  end if;
  perform cron.schedule('soty-catalog-round-ends','* * * * *',$job$select private.close_stalled_catalog_rounds()$job$);
 end if;
end $cron$;

commit;
