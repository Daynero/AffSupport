-- Vady: a round that kept the video on purpose is not a failure; R2 has no restitch job to blame.
--
-- Production, 2026-12-12 (fleur/catalog-flow/vady-findings-2026-12-12.md #2, #1):
--
-- 1. Since 20261231994000 a scheduled round of an R2 catalog re-stitches at most once in 24 hours
--    and only on a change. A round that keeps the video for that reason ends `partial` by design
--    with `actual_changes._videoKeptReason` = one of seven neutral reasons
--    (private.vady_neutral_kept_reasons(): RESTITCH_IN_PROGRESS, RESTITCH_UNCHANGED, RESTITCH_INTERVAL,
--    COMPUTER_SILENT, VIDEO_NOT_READY, PUBLICATION_HELD, RESTITCH_STORAGE_FULL; the list lives in
--    one function a later migration replaces); rounds may run hourly. A variation's re-stitch
--    failure (`actual_changes._restitchFailedAt`, with its code) keeps the round a failure whatever
--    its reason. The tail of attempts that
--    C05 and C17 read (`private.vady_catalog_failure_tails`) counted any `partial` as a failure and
--    only `success` as the last success, so an R2 catalog without changes would be reported
--    "video not refreshed for a day" for good. Now such a round is neither a failure nor a
--    `partial_24h`, and it counts as a success for "last success". A round without the key, or with
--    any other reason, is read as before. (A round with no
--    `actual_changes` at all is a null, so the key is read through coalesce: `not (null)` would
--    otherwise drop the round from the tail.)
--
-- 2. C17's cause 'partial:no_restitch_job' says the restitch job is missing. An R2 space has no
--    `catalog_restitch_jobs` by design, so for `storage_backend = 'r2'` the cause is
--    'partial:no_video_replacement' (it makes no claim about jobs). Drive keeps its keys. A finding
--    open under the old R2 cause clears on the next pass and the new cause opens its own.
--
-- Additive: two functions of the neutral reasons and two `create or replace function` with the same signatures; nothing is dropped or
-- renamed. Rollback: ROLLBACK.md.
begin;

-- The reasons a round may keep the video for without anything being wrong (the re-stitch flow's
-- own list, 2026-12-12): the re-stitch is under way (RESTITCH_IN_PROGRESS), nothing changed
-- (RESTITCH_UNCHANGED), not due yet (RESTITCH_INTERVAL, after a failed re-stitch), the computer
-- is silent (COMPUTER_SILENT: an offline computer is the person's), the video is not ready
-- (VIDEO_NOT_READY), the publication is held (PUBLICATION_HELD), the space is nearly full
-- (RESTITCH_STORAGE_FULL). A later migration replaces only this function.
create or replace function private.vady_neutral_kept_reasons()
returns text[] language sql immutable set search_path = '' as $$
  select array['RESTITCH_IN_PROGRESS', 'RESTITCH_UNCHANGED', 'RESTITCH_INTERVAL', 'COMPUTER_SILENT',
               'VIDEO_NOT_READY', 'PUBLICATION_HELD', 'RESTITCH_STORAGE_FULL']::text[]
$$;

-- A partial round of a kept video that is a norm: its reason is neutral and no variation carries
-- a re-stitch failure (`_restitchFailedAt`, with its code). A real failure with a neutral reason
-- is still a failure.
create or replace function private.vady_round_kept_neutral(p_result text, p_changes jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select p_result = 'partial'
     and coalesce(p_changes ->> '_videoKeptReason', '') = any (private.vady_neutral_kept_reasons())
     and not coalesce(p_changes ? '_restitchFailedAt', false)
$$;

revoke all on function private.vady_neutral_kept_reasons(), private.vady_round_kept_neutral(text, jsonb)
  from public, anon, authenticated, service_role;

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
  ) as tail
  where tail.fails > 0
    and private.vady_catalog_live(item.catalog_material_id, item.team_id)
$$;

create or replace function private.vady_check_catalog_video_not_refreshed()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select case when space.storage_backend = 'r2' then 'partial:no_video_replacement'
              else 'partial:' || case when job.state is null then 'no_restitch_job'
                                      else private.vady_key(job.state) end end,
         'catalog:' || t.catalog_material_id::text,
         t.team_id,
         jsonb_build_object(
           'last_success_at', t.last_success_at,
           'restitch_job_state', job.state,
           'restitch_job_error', job.last_error_code,
           'only_partial', t.partials = t.fails),
         coalesce(t.last_success_at, t.first_fail_at)
  from private.vady_catalog_failure_tails() as t
  left join public.teams as space on space.id = t.team_id
  left join private.catalog_restitch_jobs as job on job.catalog_material_id = t.catalog_material_id
  where private.vady_catalog_video_stale(t.restitch, t.last_success_at, t.partial_24h)
$$;

commit;
