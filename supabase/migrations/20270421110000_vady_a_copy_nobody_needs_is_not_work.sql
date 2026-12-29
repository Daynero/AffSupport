-- Vady: a public copy nobody needs any more is not unfinished work.
--
-- Finding 76e72ff6, production 2026-12-28 23:06:41 UTC: the copy of a video was planned, and the video
-- was no longer active 23 seconds later, when the server came for it. The copy ended for good as
-- `failed` (VIDEO_R2_SOURCE_UNAVAILABLE, no attempt spent), which is right: there is nothing to copy
-- and no catalog linked it. The check counted every failed copy of the last 24 hours, so the owner was
-- told of work nobody can or needs to finish.
--
-- `r2_copy_failed` now leaves out a copy nobody needs (`private.vady_r2_copy_needed`: no catalog and no
-- launch asks for it, uses it or is being made from it) that
--   * was called off (VIDEO_R2_CANCELED), or
--   * lost its video: the refusal says so and the file itself is not active in the database.
-- Told as before: a copy anybody needs, a copy whose video is still there, and every other code of
-- failure, an unknown one and none included.
--
-- One new function; the check otherwise as 20261231996970 left it, same signature, no data touched. A
-- finding open for such a copy clears on the next pass by the ordinary rule. Reverse steps in ROLLBACK.md.

set local lock_timeout = '1950ms';

create function private.vady_r2_copy_needed(c private.catalog_video_r2_copies)
returns boolean language sql stable security definer set search_path = '' as $$
  select c.requested_by_catalog is not null
    or exists (select 1 from private.catalog_video_r2_uses as u where u.copy_id = c.id)
    -- The video of a catalog, or the one its updater made for it.
    or exists (select 1 from public.team_product_catalogs as p
               join public.team_materials as sheet on sheet.id = p.material_id and sheet.lifecycle = 'active'
               where p.team_id = c.team_id and p.video_material_id = c.source_material_id)
    or exists (select 1 from public.team_catalog_restitch_copies as r
               join public.team_materials as sheet on sheet.id = r.catalog_material_id and sheet.lifecycle = 'active'
               where r.material_id = c.source_material_id and r.role <> 'retired')
    -- A variation: of a catalog that is there, or of one still being created.
    or exists (select 1 from private.space_catalog_variants as v
               join private.space_catalog_variant_sets as s on s.id = v.set_id and s.state <> 'canceled'
               left join public.team_materials as sheet on sheet.id = s.catalog_material_id
               where v.output_material_id = c.source_material_id
                 and (s.catalog_material_id is null or sheet.lifecycle = 'active'))
    -- A publication that carries these bytes (as private.catalog_video_r2_unwanted asks).
    or exists (select 1 from private.catalog_video_r2_preferences as pref
               join public.team_materials as sheet
                 on sheet.id = pref.catalog_material_id and sheet.lifecycle = 'active'
               join private.catalog_video_publication_jobs as j
                 on j.catalog_material_id = pref.catalog_material_id and j.state <> 'superseded'
               cross join lateral private.catalog_video_r2_cell_sources(j.id) as cell
               where pref.team_id = c.team_id and pref.enabled and cell.source_version = c.source_version)
    -- A catalog being created from it, by a person or by a launch; or a launch that keeps it.
    or exists (select 1 from private.catalog_generation_intents as i
               where i.team_id = c.team_id and i.video_material_id = c.source_material_id
                 and i.state not in ('registered', 'cleanup_pending', 'canceled'))
    or private.launch_output_retained(c.team_id, c.source_material_id)
$$;

revoke all on function private.vady_r2_copy_needed(private.catalog_video_r2_copies)
  from public, anon, authenticated, service_role;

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
      -- Nobody's loss: called off, or its video is gone; and no catalog or launch needs it.
      and not (c.last_error is not null
        and (c.last_error = 'VIDEO_R2_CANCELED'
          or (c.last_error = 'VIDEO_R2_SOURCE_UNAVAILABLE'
            and not exists (select 1 from public.team_materials as m
                            where m.id = c.source_material_id and m.lifecycle = 'active')))
        and not private.vady_r2_copy_needed(c))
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
