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
-- 3. Such a round adds products only when it takes its sets. The owner's rule: the table is
--    updated whether or not the re-stitch could be made. So a round of several videos that would
--    add products, does not wait for its sets and has none to take (no computer, a computer that
--    fell silent, videos not ready in time, a publication a person holds, a scheduled round that
--    does not re-stitch this time — 20261231985000) gets `growProducts: false` in its frozen
--    profile where the claim hands it out (`private.claimed_catalog_r2_round_grows`, the
--    `grow_products` column of `public.service_claim_catalog_updater_items`). It is asked there,
--    after the claim has chosen the round, and not before it: the claim itself may send a round
--    on without its sets (20261231880000 closes a failed set inside it). The round writes texts,
--    prices and pictures over the rows it has and ends «partial» with the reason in
--    `_videoKeptReason`, as a round of one creative does. It never ends `failed` for the want
--    of a video.
-- 4. Profiles that already say «add products» for several videos with re-stitching off (the
--    flag could be stored before the catalog had several creatives; the old worker ignored it,
--    the new one reads it) get `grow_products = false`: such a round has no set to grow with.
--
-- Either part alone is safe. An older worker refuses a swap that grows several creatives
-- ('growth') and the round fails with MULTI_CREATIVE_UNSUPPORTED — but nobody can turn «add
-- products» on for such a catalog before the web that offers it. An older database offers no
-- growth to such a catalog at all.
--
-- Order: after 20261231981000, whose predicates it reads; it stops with MIGRATION_ORDER without
-- it. It redefines no function of 20261231981000. `public.patch_team_catalog_update_profile`,
-- `private.catalog_r2_round_sets_wanted` and `public.service_claim_catalog_updater_items` are
-- changed by exact replacement of anchored fragments found in the live body: a definition that
-- moved fails loudly here. Applying it twice changes nothing. Forward-only; ROLLBACK.md names
-- the reverse steps.
begin;

do $need$
begin
  if to_regprocedure('private.catalog_r2_round_awaits_sets(uuid)') is null
     or to_regprocedure('private.catalog_r2_round_sets_take_video(uuid)') is null
     or to_regprocedure('private.note_settle_row_failure(text,uuid,text,text)') is null then
    raise exception 'MIGRATION_ORDER: 20261231982000 applies after 20261231981000';
  end if;
end $need$;

create function private.patch_function_1231982(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  -- Applied already: this very replacement is in the body.
  if pg_catalog.strpos(d, p_replace) > 0 then return; end if;
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_1231982_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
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

select private.patch_function_1231982(
  'public.patch_team_catalog_update_profile(uuid,uuid,bigint,jsonb)'::regprocedure,
  $find$       p_patch->'randomLinkVariation' = 'true'::jsonb or p_patch->'refreshImages' = 'true'::jsonb or p_patch->'growProducts' = 'true'::jsonb$find$,
  $repl$       p_patch->'randomLinkVariation' = 'true'::jsonb or p_patch->'refreshImages' = 'true'::jsonb
    -- 20261231982000: several videos of an R2 space add products together with their re-stitches.
    or (p_patch->'growProducts' = 'true'::jsonb and coalesce(private.catalog_grows_several_creatives(
          p_catalog, coalesce((p_patch->>'restitch')::boolean, changed.restitch)), false) is not true)$repl$);

select private.patch_function_1231982(
  'public.patch_team_catalog_update_profile(uuid,uuid,bigint,jsonb)'::regprocedure,
  $find$         grow_products = coalesce((p_patch ->> 'growProducts')::boolean, profile.grow_products),$find$,
  $repl$         grow_products = coalesce((p_patch ->> 'growProducts')::boolean, profile.grow_products)
           -- 20261231982000: several creatives stop adding products when re-stitching goes off.
           and (private.catalog_multi_creative_kind(p_catalog) is null
                or coalesce((p_patch ->> 'restitch')::boolean, profile.restitch)),$repl$);

-- 2. A round that adds products re-stitches, one creative or several ---------------------------------

select private.patch_function_1231982(
  'private.catalog_r2_round_sets_wanted(uuid)'::regprocedure,
  $find$        and (not coalesce((attempt.profile_snapshot ->> 'growProducts')::boolean, profile.grow_products, false)
             or (select count(*) from private.catalog_r2_round_segments(p_catalog)) = 1))$find$,
  $repl$        -- 20261231982000: several creatives grow too; each new row takes a new video of its
        -- own creative.
        )$repl$);

-- 3. Such a round adds products only when it takes its sets ----------------------------------------

-- Asked for each round the claim hands out, with what its frozen profile says. An R2 round of
-- several videos that would add products and has no sets to take adds nothing, and its frozen
-- profile says so from then on. A round whose swap is being written, or is written, keeps what
-- it was handed. Volatile on purpose: it reads what the claim did in the same statement.
create or replace function private.claimed_catalog_r2_round_grows(p_catalog uuid, p_grows boolean)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare a record;
begin
  if p_grows is not true then return p_grows; end if;
  select attempt.attempt_id, item.team_id, attempt.actual_changes into a
  from public.team_catalog_updater_items as item
  join public.team_catalog_update_attempts as attempt
    on attempt.catalog_material_id = item.catalog_material_id and attempt.round_due_at = item.round_due_at
  where item.catalog_material_id = p_catalog and attempt.result = 'running';
  if a.attempt_id is null
     or not private.space_is_r2(a.team_id)
     or private.catalog_multi_creative_kind(p_catalog) is distinct from 'videos'
     or coalesce(a.actual_changes ->> 'videoReplaced', '') = 'true'
     or private.catalog_r2_round_sets_take_video(p_catalog)
     or exists (select 1 from private.catalog_r2_slot_swaps as swap
                where swap.catalog_material_id = p_catalog and swap.state = 'writing') then
    return p_grows;
  end if;
  update public.team_catalog_update_attempts
     set profile_snapshot = coalesce(profile_snapshot, '{}'::jsonb) || '{"growProducts": false}'::jsonb
   where attempt_id = a.attempt_id and result = 'running';
  return false;
exception when others then
  -- The round is handed out all the same, with nothing to add; the next claim asks again.
  begin
    perform private.note_settle_row_failure('catalog_r2_round_growth', p_catalog, sqlstate, sqlerrm);
  exception when others then null;
  end;
  return false;
end;
$$;
revoke all on function private.claimed_catalog_r2_round_grows(uuid, boolean) from public, anon, authenticated, service_role;

select private.patch_function_1231982(
  'public.service_claim_catalog_updater_items(text,integer,integer)'::regprocedure,
  $find$         coalesce((attempt.profile_snapshot ->> 'growProducts')::boolean, profile.grow_products),$find$,
  $repl$         -- 20261231982000: several creatives add products only in the round that takes their sets.
         private.claimed_catalog_r2_round_grows(item.catalog_material_id,
           coalesce((attempt.profile_snapshot ->> 'growProducts')::boolean, profile.grow_products)),$repl$);

-- 4. Stored flags no round can serve -----------------------------------------------------------------

update public.team_catalog_update_profiles as profile
   set grow_products = false
  from public.team_product_catalogs as catalog
 where catalog.material_id = profile.catalog_material_id
   and profile.grow_products and profile.restitch is not true
   and private.space_is_r2(catalog.team_id)
   and private.catalog_multi_creative_kind(catalog.material_id) = 'videos';

drop function private.patch_function_1231982(regprocedure, text, text);

commit;
