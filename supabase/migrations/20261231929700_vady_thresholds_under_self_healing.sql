-- Vady: thresholds under the catalog lane's own self-healing (fleur/vady/F4-THRESHOLDS-BRIEF.md).
--
-- The catalog-flow migrations close stalled rounds (20261231931000), hold the schedule of a
-- catalog that is not live (20261231933000) and publish a stale job again (20261231940000). Where
-- they are, Vady tells only what they have not taken; no healer of its own is written for C01,
-- C07 or C15. They reach production separately, so each check asks at run time whether the
-- mechanism's function exists (private.vady_self_heals) and keeps its old threshold otherwise.
--
--   C01  attempt_stuck          2 h        -> older than 6 h 15 min, or a scheduled round silent 1 h
--   C07  publication_overdue    stale_job  -> blocked for an hour, or its three retries spent
--   C15  trashed_but_scheduled  at once    -> held its schedule for ten minutes
--
-- The neighbours that show the same round (schedule_not_opened, schedule_slots_missed,
-- no_recent_success, video_work_unfinished, agent_work_waiting) say nothing about a round the
-- sweep may still end. Other causes are unchanged.
--
-- A publication job keeps no time of its blocking and a trashed catalog none Vady can rely on, so
-- the one hour and the ten minutes are Vady's own clock (private.vady_waiting): from the pass that
-- first saw it. No product table is changed. Rollback: ROLLBACK.md.
begin;

-- What Vady has seen and is still giving time to, per class.
create table private.vady_waiting (
  class text not null,
  key text not null,
  first_seen_at timestamptz not null default clock_timestamp(),
  primary key (class, key)
);
alter table private.vady_waiting enable row level security;
alter table private.vady_waiting force row level security;
revoke all on private.vady_waiting from public, anon, authenticated, service_role;

-- Takes everything of a class that is waiting now, forgets what is no longer there, and returns
-- what has waited longer than the grace.
create function private.vady_ripe(p_class text, p_keys text[], p_grace interval)
returns text[] language plpgsql volatile security definer set search_path = '' as $$
begin
  delete from private.vady_waiting as w where w.class = p_class and not (w.key = any (p_keys));
  insert into private.vady_waiting (class, key)
    select p_class, k from pg_catalog.unnest(p_keys) as k
    on conflict do nothing;
  return array(select w.key from private.vady_waiting as w
               where w.class = p_class and w.first_seen_at < pg_catalog.clock_timestamp() - p_grace);
end;
$$;

-- A self-healing mechanism is present when its function is: it exists only after its migration.
create function private.vady_self_heals(p_signature text)
returns boolean language sql stable security definer set search_path = '' as $$
  select pg_catalog.to_regprocedure(p_signature) is not null
$$;

