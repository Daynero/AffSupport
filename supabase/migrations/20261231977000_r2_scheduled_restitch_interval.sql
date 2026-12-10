-- A scheduled round re-stitches an R2 catalog at most once in 24 hours, and only when something
-- changed since the catalog was last re-stitched.
--
-- 20261231973000 lets a round the schedule opened re-stitch as a person's round does. A catalog
-- updated every half hour would then have every variation made again 48 times a day: the
-- member's computer never rests, and each time the space gains the size of the catalog's videos
-- (the old ones go to the trash, 20261231976000). The owner's decision of 2026-12-10 (Fleur):
--
-- (a) A round the schedule opened re-stitches a catalog at most once in the interval below,
--     counted from the end of the catalog's last successful re-stitch — a person's or the
--     schedule's. The other scheduled rounds write texts, prices and pictures only: no set is
--     asked for, no spare is taken, the round ends «partial» with
--     `_videoKeptReason = 'RESTITCH_INTERVAL'`.
--     One addition in the same spirit: a scheduled re-stitch that failed for good (a variation
--     out of tries, `_restitchFailedAt`, 20261231975000) is not asked for again within the
--     interval either. Without it a catalog whose re-stitch cannot be made would have its
--     computer try three times at every slot.
-- (b) When nothing changed since the last re-stitch, a scheduled round does not re-stitch at
--     all, however long ago that was: `_videoKeptReason = 'RESTITCH_UNCHANGED'`.
--     «Changed» is any of:
--       1. the round adds products: «add products» is on in its frozen profile and the catalog
--          is below what a catalog of its space may hold (`private.catalog_product_cap`);
--       2. the creatives: a creative was added, removed or put in another place
--          (`_catalogCreatives`, else the catalog's one video), or the file of a creative has
--          other content (`space_objects.content_id`);
--       3. the re-stitch profile: the number of variations a creative gets
--          (`videoVariantCount` spread over the creatives by their rows,
--          `private.catalog_r2_round_segments`), or the re-stitch settings of the person whose
--          computer would make it (`private.effective_restitch_defaults_json`: screens, pools,
--          durations — a saved change moves its `updatedAt`);
--       4. nothing is known of the last re-stitch: the catalog was never re-stitched by a round,
--          or was before this migration. Such a catalog is re-stitched once and is known since.
--     2 and 3 are one value, the basis (`private.catalog_restitch_basis`), written on the
--     attempt as `_restitchBasis` when a round is let to re-stitch and compared with the one of
--     the last attempt that ended with `videoReplaced = true`. Texts, prices, pictures, links and
--     the schedule itself are not a change: they need no new video.
-- (c) The interval is one value on the server, changed without a release:
--       update private.catalog_video_r2_config
--          set scheduled_restitch_interval = interval '12 hours' where singleton;
--     `private.catalog_scheduled_restitch_interval()` reads it (24 hours when the row is
--     missing). Neither the agent nor the edge function knows the number.
--
-- A person's round («manual», «retry») is not limited by any of this: it only writes its basis.
-- A round under a held publication is left to 20261231973000's own note. Drive spaces are not
-- touched.
--
-- How: the decision is made once per round, where its sets are asked for
-- (`private.queue_catalog_r2_round_sets`, before anything else) and again before every claim for
-- a round that has none yet (`private.settle_scheduled_catalog_restitches`). A round that keeps
-- its video gets `_videoDeferredAt` and the reason through `private.defer_catalog_r2_round`
-- (20261231973000) — the keys of the video deadline, so `catalog_r2_round_sets_wanted` already
-- refuses it; `private.catalog_r2_spare_takes_video` learns the same here. Sets kept in the
-- making by an earlier round are left as they are. A round of several creatives that keeps its
-- video adds no products (20261231974000, asked where the claim hands the round out).
-- Should the decision fail, it is recorded (`catalog_restitch_settle`) and the round re-stitches
-- as before this migration.
--
-- Order: after 20261231974000 and 20261231975000. Changes to existing functions are exact
-- replacements of anchored fragments found in the live body; each leaves the replacements of
-- 20261231973000 and 20261231974000 whole. Applying it twice changes nothing. Forward-only;
-- ROLLBACK.md names the reverse steps.
begin;

do $need$
begin
  if to_regprocedure('private.defer_catalog_r2_round(uuid,text,timestamptz,boolean)') is null
     or to_regprocedure('private.claimed_catalog_r2_round_grows(uuid,boolean)') is null
     or to_regprocedure('private.defer_failed_catalog_r2_round(uuid,text)') is null
     or to_regprocedure('private.catalog_product_cap(uuid)') is null then
    raise exception 'MIGRATION_ORDER: 20261231977000 applies after 20261231974000 and 20261231975000';
  end if;
end $need$;

create function private.patch_function_1231977(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  -- Applied already: this very replacement is in the body.
  if pg_catalog.strpos(d, p_replace) > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231977_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- 1. The one value ------------------------------------------------------------------------------------

alter table private.catalog_video_r2_config
  add column if not exists scheduled_restitch_interval interval not null default interval '24 hours';

create or replace function private.catalog_scheduled_restitch_interval()
returns interval language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select config.scheduled_restitch_interval from private.catalog_video_r2_config as config where config.singleton),
    interval '24 hours');
