-- Vady: the catalog watchdog's checks of links, videos and the desktop's work
-- (fleur/catalog-flow/WATCHDOG.md C07, C08, C09).
--
-- Production, 2026-12-02 … 12-10: four scheduled link publications of one space were closed as
-- blocked/stale_job on 12-02 and nothing published them again — the catalogs stayed without links
-- for seven and a half days. A video set waited `preparing` for 28 days. Twelve catalogs had work
-- for the desktop agent that it did not take: one space had no agent on line, eleven had a live
-- agent and a restitch queue blocked behind a leased job.
--
--   catalog.publication_overdue     C07  links were due (scheduled + 15 min, immediate + 30 min) and
--                                        are not published; or the delivery was never verified
--   catalog.video_work_unfinished   C08  a video set, a round's video request, a video replacement
--                                        or an R2 copy that does not reach its end
--   catalog.agent_work_waiting      C09  work for the desktop agent that no agent takes: the agent is
--                                        off line, or alive and the queue is blocked
--
-- C08's «legacy restitch queue overdue» is C09's: a queued restitch job is the desktop's work, and
-- why it waits (no agent, a blocked queue) is the useful half of it. Every subject is a live catalog
-- (its sheet and video not in the trash) or, for a video set that belongs to no catalog, its space.
-- C09 reads the claim blockers (private.catalog_restitch_job_blockers) only for the catalogs it
-- reports, never for every catalog — the analytics view that does it for all takes 10–20 s.
-- No index is added; all tables read here are small. No healer (phase 4). Rollback: ROLLBACK.md.
begin;

-- C07 ---------------------------------------------------------------------------------------------
create function private.vady_check_catalog_publication_overdue()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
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
$$;

-- C08 ---------------------------------------------------------------------------------------------
create function private.vady_check_catalog_video_work_unfinished()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with stuck as (
    select 'video_set_' || private.vady_key(s.state) as cause, s.team_id, s.catalog_material_id,
           s.id as object_id, s.updated_at as since
    from private.catalog_video_sets as s
    where s.state not in ('ready', 'canceled')
      and s.updated_at < pg_catalog.clock_timestamp() - interval '2 hours'
    union all
    select 'round_video_request', r.team_id, r.catalog_material_id, r.request_id, r.created_at
    from private.catalog_updater_variant_requests as r
    left join private.catalog_video_sets as s on s.id = r.set_id
    join public.team_catalog_update_attempts as a on a.attempt_id = r.attempt_id
    where r.canceled_at is null
      and coalesce(s.state, 'accepted') not in ('ready', 'canceled')
      and r.created_at < pg_catalog.clock_timestamp() - interval '2 hours'
      and a.result in ('running', 'unknown')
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
create function private.vady_check_catalog_agent_work_waiting()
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

revoke all on function private.vady_check_catalog_publication_overdue(),
  private.vady_check_catalog_video_work_unfinished(), private.vady_check_catalog_agent_work_waiting()
  from public, anon, authenticated, service_role;

insert into private.vady_classes (class, area, title_uk, check_fn, severity) values
  ('catalog.publication_overdue', 'catalogs',
   'Посилання каталогу мали опублікуватися і не опубліковані', 'vady_check_catalog_publication_overdue', 3),
  ('catalog.video_work_unfinished', 'restitch',
   'Відео каталогу (набір, заміна, копія R2) не доходить до кінця', 'vady_check_catalog_video_work_unfinished', 2),
  ('catalog.agent_work_waiting', 'agent',
   'Робота для Soty на комп''ютері чекає, і її ніхто не бере', 'vady_check_catalog_agent_work_waiting', 2);

commit;