-- Whether the round sweep may still end this round: it is under way and neither older than 6 h
-- 15 min (the sweep's last limit, six hours for a publication on its way) nor, for a scheduled
-- one, silent for an hour (the sweep's limit is 45 minutes). Life is read as the sweep reads it
-- (private.catalog_round_last_life). Always false where there is no sweep.
create function private.vady_round_healing(p_attempt uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select private.vady_self_heals('private.close_stalled_catalog_rounds(integer)')
       and a.result in ('running', 'unknown')
       and a.started_at >= pg_catalog.clock_timestamp() - interval '6 hours 15 minutes'
       and (a.trigger_kind <> 'schedule' or greatest(
              a.started_at, a.delivery_verified_at,
              (a.stage_history -> -1 ->> 'at')::timestamptz,
              case when item.round_due_at = a.round_due_at and item.next_attempt_at < 'infinity'
                   then item.next_attempt_at end)
            >= pg_catalog.clock_timestamp() - interval '1 hour')
    from public.team_catalog_update_attempts as a
    left join public.team_catalog_updater_items as item
      on item.catalog_material_id = a.catalog_material_id
    where a.attempt_id = p_attempt), false)
$$;

revoke all on function private.vady_ripe(text, text[], interval), private.vady_self_heals(text),
  private.vady_round_healing(uuid) from public, anon, authenticated, service_role;

-- C01 ---------------------------------------------------------------------------------------------
create or replace function private.vady_check_catalog_attempt_stuck()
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
    -- 20261231929700: two hours without the round sweep; with it, only what it has not taken
    -- (private.vady_round_healing). No late round is younger than an hour.
    and a.started_at < pg_catalog.clock_timestamp()
          - case when private.vady_self_heals('private.close_stalled_catalog_rounds(integer)')
                 then interval '1 hour' else interval '2 hours' end
    and not private.vady_round_healing(a.attempt_id)
    -- An unknown round parked for its readback is catalog.r2_reconciliation_stuck's.
    and not (a.result = 'unknown' and coalesce(item.reconciliation_required, false))
$$;

-- C02 + C12 ---------------------------------------------------------------------------------------
create or replace function private.vady_check_catalog_schedule_not_opened()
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
        or (item.round_due_at is not null and item.round_due_at < pg_catalog.clock_timestamp()
              - case when private.vady_self_heals('private.close_stalled_catalog_rounds(integer)')
                     then interval '6 hours 15 minutes' else interval '6 hours' end))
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
create or replace function private.vady_check_catalog_schedule_slots_missed()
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
      -- A slot a round stands over is not told while the round sweep may still end that round.
      and not exists (
        select 1 from public.team_catalog_update_attempts as a
        where a.catalog_material_id = sl.catalog_material_id
          and a.result in ('running', 'unknown') and a.started_at < sl.slot
          and private.vady_round_healing(a.attempt_id))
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
create or replace function private.vady_check_catalog_no_recent_success()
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
    -- A stuck attempt is catalog.attempt_stuck's. With the round sweep, a round still under way
    -- is either its to end or C01's to tell: never this class's.
    and not coalesce(latest.result in ('running', 'unknown')
             and (latest.started_at < pg_catalog.clock_timestamp() - interval '2 hours'
                  or private.vady_self_heals('private.close_stalled_catalog_rounds(integer)')), false)
    and private.team_workspace_allowed(item.team_id)
    and private.vady_catalog_live(item.catalog_material_id, item.team_id)
$$;

-- C07 ---------------------------------------------------------------------------------------------
create or replace function private.vady_check_catalog_publication_overdue()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
declare
  waiting text[] := '{}';
  ripe text[];
begin
  -- With the self-retry (stale_retries, 20261231940000) a stale job is its to publish again: told
  -- an hour after Vady first saw it blocked, or at once when its three retries are spent.
  if private.vady_self_heals('private.retry_stale_catalog_publications(integer)') then
    waiting := array(
      select j.id::text || ':' || coalesce(pg_catalog.to_jsonb(j) ->> 'stale_retries', '0')
      from private.catalog_video_publication_jobs as j
      where j.state = 'blocked' and j.blocked_reason = 'stale_job'
        and coalesce((pg_catalog.to_jsonb(j) ->> 'stale_retries')::integer, 0) < 3);
  end if;
  ripe := private.vady_ripe('catalog.publication_overdue', waiting, interval '1 hour');
  return query
  select case when job.id is not null and job.state = 'blocked'
                then 'blocked:' || private.vady_key(job.blocked_reason)
              when job.id is not null and job.state = 'waiting' then 'waiting:' || policy.mode
              else 'legacy_unverified' end,
         'catalog:' || policy.catalog_material_id::text,
         policy.team_id,
         jsonb_build_object(
           'job_id', job.id,
           'job_state', job.state,
           'blocked_reason', job.blocked_reason,
           'mode', policy.mode,
           'due_at', policy.due_at,
           'policy_revision', policy.revision,
           'job_revision', job.revision,
           'legacy_delivery_unverified', policy.legacy_delivery_unverified),
         coalesce(policy.due_at, job.created_at, policy.updated_at)
  from private.catalog_video_publication_policies as policy
  left join lateral (
    select j.* from private.catalog_video_publication_jobs as j
    where j.catalog_material_id = policy.catalog_material_id
    order by j.revision desc limit 1
  ) as job on true
  where (
      (job.state in ('waiting', 'blocked') and policy.mode = 'scheduled'
        and policy.due_at < pg_catalog.clock_timestamp() - interval '15 minutes')
      or (job.state in ('waiting', 'blocked') and policy.mode = 'immediate'
        and job.created_at < pg_catalog.clock_timestamp() - interval '30 minutes')
      or (policy.legacy_delivery_unverified
        and policy.updated_at < pg_catalog.clock_timestamp() - interval '30 minutes'))
    and private.vady_catalog_live(policy.catalog_material_id, policy.team_id)
    and (not coalesce(job.id::text || ':' || coalesce(pg_catalog.to_jsonb(job) ->> 'stale_retries', '0')
                      = any (waiting), false)
         or job.id::text || ':' || coalesce(pg_catalog.to_jsonb(job) ->> 'stale_retries', '0') = any (ripe));
