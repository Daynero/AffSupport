-- Takes 20270421110000 back: the check of 20261231996970, then the function only it called.
begin;
set local lock_timeout = '1950ms';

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

drop function if exists private.vady_r2_copy_needed(private.catalog_video_r2_copies);
commit;
