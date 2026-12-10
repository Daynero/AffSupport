-- Vady: the catalog watchdog's round checks (fleur/catalog-flow/WATCHDOG.md C01–C05, C12, C17).
--
-- Production, 2026-11-30 … 12-10: a scheduled round reached `finalizing` and never ended. The item
-- kept the round, the opener waits for an item without one, and the catalog was not updated for
-- ten days (e8cede75, 240 slots). On the night of 12-09 seven rounds hung 11–14 hours and seven
-- catalogs missed 37 slots; two catalogs of one space ended 31 rounds in a row `partial` — the
-- video was not restitched for two and a half days. Nobody was told of any of it.
--
-- Six classes, each the symptom a person would see, read from the tables the rounds live in (the
-- analytics views of WATCHDOG.md could not see `round_due_at`, leases or `attempts`):
--
--   catalog.attempt_stuck          C01  an attempt running/unknown for more than 2 hours
--   catalog.schedule_not_opened    C02  a schedule due 10+ minutes and no round opened; C12's
--                                       pulse is the cause 'scheduler_silent'
--   catalog.schedule_slots_missed  C03  slots of the last 24 hours with no scheduled start
--   catalog.no_recent_success      C04  no successful update for 2 × interval + 1 hour
--   catalog.consecutive_failures   C05  3+ attempts in a row without success
--   catalog.video_not_refreshed    C17  a restitching catalog updated only `partial` for 24 hours
--
-- One symptom is reported by one class: a catalog whose attempt is stuck (C01) is not also C02 or
-- C04; a catalog parked for reconciliation belongs to catalog.r2_reconciliation_stuck; one whose
-- tail is the partial-only shape of C17 is not also C05. A space the tariff stops
-- (team_workspace_allowed false) is not opened by design and is not reported.
--
-- Evidence holds what changes only when the failure changes (ids, codes, a band instead of a
-- count): a stuck catalog does not ask for its report to be written again every hour.
-- No index is added: team_catalog_update_attempts is read through
-- team_catalog_update_attempts_recent (catalog, started_at desc) per live catalog, and its one
-- full scan (C01, result in running/unknown) is over a table of tens of thousands of rows.
-- No healer here (phase 4). Additive; rollback: ROLLBACK.md.
begin;

-- A catalog people use: its sheet and its video are both in the library, not in the trash. The
-- same reading as the settings journal's isActive (20261205100000).
create function private.vady_catalog_live(p_catalog uuid, p_team uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.team_materials as sheet
    join public.team_materials as video on video.id = sheet.companion_of
    where sheet.id = p_catalog and sheet.team_id = p_team and sheet.lifecycle = 'active'
      and sheet.companion_kind = 'product_catalog'
      and video.lifecycle = 'active' and video.category = 'video')
$$;

-- A closed code as a cause key: lower case, nothing but [a-z0-9_], at most 40 characters.
create function private.vady_key(p_code text)
returns text language sql immutable set search_path = '' as $$
  select coalesce(nullif(pg_catalog.left(pg_catalog.regexp_replace(
    pg_catalog.lower(coalesce(p_code, '')), '[^a-z0-9_]+', '_', 'g'), 40), ''), 'none')
$$;

-- C01 ---------------------------------------------------------------------------------------------
create function private.vady_check_catalog_attempt_stuck()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select a.result || ':' || private.vady_key(a.stage_history -> -1 ->> 'stage'),
         'attempt:' || a.attempt_id::text,
         a.team_id,
         jsonb_build_object(
           'catalog_id', a.catalog_material_id,
           'trigger', a.trigger_kind,
           'result', a.result,
           'last_stage', a.stage_history -> -1 ->> 'stage',
           'last_stage_at', a.stage_history -> -1 ->> 'at',
           'item_holds_round', coalesce(item.round_due_at = a.round_due_at, false),
           'restitch_job_state', job.state),
         a.started_at
  from public.team_catalog_update_attempts as a
  join public.team_product_catalogs as catalog on catalog.material_id = a.catalog_material_id
  left join public.team_catalog_updater_items as item on item.catalog_material_id = a.catalog_material_id
  left join private.catalog_restitch_jobs as job on job.catalog_material_id = a.catalog_material_id
  where a.result in ('running', 'unknown')
    and a.started_at < pg_catalog.clock_timestamp() - interval '2 hours'
    -- An unknown round parked for its readback is catalog.r2_reconciliation_stuck's.
    and not (a.result = 'unknown' and coalesce(item.reconciliation_required, false))
