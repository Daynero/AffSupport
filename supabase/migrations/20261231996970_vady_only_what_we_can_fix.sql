-- Vady: «into Telegram goes only what we can fix».
--
-- Owner rule 2026-12-12. A finding that may simply be a switched-off or sleeping computer, or a
-- person's own move, is not a finding: no card, no `new` row. This migration walks the 22 checks
-- and filters where the cause can be that, through two small shared lists and one helper:
--
--   private.vady_agent_online(team, within)   a delegation of the space (not revoked, not expired)
--                           claimed or probed within `within` (default 30 minutes). Awake and
--                           idle the agent does it every 30-60 seconds; a sleeping Mac wakes
--                           every 30-60 minutes (20261230610000), so a sleeping computer is
--                           offline here, and so is a space with no agent at all.
--   private.vady_user_failure_codes()         failure codes whose fix is the person's: SOURCE_CHANGED,
--                           NEEDS_REAUTH, PERMISSION_DENIED.
--
-- What changes, per check (a later migration replaces a list; nothing else needs touching):
--   catalog.consecutive_failures (C05) and catalog.video_not_refreshed (C17), through
--       private.vady_catalog_failure_tails: a round with a user failure code is neither a failure
--       nor a success (COMPUTER_SILENT is one of the neutral reasons of 20261231996000, so a
--       round kept for it is not a failure and counts as a success);
--   catalog.no_recent_success (C04): not reported when the latest round is COMPUTER_SILENT or
--       ended with a user failure code;
--   catalog.agent_work_waiting (C09): only `queue_blocked` and only while the agent is online;
--       `no_agent` and `agent_offline` are gone;
--   catalog.video_work_unfinished (C08): the sets, round requests and replacements of the computer
--       only while it is online; the R2 copies (the server's worker) as before;
--   catalog.creation_stuck (C10): not reported while the computer is off and the space has video
--       sets still being made;
--   catalog.creation_failed (C10): quick rows and generations ended with a user failure code are
--       left out.
-- Left as they were, because they cannot know the computer or are the server's: attempt_stuck,
-- schedule_not_opened, schedule_slots_missed, publication_overdue, r2_reconciliation_stuck,
-- retry_storm, sync_stuck, trash_operation_stuck, trashed_but_scheduled, new_error_fingerprint,
-- updater_tick_degraded, updater_tick_drive_down, restitch_prep_mismatch (the computer is online
-- by definition: it reported), creation_closed_while_agent_working (the computer was working) and
-- space.background_status_mismatch (the computer is there and says it needs setting up).
--
-- Findings already open for a subject that is now explained clear on the next pass by the ordinary
-- rule (a subject the check no longer returns is cleared): nothing is deleted.
--
-- Additive: three functions and six `create or replace function` with the same signatures, each
-- the last definition (20261231996000, 929700, 996950, 996960) plus the conditions above.
-- Rollback: ROLLBACK.md.
begin;

create function private.vady_agent_online(p_team uuid, p_within interval default interval '30 minutes')
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.team_recovery_delegations as d
    where d.team_id = p_team and d.revoked_at is null
      and d.expires_at > pg_catalog.clock_timestamp()
      and greatest(coalesce(d.last_claim_at, '-infinity'), coalesce(d.last_probe_at, '-infinity'))
          > pg_catalog.clock_timestamp() - p_within)
$$;

create function private.vady_user_failure_codes()
returns text[] language sql immutable set search_path = '' as $$
  select array['SOURCE_CHANGED', 'NEEDS_REAUTH', 'PERMISSION_DENIED']::text[]
$$;

revoke all on function private.vady_agent_online(uuid, interval), private.vady_user_failure_codes() from public, anon, authenticated, service_role;

create or replace function private.vady_catalog_failure_tails()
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
    where a.catalog_material_id = item.catalog_material_id
      and (a.result = 'success' or private.vady_round_kept_neutral(a.result, a.actual_changes))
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
      and not private.vady_round_kept_neutral(a.result, a.actual_changes)
      -- Not a failure either: the person's own move.
      and not (coalesce(a.failure_code, '') = any (private.vady_user_failure_codes()))
  ) as tail
  where tail.fails > 0
    and private.vady_catalog_live(item.catalog_material_id, item.team_id)
