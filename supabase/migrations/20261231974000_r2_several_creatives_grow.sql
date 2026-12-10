-- An R2 catalog of several video creatives adds products in the round that re-stitches them.
--
-- Until now such a catalog never grew: the profile refused «add products»
-- (20261221140000), the round's worker refused a swap that grows (20261231840000 let one creative
-- grow), and a round that grew another way would have put every new row into the last creative's
-- block, with that creative's video.
--
-- The rule: several creatives add products only together with their re-stitches. The round's
-- worker (same commit) gives the new rows to the creatives in turn — row number n, counted from 0
-- over the catalog's life, goes to creative n mod (creatives), so over the rounds every creative
-- gains as many products as the others — and each new row takes a new video of its own creative
-- from the swap (20261231830000). The same catalog and the same count spread the same way, so a
-- round tried again writes what its first try would have. The catalog never passes what a
-- catalog of its space may hold (`private.catalog_product_cap`: 2 500 in R2); at that number the
-- round re-stitches and adds nothing.
--
-- What changes, in an R2 space only:
-- 1. `public.patch_team_catalog_update_profile` accepts `growProducts: true` for a catalog of
--    several videos while re-stitching is on (in the same patch or already), and turns «add
--    products» off when a patch turns re-stitching off. Pictures and Drive stay refused.
-- 2. `private.catalog_r2_round_sets_wanted`: a round that adds products re-stitches whatever the
--    number of creatives (20261231840000 allowed one).
-- 3. Such a round cannot be written without its sets (`private.catalog_r2_round_needs_its_sets`),
--    as a Drive round that adds products cannot be written without its own set
--    (20261231934700). The claim leaves it alone until they are ready, and the video deadline of
--    20261231973000 does not release it for the ordinary write. It ends there, `failed`, by the
--    verdict of 20261231934700, through the same `private.close_catalog_variant_round`:
--    * its computer showed no life for 3 minutes: `_videoKeptReason = 'COMPUTER_SILENT'`,
--      `_computerSeenAt`, and the code the computer reported, else AGENT_STALLED, or
--      AGENT_REQUIRED when the space has no background work at all — after 10 minutes of a
--      scheduled round, 30 of a person's own;
--    * its computer works and 45 minutes (a person's own: 2 hours) were not enough:
--      `_videoKeptReason = 'VIDEO_NOT_READY'`, PROCESS_FAILED.
-- 4. Under a publication a person holds the new video is forbidden, so such a round adds
--    nothing: its frozen profile gets `growProducts: false` where the hold is noted
--    (20261231973000: when the sets are asked for, and before every claim), and it ends
--    «partial» with `_videoKeptReason = 'PUBLICATION_HELD'`.
--
-- Either part alone is safe. An older worker refuses a swap that grows several creatives
-- ('growth') and the round fails with MULTI_CREATIVE_UNSUPPORTED — but nobody can turn «add
-- products» on for such a catalog before the web that offers it. An older database offers no
-- growth to such a catalog at all.
--
-- Order: after 20261231973000, whose functions it changes; it stops with MIGRATION_ORDER without
-- it. `public.patch_team_catalog_update_profile` and `private.catalog_r2_round_sets_wanted` are
-- changed by exact replacement of anchored fragments found in the live body: a definition that
-- moved fails loudly here. Applying it twice changes nothing. Forward-only; ROLLBACK.md names
-- the reverse steps.
begin;

do $need$
begin
  if to_regprocedure('private.catalog_r2_round_awaits_sets(uuid)') is null
     or to_regprocedure('private.note_catalog_r2_round_video_kept(uuid)') is null
     or to_regprocedure('private.catalog_r2_round_member(uuid)') is null then
    raise exception 'MIGRATION_ORDER: 20261231974000 applies after 20261231973000';
  end if;
end $need$;

create function private.patch_function_1231974(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  -- Applied already: this very replacement is in the body.
  if pg_catalog.strpos(d, p_replace) > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231974_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- 1. Who may add products ----------------------------------------------------------------------------

-- A catalog of several videos in an R2 space, with a layout the round can re-stitch creative by
-- creative, while re-stitching is on.
create or replace function private.catalog_grows_several_creatives(p_catalog uuid, p_restitch boolean)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(p_restitch, false)
     and private.catalog_multi_creative_kind(p_catalog) = 'videos'
     and private.space_is_r2(catalog.team_id)
     and (select count(*) from private.catalog_r2_round_segments(p_catalog)) > 1
  from public.team_product_catalogs as catalog where catalog.material_id = p_catalog;
$$;
revoke all on function private.catalog_grows_several_creatives(uuid, boolean) from public, anon, authenticated, service_role;

select private.patch_function_1231974(
  'public.patch_team_catalog_update_profile(uuid,uuid,bigint,jsonb)'::regprocedure,
  $find$       p_patch->'randomLinkVariation' = 'true'::jsonb or p_patch->'refreshImages' = 'true'::jsonb or p_patch->'growProducts' = 'true'::jsonb$find$,
  $repl$       p_patch->'randomLinkVariation' = 'true'::jsonb or p_patch->'refreshImages' = 'true'::jsonb
    -- 20261231974000: several videos of an R2 space add products together with their re-stitches.
    or (p_patch->'growProducts' = 'true'::jsonb and coalesce(private.catalog_grows_several_creatives(
          p_catalog, coalesce((p_patch->>'restitch')::boolean, changed.restitch)), false) is not true)$repl$);

select private.patch_function_1231974(
  'public.patch_team_catalog_update_profile(uuid,uuid,bigint,jsonb)'::regprocedure,
  $find$         grow_products = coalesce((p_patch ->> 'growProducts')::boolean, profile.grow_products),$find$,
  $repl$         grow_products = coalesce((p_patch ->> 'growProducts')::boolean, profile.grow_products)
           -- 20261231974000: several creatives stop adding products when re-stitching goes off.
           and (private.catalog_multi_creative_kind(p_catalog) is null
                or coalesce((p_patch ->> 'restitch')::boolean, profile.restitch)),$repl$);

-- 2. A round that adds products re-stitches, one creative or several ---------------------------------

select private.patch_function_1231974(
  'private.catalog_r2_round_sets_wanted(uuid)'::regprocedure,
  $find$        and (not coalesce((attempt.profile_snapshot ->> 'growProducts')::boolean, profile.grow_products, false)
             or (select count(*) from private.catalog_r2_round_segments(p_catalog)) = 1))$find$,
  $repl$        -- 20261231974000: several creatives grow too; each new row takes a new video of its
        -- own creative.
        )$repl$);

