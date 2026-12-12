-- Vady: Drive spaces are frozen, so four classes stop reporting them.
--
-- Owner decision 2026-12-05 ("Google-простори заморожені"): new spaces are R2 only, Drive is not
-- repaired, what is broken there is switched off. The first production run of Vady (2026-12-12,
-- fleur/catalog-flow/vady-findings-2026-12-12.md #4-#6, #8, #11, #12) held a dozen findings
-- that were only Drive leftovers: a generation `reserved` since 26.11, a video set `preparing`
-- since 12.11, restitch jobs queued for weeks in a space without an agent, attachment cleanups
-- waiting in a test space. Nobody is going to act on them.
--
-- A Drive space (`public.teams.storage_backend = 'drive'`) is left out of
--
--   catalog.creation_stuck          (quick rows and generations)
--   catalog.video_work_unfinished
--   catalog.trash_operation_stuck   (every action, task_cleanup included)
--   catalog.agent_work_waiting
--
-- Nothing is written or deleted: the four checks simply stop returning the subjects of Drive
-- spaces, so a finding already open for such a subject clears on the next pass by the ordinary
-- rule (a subject that is gone is cleared, a finding without subjects is cleared). The other
-- classes (rounds, publication, reconciliation, ...) still read Drive spaces. Everything else in
-- the four bodies is the last definition (20261231925000 and 20261231929700) unchanged.
--
-- Additive: a helper function and four `create or replace function` with the same signatures.
-- Rollback: ROLLBACK.md.
begin;

create function private.vady_drive_space(p_team uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.teams as space
                 where space.id = p_team and space.storage_backend = 'drive')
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
  group by s.cause, s.team_id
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
  group by sc.cause, sc.subject, sc.team_id
$$;

create or replace function private.vady_check_catalog_trash_operation_stuck()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select private.vady_key(o.action) || ':' || private.vady_key(o.state),
         'space:' || o.team_id::text,
         o.team_id,
         jsonb_build_object('ids', (pg_catalog.array_agg(o.id order by o.id))[1:10],
                            'codes', to_jsonb(pg_catalog.array_agg(distinct private.vady_key(o.code))),
                            'count_band', case when count(*) >= 10 then '10+' when count(*) >= 2 then '2+' else '1' end),
         min(o.updated_at)
  from public.analytics_workspace_operations as o
  where o.state in ('unknown', 'partial', 'attention', 'waiting', 'pending', 'running', 'trashed')
    and o.updated_at < pg_catalog.clock_timestamp() - interval '30 minutes'
    and o.updated_at > pg_catalog.clock_timestamp() - interval '14 days'
    and not private.vady_drive_space(o.team_id)
  group by o.action, o.state, o.team_id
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

revoke all on function private.vady_drive_space(uuid) from public, anon, authenticated, service_role;

commit;