$$;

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
    select a.result, a.failure_code, a.started_at, a.actual_changes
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
    -- The computer was silent, or the person must act (sign in, share, fix the source): not ours.
    and not coalesce(latest.result = 'partial'
             and coalesce(latest.actual_changes ->> '_videoKeptReason', '') = 'COMPUTER_SILENT', false)
    and not (coalesce(latest.failure_code, '') = any (private.vady_user_failure_codes()))
    and private.team_workspace_allowed(item.team_id)
    and private.vady_catalog_live(item.catalog_material_id, item.team_id)
$$;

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
      and not private.vady_drive_space(w.team_id)
  ), classified as (
    select ag.*,
           -- Only an agent that is online (a claim or a probe within the half hour the project uses)
           -- and still does not take the work is ours to fix; a computer that is off, asleep or
           -- not set up is the person's, and leaves no finding (no digest counter yet).
           case when not private.vady_agent_online(ag.team_id) then null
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
  where sc.subject is not null and not private.vady_drive_space(sc.team_id)
    -- What the computer makes (sets, round requests, replacements) is told only while the computer
    -- is online; the R2 copies are the server's own worker.
    and (sc.cause like 'r2\_copy\_%' or private.vady_agent_online(sc.team_id))
  group by sc.cause, sc.subject, sc.team_id
$$;

create or replace function private.vady_check_catalog_creation_stuck()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with stuck as (
    select 'quick_row_pending' as cause, q.team_id, q.attempt_id::text || '#' || q.ordinal as id, q.updated_at as at
      from public.analytics_quick_catalog_rows as q
      where q.state = 'pending' and q.canceled_at is null
        and q.updated_at < pg_catalog.clock_timestamp() - interval '15 minutes'
    union all
    select 'generation_' || private.vady_key(g.state), g.team_id, g.intent_id::text, g.updated_at
      from public.analytics_catalog_generations as g
      where g.state not in ('registered', 'canceled', 'interrupted')
        and g.updated_at < pg_catalog.clock_timestamp() - interval '30 minutes'
  )
  select s.cause, 'space:' || s.team_id::text, s.team_id,
         jsonb_build_object('ids', (pg_catalog.array_agg(s.id order by s.id))[1:10],
                            'count_band', case when count(*) >= 10 then '10+' when count(*) >= 2 then '2+' else '1' end),
         min(s.at)
  from stuck as s
  where not private.vady_drive_space(s.team_id)
    -- A creation that waits for videos the computer is making is not stuck while it is off.
    and not (not private.vady_agent_online(s.team_id)
             and (exists (select 1 from private.space_catalog_variant_sets as vs
                          where vs.team_id = s.team_id and vs.state = 'preparing')
                  or exists (select 1 from private.catalog_video_sets as ds
                             where ds.team_id = s.team_id and ds.state not in ('ready', 'canceled'))))
  group by s.cause, s.team_id
$$;

create or replace function private.vady_check_catalog_creation_failed()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with failed as (
    select 'quick_row_failed:' || private.vady_key(q.error_code) as cause, q.team_id,
           q.attempt_id::text || '#' || q.ordinal as id, q.updated_at as at
      from public.analytics_quick_catalog_rows as q
      where q.state = 'failed' and q.updated_at > pg_catalog.clock_timestamp() - interval '24 hours'
        and not (coalesce(q.error_code, '') = any (private.vady_user_failure_codes()))
    union all
    select 'generation_interrupted:' || private.vady_key(g.safe_error_code), g.team_id, g.intent_id::text, g.updated_at
      from public.analytics_catalog_generations as g
      where g.state = 'interrupted' and g.updated_at > pg_catalog.clock_timestamp() - interval '24 hours'
        and not (coalesce(g.safe_error_code, '') = any (private.vady_user_failure_codes()))
        and not (g.safe_error_code = 'NOT_FOUND'
                 and exists (select 1 from private.catalog_generation_intents as intent
                             join public.team_materials as source
                               on source.id = intent.video_material_id and source.team_id = intent.team_id
                             where intent.id = g.intent_id and source.lifecycle = 'trashed'))
  )
  select f.cause, 'space:' || f.team_id::text, f.team_id,
         jsonb_build_object('ids', (pg_catalog.array_agg(f.id order by f.id))[1:10]),
         min(f.at)
  from failed as f
  group by f.cause, f.team_id
$$;

commit;