$$;

-- C02 + C12 ---------------------------------------------------------------------------------------
create function private.vady_check_catalog_schedule_not_opened()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with pulse as (
    -- C12: when the opener last started any scheduled round, anywhere.
    select max(a.started_at) as last_start
    from public.team_catalog_update_attempts as a
    where a.trigger_kind = 'schedule'
      and a.started_at > pg_catalog.clock_timestamp() - interval '1 day'
  ), due as (
    select item.catalog_material_id, item.team_id, item.update_interval, item.next_run_at,
           item.round_due_at,
           (select a.result from public.team_catalog_update_attempts as a
            where a.catalog_material_id = item.catalog_material_id and a.round_due_at = item.round_due_at
            limit 1) as round_attempt_result
    from public.team_catalog_updater_items as item
    where item.update_interval is not null
      and not item.reconciliation_required
      and (
        -- Due and not opened.
        (item.round_due_at is null and item.next_run_at < pg_catalog.clock_timestamp() - interval '10 minutes')
        -- Opened, but nothing is working on it any more: the round is held with no live attempt.
        or (item.round_due_at is not null and item.round_due_at < pg_catalog.clock_timestamp() - interval '6 hours'))
  )
  select case
           when due.round_due_at is not null then 'round_held_without_attempt'
           when coalesce(pulse.last_start, '-infinity') < pg_catalog.clock_timestamp() - interval '30 minutes'
             then 'scheduler_silent'
           else 'not_opened' end,
         'catalog:' || due.catalog_material_id::text,
         due.team_id,
         jsonb_build_object(
           'interval', due.update_interval,
           'next_run_at', due.next_run_at,
           'round_due_at', due.round_due_at,
           'round_attempt_result', due.round_attempt_result),
         coalesce(due.round_due_at, due.next_run_at)
  from due cross join pulse
  where private.team_workspace_allowed(due.team_id)
    and private.vady_catalog_live(due.catalog_material_id, due.team_id)
    -- A round whose attempt still runs is C01's (catalog.attempt_stuck) once it is late.
    and (due.round_due_at is null or due.round_attempt_result is distinct from 'running')
    and (due.round_due_at is null or due.round_attempt_result is distinct from 'unknown')
$$;

-- C03 ---------------------------------------------------------------------------------------------
create function private.vady_check_catalog_schedule_slots_missed()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with sched as (
    select item.catalog_material_id, item.team_id, item.update_interval, item.next_run_at,
           private.catalog_updater_interval(item.update_interval) as step,
           (select max(j.observed_at) from private.catalog_settings_journal as j
            where j.catalog_material_id = item.catalog_material_id
              and (j.changed_fields && array['updateInterval', 'schedule', 'isActive']::text[]
                   or j.baseline_kind is not null)) as changed_at
    from public.team_catalog_updater_items as item
    where item.update_interval is not null and item.next_run_at is not null
      and private.team_workspace_allowed(item.team_id)
      and private.vady_catalog_live(item.catalog_material_id, item.team_id)
  ), slots as (
    -- Every slot of the last 24 hours, before next_run_at and — when the schedule stands — after
    -- it: a slot after next_run_at that is already past is missed by definition.
    select s.*, s.next_run_at - k * s.step as slot
    from sched as s
    cross join pg_catalog.generate_series(-48, 48) as k
    where s.step >= interval '1 hour'
      and s.next_run_at - k * s.step > pg_catalog.clock_timestamp() - interval '24 hours'
      and s.next_run_at - k * s.step < pg_catalog.clock_timestamp() - interval '30 minutes'
  ), missed as (
    select sl.catalog_material_id, sl.team_id, sl.update_interval, sl.step, sl.slot,
           exists (
             select 1 from public.team_catalog_update_attempts as a
             where a.catalog_material_id = sl.catalog_material_id
               and a.started_at < sl.slot
               and coalesce(a.ended_at, 'infinity') > sl.slot + interval '5 minutes') as round_in_flight
    from slots as sl
    where (sl.changed_at is null or sl.slot > sl.changed_at +
           case when sl.step >= interval '1 day' then interval '10 minutes' else sl.step - interval '5 minutes' end)
      and not exists (
        select 1 from public.team_catalog_update_attempts as a
        where a.catalog_material_id = sl.catalog_material_id and a.trigger_kind = 'schedule'
          and a.started_at >= sl.slot - interval '5 minutes'
          and a.started_at < sl.slot + least(sl.step, interval '2 hours'))
  ), per_catalog as (
    select m.catalog_material_id, m.team_id, m.update_interval, min(m.step) as step,
           count(*) as missed, min(m.slot) as first_slot,
           (array_agg(m.round_in_flight order by m.slot desc))[1] as last_in_flight
    from missed as m
    group by m.catalog_material_id, m.team_id, m.update_interval
  )
  select case when p.last_in_flight then 'previous_round_running' else 'not_started' end,
         'catalog:' || p.catalog_material_id::text,
         p.team_id,
         jsonb_build_object(
           'interval', p.update_interval,
           'missed_band', case when p.missed >= 10 then '10+' when p.missed >= 5 then '5+'
                               when p.missed >= 2 then '2+' else '1' end),
         p.first_slot
  from per_catalog as p
  -- One missed slot of an hourly schedule is a late round, not yet a pattern; of a daily or
  -- weekly one it is the day's update.
  where p.missed >= 2 or p.step >= interval '1 day'
