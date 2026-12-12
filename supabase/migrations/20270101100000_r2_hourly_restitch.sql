-- A scheduled round of an R2 catalog may re-stitch at every slot of its schedule, one hour at the
-- soonest, without two re-stitches of one catalog running over each other.
--
-- 20261231994000 held a scheduled re-stitch to once in 24 hours (`scheduled_restitch_interval`)
-- and counted the interval from the END of the catalog's last re-stitch. Set to one hour it
-- would still pass over every second slot: a slot an hour after the previous round's start comes
-- 50 minutes after that re-stitch ended. The owner's decision of 2026-12-12: the limit is the
-- catalog's own schedule (a whole number of hours, an hour at least,
-- `private.catalog_updater_interval`), not a second clock beside it.
--
-- 1. The limit. `scheduled_restitch_interval` becomes zero (default and fallback too): a catalog
--    that changed since its last re-stitch re-stitches at its next slot. It is the same server
--    value and still changes without a release (`update private.catalog_video_r2_config set
--    scheduled_restitch_interval = interval '12 hours' where singleton`); a value set by hand is
--    left alone. RESTITCH_UNCHANGED stays: nothing changed, no re-stitch. RESTITCH_INTERVAL stays
--    for a value above zero and for the rule below.
-- 2. A re-stitch that failed for good (`_restitchFailedAt`, 20261231992000) is not asked for again
--    at the very next slot: at least 90 minutes (the longer of the interval and that), so a
--    catalog whose re-stitch cannot be made costs its computer one attempt every second hour at
--    most, not one at every slot.
-- 3. No overlap. A scheduled round that opens while the catalog's earlier sets are still in the
--    making (a set `preparing`, kept by the video deadline for the next round, 20261231990000)
--    and not all made yet (made in the last six hours: a set older than that is a stuck one and
--    is handled as before) asks for nothing and does not wait for them: it writes the table and ends «partial» with
--    `_videoKeptReason = 'RESTITCH_IN_PROGRESS'`. The sets go on. The round that finds them ready
--    takes them. Before this the round waited for them up to 45 minutes and ended
--    `VIDEO_NOT_READY`.
--
-- 4. Storage: a scheduled round that would re-stitch while the space is over 85% full (the
--    trash counts) keeps its video, `RESTITCH_STORAGE_FULL`. Nothing is deleted. Also the
--    manager's row no longer asks for attention for a scheduled round's COMPUTER_SILENT.
--
-- What does not change: a person's round (never limited), the silent computer (COMPUTER_SILENT),
-- a held publication (PUBLICATION_HELD), a failed variation (the variation's own code),
-- the video deadline (VIDEO_NOT_READY): each already ends a scheduled round «partial», never
-- «failed». Drive spaces are not touched. No cron is touched.
--
-- Order: after 20261231994000. Redefines `private.scheduled_restitch_stays` (created there, same
-- signature) whole; applying it twice changes nothing. Forward-only; ROLLBACK.md names the
-- reverse steps.
begin;

do $need$
begin
  if to_regprocedure('private.scheduled_restitch_stays(uuid,text)') is null
     or to_regprocedure('private.catalog_last_restitch(uuid,timestamptz)') is null
     or to_regprocedure('private.catalog_r2_round_sets_ready(uuid)') is null then
    raise exception 'MIGRATION_ORDER: 20270101100000 applies after 20261231994000';
  end if;
end $need$;

-- 1. The one value ------------------------------------------------------------------------------------

alter table private.catalog_video_r2_config
  alter column scheduled_restitch_interval set default interval '0';

update private.catalog_video_r2_config
   set scheduled_restitch_interval = interval '0'
 where singleton and scheduled_restitch_interval = interval '24 hours';

create or replace function private.catalog_scheduled_restitch_interval()
returns interval language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select config.scheduled_restitch_interval from private.catalog_video_r2_config as config where config.singleton),
    interval '0');
$$;
revoke all on function private.catalog_scheduled_restitch_interval() from public, anon, authenticated, service_role;

-- 2. The decision -------------------------------------------------------------------------------------