end;
$$;

-- C08 ---------------------------------------------------------------------------------------------
create or replace function private.vady_check_catalog_video_work_unfinished()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with stuck as (
    select 'video_set_' || private.vady_key(s.state) as cause, s.team_id, s.catalog_material_id,
           s.id as object_id, s.updated_at as since
    from private.catalog_video_sets as s
    where s.state not in ('ready', 'canceled')
      and s.updated_at < pg_catalog.clock_timestamp() - interval '2 hours'
      and not exists (select 1 from private.catalog_updater_variant_requests as own
                      where own.set_id = s.id and own.canceled_at is null
                        and private.vady_round_healing(own.attempt_id))
    union all
    select 'round_video_request', r.team_id, r.catalog_material_id, r.request_id, r.created_at
    from private.catalog_updater_variant_requests as r
    left join private.catalog_video_sets as s on s.id = r.set_id
    join public.team_catalog_update_attempts as a on a.attempt_id = r.attempt_id
    where r.canceled_at is null
      and coalesce(s.state, 'accepted') not in ('ready', 'canceled')
      and r.created_at < pg_catalog.clock_timestamp() - interval '2 hours'
      and a.result in ('running', 'unknown')
      and not private.vady_round_healing(a.attempt_id)
    union all
    select 'replacement_' || private.vady_key(v.state), v.team_id, v.catalog_material_id, v.request_id, v.updated_at
    from private.catalog_video_replacements as v
    where v.state <> 'confirmed'
      and v.updated_at < pg_catalog.clock_timestamp() - interval '30 minutes'
    union all
    select 'r2_copy_retiring_overdue', c.team_id, c.requested_by_catalog, c.id, c.retire_after
    from private.catalog_video_r2_copies as c
    where c.state = 'retiring' and c.retire_after < pg_catalog.clock_timestamp() - interval '1 hour'
    union all
    select 'r2_copy_failed', c.team_id, c.requested_by_catalog, c.id, c.created_at
    from private.catalog_video_r2_copies as c
    where c.state = 'failed' and c.created_at > pg_catalog.clock_timestamp() - interval '24 hours'
  ), scoped as (
    select st.*,
           case when st.catalog_material_id is not null
                 and private.vady_catalog_live(st.catalog_material_id, st.team_id)
                then 'catalog:' || st.catalog_material_id::text
                when st.catalog_material_id is null then 'space:' || st.team_id::text end as subject
    from stuck as st
  )
  select sc.cause, sc.subject, sc.team_id,
         jsonb_build_object('ids', (pg_catalog.array_agg(sc.object_id order by sc.object_id))[1:10],
                            'count_band', case when count(*) >= 10 then '10+' when count(*) >= 2 then '2+' else '1' end),
         min(sc.since)
  from scoped as sc
  -- A catalog in the trash is catalog.trashed_but_scheduled's, and its leftovers are no one's loss.
  where sc.subject is not null
  group by sc.cause, sc.subject, sc.team_id
$$;