$$;

-- C04 ---------------------------------------------------------------------------------------------
create function private.vady_check_catalog_no_recent_success()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select case when latest.result is null then 'no_attempt'
              when latest.result = 'failed' then 'latest_failed:' || private.vady_key(latest.failure_code)
              else 'latest_' || private.vady_key(latest.result) end,
         'catalog:' || item.catalog_material_id::text,
         item.team_id,
         jsonb_build_object(
           'interval', item.update_interval,
           'last_success_at', catalog.last_updated_at,
           'latest_result', latest.result,
           'latest_failure_code', latest.failure_code,
           'last_error_code', catalog.last_update_error),
         coalesce(catalog.last_updated_at, catalog.created_at)
  from public.team_catalog_updater_items as item
  join public.team_product_catalogs as catalog on catalog.material_id = item.catalog_material_id
  left join lateral (
    select a.result, a.failure_code, a.started_at
    from public.team_catalog_update_attempts as a
    where a.catalog_material_id = item.catalog_material_id
    order by a.started_at desc limit 1
  ) as latest on true
  where item.update_interval is not null
    and not item.reconciliation_required
    and coalesce(catalog.last_updated_at, catalog.created_at) < pg_catalog.clock_timestamp()
          - (2 * private.catalog_updater_interval(item.update_interval) + interval '1 hour')
    -- A stuck attempt is catalog.attempt_stuck's.
    and not coalesce(latest.result in ('running', 'unknown')
             and latest.started_at < pg_catalog.clock_timestamp() - interval '2 hours', false)
    and private.team_workspace_allowed(item.team_id)
    and private.vady_catalog_live(item.catalog_material_id, item.team_id)
$$;

-- C05 and C17 share the tail of attempts after the last success. ----------------------------------
create function private.vady_catalog_failure_tails()
returns table(catalog_material_id uuid, team_id uuid, restitch boolean, last_success_at timestamptz,
  fails bigint, partials bigint, partial_24h bigint, first_fail_at timestamptz, last_fail_at timestamptz,
  latest_result text, latest_code text, codes text[])
language sql stable security definer set search_path = '' as $$
  select item.catalog_material_id, item.team_id, coalesce(profile.restitch, false),
         ok.at, tail.fails, tail.partials, tail.partial_24h, tail.first_fail_at, tail.last_fail_at,
         tail.latest_result, tail.latest_code, tail.codes
  from public.team_catalog_updater_items as item
  left join public.team_catalog_update_profiles as profile
    on profile.catalog_material_id = item.catalog_material_id
  left join lateral (
    select a.started_at as at from public.team_catalog_update_attempts as a
    where a.catalog_material_id = item.catalog_material_id and a.result = 'success'
    order by a.started_at desc limit 1
  ) as ok on true
  cross join lateral (
    select count(*) as fails,
           count(*) filter (where a.result = 'partial') as partials,
           count(*) filter (where a.result = 'partial'
             and a.started_at > pg_catalog.clock_timestamp() - interval '24 hours') as partial_24h,
           min(a.started_at) as first_fail_at, max(a.started_at) as last_fail_at,
           (array_agg(a.result order by a.started_at desc))[1] as latest_result,
           (array_agg(a.failure_code order by a.started_at desc))[1] as latest_code,
           array_agg(distinct coalesce(a.failure_code, a.result) order by coalesce(a.failure_code, a.result)) as codes
    from public.team_catalog_update_attempts as a
    where a.catalog_material_id = item.catalog_material_id
      and a.started_at > coalesce(ok.at, '-infinity')
      and a.result in ('failed', 'partial', 'cancelled', 'unknown')
      and not (a.result = 'cancelled' and a.trigger_kind = 'manual')
  ) as tail
  where tail.fails > 0
    and private.vady_catalog_live(item.catalog_material_id, item.team_id)
