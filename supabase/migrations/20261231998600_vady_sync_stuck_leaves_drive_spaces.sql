-- Vady: Drive spaces are left out of catalog.sync_stuck.
--
-- Google-space sync is being switched off for the 1.8.5 package: the pending incremental tasks of
-- every Drive space stop moving, so after 30 minutes this check would report `no_progress`,
-- `lease_expired` or `no_progress_runs` for each of them for good. As with the other classes of
-- 20261231997000, a space with `storage_backend = 'drive'` is not reported (the test is
-- private.vady_drive_space, not the switch-off function of the sync migration, so nothing here
-- depends on that migration's order). R2 spaces are read as before. Findings already open for
-- Drive subjects clear on the next pass by the ordinary rule. The body is the last definition
-- (20261231925000) plus that one condition.
--
-- Additive: one `create or replace function`, same signature. Rollback: ROLLBACK.md.
begin;

create or replace function private.vady_check_catalog_sync_stuck()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with stuck as (
    select s.*,
           case when s.no_progress_runs >= 5 then 'no_progress_runs'
                when s.lease_expires_at < pg_catalog.clock_timestamp() - interval '5 minutes'
                  and coalesce(s.next_attempt_at, '-infinity') < pg_catalog.clock_timestamp() - interval '5 minutes'
                  then 'lease_expired'
                else 'no_progress' end as cause
    from public.analytics_catalog_sync_jobs as s
    where s.state not in ('succeeded', 'canceled', 'failed')
      and (coalesce(s.last_progress_at, s.updated_at) < pg_catalog.clock_timestamp() - interval '30 minutes'
        or (s.lease_expires_at < pg_catalog.clock_timestamp() - interval '5 minutes'
            and coalesce(s.next_attempt_at, '-infinity') < pg_catalog.clock_timestamp() - interval '5 minutes')
        or s.no_progress_runs >= 5)
  )
  select st.cause, 'space:' || st.team_id::text, st.team_id,
         jsonb_build_object('ids', (pg_catalog.array_agg(st.job_id order by st.job_id))[1:10],
                            'kinds', to_jsonb(pg_catalog.array_agg(distinct st.job_kind)),
                            'codes', to_jsonb(pg_catalog.array_agg(distinct private.vady_key(st.last_error_code)))),
         min(coalesce(st.last_progress_at, st.updated_at))
  from stuck as st
  -- Google-space sync is being switched off (1.8.5): its pending tasks stop moving by design.
  where not private.vady_drive_space(st.team_id)
  group by st.cause, st.team_id
$$;

commit;