-- C09 ---------------------------------------------------------------------------------------------
create or replace function private.vady_check_catalog_agent_work_waiting()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with work as (
    -- What only the desktop agent does: a queued restitch job past its turn, or a round still
    -- running half an hour on.
    select job.catalog_material_id, job.team_id, job.state as job_state, job.next_attempt_at as job_due_at,
           job.last_error_code as job_error, null::timestamptz as round_started_at
    from private.catalog_restitch_jobs as job
    where job.state = 'queued'
      and coalesce(job.next_attempt_at, '-infinity') < pg_catalog.clock_timestamp() - interval '15 minutes'
    union all
    select a.catalog_material_id, a.team_id, null, null, null, min(a.started_at)
    from public.team_catalog_update_attempts as a
    where a.result = 'running' and a.started_at < pg_catalog.clock_timestamp() - interval '30 minutes'
      and not private.vady_round_healing(a.attempt_id)
      and not exists (select 1 from private.catalog_restitch_jobs as j
                      where j.catalog_material_id = a.catalog_material_id and j.state = 'queued')
    group by a.catalog_material_id, a.team_id
  ), agents as (
    select w.*,
           (select count(*) from private.team_recovery_delegations as d
            where d.team_id = w.team_id and d.revoked_at is null
              and d.expires_at > pg_catalog.clock_timestamp()) as live_agents,
           (select max(d.last_claim_at) from private.team_recovery_delegations as d
            where d.team_id = w.team_id and d.revoked_at is null
              and d.expires_at > pg_catalog.clock_timestamp()) as last_claim_at
    from work as w
    where private.vady_catalog_live(w.catalog_material_id, w.team_id)
  ), classified as (
    select ag.*,
           case when ag.live_agents = 0 then 'no_agent'
                when coalesce(ag.last_claim_at, '-infinity') < pg_catalog.clock_timestamp() - interval '15 minutes'
                  then 'agent_offline'
                when ag.job_state = 'queued'
                  and coalesce(ag.job_due_at, '-infinity') < pg_catalog.clock_timestamp() - interval '60 minutes'
                  then 'queue_blocked' end as cause
    from agents as ag
  )
  select c.cause,
         'catalog:' || c.catalog_material_id::text,
         c.team_id,
         jsonb_build_object(
           'job_state', c.job_state,
           'job_due_at', c.job_due_at,
           'job_error', c.job_error,
           'round_started_at', c.round_started_at,
           'live_agents', c.live_agents,
           -- While an agent claims every half minute its time would change the evidence each pass.
           'last_claim_at', case when c.cause <> 'queue_blocked' then c.last_claim_at end,
           'blockers', case when c.cause = 'queue_blocked' then (
             select to_jsonb(array_agg(b order by b))
             from pg_catalog.unnest(private.catalog_restitch_job_blockers(c.catalog_material_id)) as b) end),
         coalesce(c.job_due_at, c.round_started_at)
  from classified as c
  where c.cause is not null
$$;

-- C15 ---------------------------------------------------------------------------------------------
create or replace function private.vady_check_catalog_trashed_but_scheduled()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
declare
  waiting text[] := '{}';
  ripe text[];
begin
  -- With the schedule hold (20261231933000), which runs every minute, only a schedule still there
  -- ten minutes after Vady first saw it is told.
  if private.vady_self_heals('private.settle_catalog_schedule_holds(integer)') then
    waiting := array(
      select i.catalog_material_id::text from public.team_catalog_updater_items as i
      where i.update_interval is not null
        and not private.vady_catalog_live(i.catalog_material_id, i.team_id));
  end if;
  ripe := private.vady_ripe('catalog.trashed_but_scheduled', waiting, interval '10 minutes');
  return query
  select case when sheet.id is null then 'catalog_missing'
              when sheet.lifecycle <> 'active' then 'catalog_trashed'
              when video.id is null or video.lifecycle <> 'active' then 'video_trashed'
              else 'catalog_unlinked' end,
         'catalog:' || item.catalog_material_id::text,
         item.team_id,
         jsonb_build_object(
           'interval', item.update_interval,
           'sheet_lifecycle', sheet.lifecycle,
           'video_lifecycle', video.lifecycle,
           'round_open', item.round_due_at is not null),
         (select max(j.observed_at) from private.catalog_settings_journal as j
          where j.catalog_material_id = item.catalog_material_id
            and 'isActive' = any (j.changed_fields))
  from public.team_catalog_updater_items as item
  left join public.team_materials as sheet on sheet.id = item.catalog_material_id
  left join public.team_materials as video on video.id = sheet.companion_of
  where item.update_interval is not null
    and not private.vady_catalog_live(item.catalog_material_id, item.team_id)
    and (not item.catalog_material_id::text = any (waiting)
         or item.catalog_material_id::text = any (ripe));
end;
$$;

update private.vady_classes
   set title_uk = 'Оновлення каталогу зависло і не закривається'
 where class = 'catalog.attempt_stuck';

commit;