$$;

-- C17: the shape C05 leaves to it.
create function private.vady_catalog_video_stale(p_restitch boolean, p_last_success timestamptz, p_partial_24h bigint)
returns boolean language sql stable set search_path = '' as $$
  select p_restitch and p_partial_24h >= 2
     and coalesce(p_last_success, '-infinity') < pg_catalog.clock_timestamp() - interval '24 hours'
$$;

create function private.vady_check_catalog_consecutive_failures()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select case when t.latest_result = 'failed' then 'failed:' || private.vady_key(t.latest_code)
              else private.vady_key(t.latest_result) end,
         'catalog:' || t.catalog_material_id::text,
         t.team_id,
         jsonb_build_object(
           'codes', to_jsonb(t.codes),
           'band', case when t.fails >= 30 then '30+' when t.fails >= 10 then '10+' else '3+' end,
           'last_success_at', t.last_success_at,
           'first_fail_at', t.first_fail_at),
         t.first_fail_at
  from private.vady_catalog_failure_tails() as t
  where t.fails >= 3
    and t.last_fail_at > pg_catalog.clock_timestamp() - interval '7 days'
    and not (t.partials = t.fails
             and private.vady_catalog_video_stale(t.restitch, t.last_success_at, t.partial_24h))
$$;

create function private.vady_check_catalog_video_not_refreshed()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select 'partial:' || case when job.state is null then 'no_restitch_job' else private.vady_key(job.state) end,
         'catalog:' || t.catalog_material_id::text,
         t.team_id,
         jsonb_build_object(
           'last_success_at', t.last_success_at,
           'restitch_job_state', job.state,
           'restitch_job_error', job.last_error_code,
           'only_partial', t.partials = t.fails),
         coalesce(t.last_success_at, t.first_fail_at)
  from private.vady_catalog_failure_tails() as t
  left join private.catalog_restitch_jobs as job on job.catalog_material_id = t.catalog_material_id
  where private.vady_catalog_video_stale(t.restitch, t.last_success_at, t.partial_24h)
$$;

revoke all on function private.vady_catalog_live(uuid, uuid), private.vady_key(text),
  private.vady_check_catalog_attempt_stuck(), private.vady_check_catalog_schedule_not_opened(),
  private.vady_check_catalog_schedule_slots_missed(), private.vady_check_catalog_no_recent_success(),
  private.vady_catalog_failure_tails(), private.vady_catalog_video_stale(boolean, timestamptz, bigint),
  private.vady_check_catalog_consecutive_failures(), private.vady_check_catalog_video_not_refreshed()
  from public, anon, authenticated, service_role;

insert into private.vady_classes (class, area, title_uk, check_fn, severity) values
  ('catalog.attempt_stuck', 'catalogs',
   'Оновлення каталогу висить понад 2 год і не закривається', 'vady_check_catalog_attempt_stuck', 3),
  ('catalog.schedule_not_opened', 'catalogs',
   'Розклад каталогу настав, а оновлення не почалося', 'vady_check_catalog_schedule_not_opened', 3),
  ('catalog.schedule_slots_missed', 'catalogs',
   'Каталог пропустив оновлення за розкладом за добу', 'vady_check_catalog_schedule_slots_missed', 2),
  ('catalog.no_recent_success', 'catalogs',
   'Каталог давно не оновлювався успішно', 'vady_check_catalog_no_recent_success', 3),
  ('catalog.consecutive_failures', 'catalogs',
   'Оновлення каталогу кілька разів поспіль без успіху', 'vady_check_catalog_consecutive_failures', 2),
  ('catalog.video_not_refreshed', 'restitch',
   'Каталог оновлюється, а відео не перезашивається добу', 'vady_check_catalog_video_not_refreshed', 3);

commit;