-- Why a round the schedule opened keeps its video this time; null when it may re-stitch.
create or replace function private.scheduled_restitch_stays(p_attempt uuid, p_basis text)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when last.restitched_at > clock_timestamp() - lim.value then 'RESTITCH_INTERVAL'
    when exists (
      select 1 from public.team_catalog_update_attempts as failed
      where failed.catalog_material_id = attempt.catalog_material_id
        and failed.started_at > clock_timestamp() - greatest(lim.value, interval '90 minutes')
        and failed.started_at < attempt.started_at
        and failed.trigger_kind = 'schedule' and failed.actual_changes ? '_restitchFailedAt') then 'RESTITCH_INTERVAL'
    -- 20270101100000: the catalog's earlier sets are still being made; no second re-stitch.
    when exists (
      select 1 from private.space_catalog_variant_sets as making
      where making.round_catalog_id = attempt.catalog_material_id and making.catalog_material_id is null
        and making.state = 'preparing' and making.created_at < attempt.started_at
        and making.created_at > clock_timestamp() - interval '6 hours')
         -- Sets that are all made wait for a round to swap them in: this round is that round.
         and not private.catalog_r2_round_sets_ready(attempt.catalog_material_id) then 'RESTITCH_IN_PROGRESS'
    when last.basis is not null and last.basis = p_basis
         and not (coalesce((attempt.profile_snapshot ->> 'growProducts')::boolean, profile.grow_products, false)
                  and catalog.product_count < private.catalog_product_cap(attempt.team_id)) then 'RESTITCH_UNCHANGED'
    -- A re-stitch would add videos to a space that is nearly full (trashed bytes count): not now.
    when private.space_capacity_bytes(attempt.team_id) > 0
         and private.space_used_bytes(attempt.team_id) * 100 > private.space_capacity_bytes(attempt.team_id) * 85
      then 'RESTITCH_STORAGE_FULL'
  end
  from public.team_catalog_update_attempts as attempt
  join public.team_catalog_update_profiles as profile on profile.catalog_material_id = attempt.catalog_material_id
  join public.team_product_catalogs as catalog on catalog.material_id = attempt.catalog_material_id
  cross join lateral (select private.catalog_scheduled_restitch_interval() as value) as lim
  left join lateral private.catalog_last_restitch(attempt.catalog_material_id, attempt.started_at) as last on true
  where attempt.attempt_id = p_attempt and attempt.trigger_kind = 'schedule';
$$;
revoke all on function private.scheduled_restitch_stays(uuid, text) from public, anon, authenticated, service_role;

-- 3. A scheduled round's silent computer is no call for attention ---------------------------------------
-- The manager's row says «the computer does not answer» (needs attention) only for a round a person
-- started; a round the schedule opened (hourly, nobody watching) leaves the row calm. The history
-- of the attempt still says it. Same body as 20261231934500 + 20261231981000, one condition added.
create or replace function private.catalog_video_kept_note(p_team uuid, p_catalog uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case
    when a.result = 'partial' and a.actual_changes ->> '_videoKeptReason' = 'PUBLICATION_HELD' then
      jsonb_build_object('reason', 'PUBLICATION_HELD')
    when a.result = 'partial' and a.actual_changes ->> '_videoKeptReason' = 'COMPUTER_SILENT'
      and not (a.trigger_kind = 'schedule' and private.space_is_r2(p_team))
      -- Only while the computer stays silent.
      and not coalesce((
        select private.catalog_executor_last_seen(p_team, n.actor_id, null) > a.ended_at
        from private.catalog_variant_round_snapshots as n where n.attempt_id = a.attempt_id),
        (select private.catalog_executor_last_seen(p_team, private.catalog_r2_round_actor(p_catalog), null) > a.ended_at
          where private.space_is_r2(p_team)),
        false) then
      jsonb_strip_nulls(jsonb_build_object('reason', 'COMPUTER_SILENT',
        'computerSeenAt', a.actual_changes ->> '_computerSeenAt'))
  end
  from (select x.attempt_id, x.result, x.actual_changes, x.ended_at, x.trigger_kind
          from public.team_catalog_update_attempts as x
         where x.catalog_material_id = p_catalog and x.team_id = p_team
         order by x.started_at desc limit 1) as a
$$;
revoke all on function private.catalog_video_kept_note(uuid, uuid) from public, anon, authenticated, service_role;

commit;