$$;

-- 2. What a re-stitch is made from --------------------------------------------------------------------

-- The creatives in their order, the content of each one's file, the variations each gets, and
-- the re-stitch settings of the person whose computer would make it (the owner's when no
-- computer could).
create or replace function private.catalog_restitch_basis(p_catalog uuid)
returns text language sql stable security definer set search_path = '' as $$
  select encode(sha256(convert_to(jsonb_build_object(
      'creatives', coalesce((
        select jsonb_agg(jsonb_build_array(segment.material_id, object.content_id, segment.variant_count)
                         order by segment.segment)
        from private.catalog_r2_round_segments(p_catalog) as segment
        left join public.team_materials as material
          on material.id = segment.material_id and material.team_id = catalog.team_id
        left join public.space_objects as object
          on object.id = material.space_object_id and object.team_id = material.team_id), '[]'::jsonb),
      'settings', private.effective_restitch_defaults_json(
        catalog.team_id, coalesce(private.catalog_r2_round_actor(p_catalog), team.owner_id))
    )::text, 'UTF8')), 'hex')
  from public.team_product_catalogs as catalog
  join public.teams as team on team.id = catalog.team_id
  where catalog.material_id = p_catalog;
$$;

-- The catalog's last successful re-stitch before a moment: when it ended and what it was made
-- from (null for a re-stitch older than this migration).
create index if not exists team_catalog_update_attempts_restitched
  on public.team_catalog_update_attempts (catalog_material_id, started_at desc)
  where (actual_changes ->> 'videoReplaced') = 'true';

create or replace function private.catalog_last_restitch(p_catalog uuid, p_before timestamptz)
returns table (restitched_at timestamptz, basis text)
language sql stable security definer set search_path = '' as $$
  select coalesce(attempt.ended_at, attempt.started_at), attempt.actual_changes ->> '_restitchBasis'
  from public.team_catalog_update_attempts as attempt
  where attempt.catalog_material_id = p_catalog
    and (attempt.actual_changes ->> 'videoReplaced') = 'true'
    and attempt.started_at < p_before
  order by attempt.started_at desc
  limit 1;
$$;

-- 3. The decision -------------------------------------------------------------------------------------

-- Why a round the schedule opened keeps its video this time; null when it may re-stitch.
create or replace function private.scheduled_restitch_stays(p_attempt uuid, p_basis text)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when last.restitched_at > clock_timestamp() - lim.value then 'RESTITCH_INTERVAL'
    when exists (
      select 1 from public.team_catalog_update_attempts as failed
      where failed.catalog_material_id = attempt.catalog_material_id
        and failed.started_at > clock_timestamp() - lim.value and failed.started_at < attempt.started_at
        and failed.trigger_kind = 'schedule' and failed.actual_changes ? '_restitchFailedAt') then 'RESTITCH_INTERVAL'
    when last.basis is not null and last.basis = p_basis
         and not (coalesce((attempt.profile_snapshot ->> 'growProducts')::boolean, profile.grow_products, false)
                  and catalog.product_count < private.catalog_product_cap(attempt.team_id)) then 'RESTITCH_UNCHANGED'
  end
  from public.team_catalog_update_attempts as attempt
  join public.team_catalog_update_profiles as profile on profile.catalog_material_id = attempt.catalog_material_id
  join public.team_product_catalogs as catalog on catalog.material_id = attempt.catalog_material_id
  cross join lateral (select private.catalog_scheduled_restitch_interval() as value) as lim
  left join lateral private.catalog_last_restitch(attempt.catalog_material_id, attempt.started_at) as last on true
  where attempt.attempt_id = p_attempt and attempt.trigger_kind = 'schedule';
$$;