-- 3. Such a round cannot be written without its sets -------------------------------------------------

create or replace function private.catalog_r2_round_needs_its_sets(p_catalog uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.team_catalog_updater_items as item
    join public.team_catalog_update_profiles as profile on profile.catalog_material_id = item.catalog_material_id
    join public.team_catalog_update_attempts as attempt
      on attempt.catalog_material_id = item.catalog_material_id and attempt.round_due_at = item.round_due_at
    join public.team_product_catalogs as catalog on catalog.material_id = item.catalog_material_id
    where item.catalog_material_id = p_catalog
      and private.space_is_r2(item.team_id)
      and attempt.result in ('running', 'unknown')
      and not coalesce(attempt.actual_changes ? '_videoDeferredAt', false)
      and coalesce((attempt.profile_snapshot ->> 'restitch')::boolean, profile.restitch)
      and coalesce((attempt.profile_snapshot ->> 'growProducts')::boolean, profile.grow_products, false)
      -- At what a catalog of the space may hold the round adds nothing and is written as any other.
      and catalog.product_count < private.catalog_product_cap(item.team_id)
      -- A held publication forbids the new video: the round adds nothing (below).
      and not exists (
        select 1 from private.catalog_video_publication_policies as held
        where held.catalog_material_id = p_catalog and held.mode = 'held')
      and (select count(*) from private.catalog_r2_round_segments(p_catalog)) > 1);
$$;
revoke all on function private.catalog_r2_round_needs_its_sets(uuid) from public, anon, authenticated, service_role;