-- Made once for the round open on the catalog: a scheduled round that keeps its video is told
-- so (the reason is returned), any other round that re-stitches gets its basis written.
create or replace function private.settle_catalog_restitch(p_catalog uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare a record; v_basis text; v_reason text;
begin
  select attempt.attempt_id, attempt.trigger_kind into a
  from public.team_catalog_updater_items as item
  join public.team_catalog_update_profiles as profile on profile.catalog_material_id = item.catalog_material_id
  join public.team_catalog_update_attempts as attempt
    on attempt.catalog_material_id = item.catalog_material_id and attempt.round_due_at = item.round_due_at
  where item.catalog_material_id = p_catalog and item.round_due_at is not null
    and private.space_is_r2(item.team_id)
    and attempt.result = 'running'
    and coalesce((attempt.profile_snapshot ->> 'restitch')::boolean, profile.restitch)
    and not (coalesce(attempt.actual_changes, '{}'::jsonb) ?| array['_restitchBasis', '_videoDeferredAt'])
    -- A publication a person holds has its own word (20261231973000).
    and not exists (
      select 1 from private.catalog_video_publication_policies as held
      where held.catalog_material_id = p_catalog and held.mode = 'held')
    and exists (select 1 from private.catalog_r2_round_segments(p_catalog));
  if a.attempt_id is null then return null; end if;

  v_basis := private.catalog_restitch_basis(p_catalog);
  if a.trigger_kind = 'schedule' then
    v_reason := private.scheduled_restitch_stays(a.attempt_id, v_basis);
    if v_reason is not null then
      -- The lock order of the video deadline: the item, then the attempt.
      perform 1 from public.team_catalog_updater_items where catalog_material_id = p_catalog for update;
      perform private.defer_catalog_r2_round(a.attempt_id, v_reason, null, null);
      return v_reason;
    end if;
  end if;
  update public.team_catalog_update_attempts
     set actual_changes = coalesce(actual_changes, '{}'::jsonb) || jsonb_build_object('_restitchBasis', v_basis)
   where attempt_id = a.attempt_id and result = 'running';
  return null;
end;
$$;

-- Before every claim: a round that re-stitches and has no decision yet (it was opened by a path
-- that asked for no sets). One failing catalog does not hold the claim of the rest.
create or replace function private.settle_scheduled_catalog_restitches()
returns void language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in
    select item.catalog_material_id
    from public.team_catalog_updater_items as item
    join public.team_catalog_update_profiles as profile on profile.catalog_material_id = item.catalog_material_id
    join public.team_catalog_update_attempts as attempt
      on attempt.catalog_material_id = item.catalog_material_id and attempt.round_due_at = item.round_due_at
    where item.round_due_at is not null
      and attempt.result = 'running'
      and coalesce((attempt.profile_snapshot ->> 'restitch')::boolean, profile.restitch)
      and not (coalesce(attempt.actual_changes, '{}'::jsonb) ?| array['_restitchBasis', '_videoDeferredAt'])
      and private.space_is_r2(item.team_id)
  loop
    begin
      perform private.settle_catalog_restitch(r.catalog_material_id);
    exception when others then
      perform private.note_settle_row_failure('catalog_restitch_settle', r.catalog_material_id, sqlstate, sqlerrm);
    end;
  end loop;
end;
$$;

revoke all on function private.catalog_scheduled_restitch_interval() from public, anon, authenticated, service_role;
revoke all on function private.catalog_restitch_basis(uuid) from public, anon, authenticated, service_role;
revoke all on function private.catalog_last_restitch(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function private.scheduled_restitch_stays(uuid, text) from public, anon, authenticated, service_role;
revoke all on function private.settle_catalog_restitch(uuid) from public, anon, authenticated, service_role;
revoke all on function private.settle_scheduled_catalog_restitches() from public, anon, authenticated, service_role;

-- 4. Where it is asked --------------------------------------------------------------------------------

-- Where a round's sets are asked for, before anything else is decided about them.
select private.patch_function_1231977(
  'private.queue_catalog_r2_round_sets(uuid)'::regprocedure,
  $find$  if v_team is null or not private.space_is_r2(v_team) then return; end if;$find$,
  $repl$  if v_team is null or not private.space_is_r2(v_team) then return; end if;
  -- 20261231977000: a scheduled round re-stitches at most once in the server's interval, and
  -- only when something changed since the last re-stitch.
  begin
    perform private.settle_catalog_restitch(p_catalog);
  exception when others then
    perform private.note_settle_row_failure('catalog_restitch_settle', p_catalog, sqlstate, sqlerrm);
  end;$repl$);

-- A catalog of one video and one variation takes a spare made ahead: not in such a round.
select private.patch_function_1231977(
  'private.catalog_r2_spare_takes_video(uuid)'::regprocedure,
  $find$      and private.catalog_multi_creative_kind(p_catalog) is null$find$,
  $repl$      and private.catalog_multi_creative_kind(p_catalog) is null
      -- 20261231977000: not a scheduled round that keeps its video this time.
      and not (attempt.trigger_kind = 'schedule'
               and coalesce(attempt.actual_changes ? '_videoDeferredAt', false))$repl$);

-- Before the held note of 20261231973000, whose own replacement stays whole in the body.
select private.patch_function_1231977(
  'public.service_claim_catalog_updater_items(text,integer,integer)'::regprocedure,
  $find$  -- 20261231973000: a publication held after an R2 round opened is noted before the claim.
  select private.note_held_catalog_r2_rounds();$find$,
  $repl$  -- 20261231977000: a scheduled round that keeps its video this time is told so before the claim.
  select private.settle_scheduled_catalog_restitches();
  -- 20261231973000: a publication held after an R2 round opened is noted before the claim.
  select private.note_held_catalog_r2_rounds();$repl$);

drop function private.patch_function_1231977(regprocedure, text, text);

commit;