-- 20261231973000's, with the round that needs its sets: it waits for them whether or not they
-- could be asked for (no computer: none is in the making).
create or replace function private.catalog_r2_round_awaits_sets(p_catalog uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
      select 1
      from public.team_catalog_updater_items as item
      join public.team_catalog_update_attempts as attempt
        on attempt.catalog_material_id = item.catalog_material_id and attempt.round_due_at = item.round_due_at
      where item.catalog_material_id = p_catalog
        and private.space_is_r2(item.team_id)
        and attempt.result in ('running', 'unknown')
        and attempt.started_at > clock_timestamp() - case when attempt.trigger_kind = 'schedule'
              then interval '50 minutes' else interval '2 hours 5 minutes' end)
    and (private.catalog_r2_round_needs_its_sets(p_catalog)
         or (exists (
               select 1 from private.space_catalog_variant_sets as variant_set
               where variant_set.round_catalog_id = p_catalog and variant_set.catalog_material_id is null
                 and variant_set.state = 'preparing')
             and private.catalog_r2_round_sets_wanted(p_catalog)))
    and not private.catalog_r2_round_sets_ready(p_catalog);
$$;

-- 20261231973000's, with the end of a round that needs its sets, in the words of 20261231934700.
create or replace function private.catalog_r2_round_set_verdict(p_attempt uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case
    when not private.catalog_r2_round_awaits_sets(a.catalog_material_id) then null
    when private.catalog_r2_round_needs_its_sets(a.catalog_material_id) then
      case
        when s.seen > clock_timestamp() - interval '3 minutes' then
          case when not t.over then jsonb_build_object('keep', true)
               else jsonb_build_object('code', 'PROCESS_FAILED', 'reason', 'VIDEO_NOT_READY') end
        else jsonb_strip_nulls(jsonb_build_object(
          'reason', 'COMPUTER_SILENT', 'computerSeenAt', s.seen,
          'code', coalesce((
            select case when d.agent_block_code ~ '^[A-Z_]{2,64}$' then d.agent_block_code
                        else 'AGENT_STALLED' end
              from private.team_recovery_delegations as d
             where d.team_id = a.team_id and d.revoked_at is null and d.expires_at > clock_timestamp()
               and (s.member is null or d.actor_id = s.member)
             order by d.created_at desc limit 1), 'AGENT_REQUIRED')))
      end
    when not t.over and s.beat > clock_timestamp() - interval '3 minutes' then jsonb_build_object('keep', true)
    -- The computer is there; its videos were only not ready in time.
    when s.seen > clock_timestamp() - interval '3 minutes' then jsonb_build_object('defer', true)
    else jsonb_strip_nulls(jsonb_build_object(
      'defer', true, 'reason', 'COMPUTER_SILENT', 'computerSeenAt', s.seen))
  end
  from public.team_catalog_update_attempts as a
  cross join lateral (
    select private.catalog_r2_round_computer_seen(a.catalog_material_id) as seen,
           private.catalog_r2_round_beat(a.catalog_material_id) as beat,
           private.catalog_r2_round_member(a.catalog_material_id) as member) as s
  cross join lateral (
    select a.started_at < clock_timestamp() - case when a.trigger_kind = 'schedule'
             then interval '45 minutes' else interval '2 hours' end as over) as t
  where a.attempt_id = p_attempt;
$$;

-- 4. Under a held publication such a round adds nothing ----------------------------------------------

create or replace function private.keep_catalog_r2_round_count(p_attempt uuid, p_catalog uuid)
returns void language sql security definer set search_path = '' as $$
  update public.team_catalog_update_attempts
     set profile_snapshot = profile_snapshot || '{"growProducts": false}'::jsonb
   where attempt_id = p_attempt and result = 'running'
     and profile_snapshot ->> 'growProducts' is distinct from 'false'
     and (select count(*) from private.catalog_r2_round_segments(p_catalog)) > 1;
$$;
revoke all on function private.keep_catalog_r2_round_count(uuid, uuid) from public, anon, authenticated, service_role;

select private.patch_function_1231974(
  'private.note_catalog_r2_round_video_kept(uuid)'::regprocedure,
  $find$    reason := 'PUBLICATION_HELD';$find$,
  $repl$    reason := 'PUBLICATION_HELD';
    -- 20261231974000: several creatives add products only with their re-stitches, which the hold
    -- forbids: this round adds none.
    perform private.keep_catalog_r2_round_count(a.attempt_id, p_catalog);$repl$);

drop function private.patch_function_1231974(regprocedure, text, text);

commit;
