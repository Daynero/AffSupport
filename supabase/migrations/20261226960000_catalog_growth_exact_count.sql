-- A catalog can add an exact number of products at each update, not only «1–5».
--
-- Owner, 2026-12-04: «щоб можна було вказати, скільки конкретно ти хочеш додати… по дефолту той
-- самий рандомний проміжок 1–5, але можна вказати своє число». The growth tick stays what it
-- was; next to it a catalog (and a space's default for new catalogs) may now say a number.
--
-- Where the number is decided today, and what each place does with the new one:
--   * the updater worker, for a catalog whose video is written by the worker itself: a random
--     1–5 (grownCount). It now asks public.service_catalog_update_grow_count first;
--   * private.capture_catalog_round_video_snapshot, for a round that makes video variations:
--     one more product. It now adds the number;
--   * private.prepare_catalog_growth_video_recipe, for a round without re-stitch on a catalog
--     with a video set: one more product and one more recipe row. It now adds the number, each
--     new row on the variation used least so far.
-- Without a number nothing changes in any of the three: the worker draws 1–5 and the two SQL
-- places add one, as before this migration.
--
-- The number is 1–50 and is frozen with the round: a before-insert trigger writes `growCount`
-- into the attempt's profile snapshot when the catalog grows and has a number, so a round that
-- has started keeps the number it started with. A snapshot without the key is the old shape,
-- so rounds that were running when this is applied are not touched. A sheet still never goes
-- past 400 products.
--
-- Additive: two nullable columns, new functions, one trigger; four functions are patched at
-- seams that refuse to apply if they have moved, and the profile list gains a column at its
-- end. One check constraint is loosened (a grown recipe may be more than one product larger).
-- Rollback: see ROLLBACK.md.
begin;

alter table public.team_catalog_update_profiles
  add column grow_count smallint
  constraint team_catalog_update_profiles_grow_count_range check (grow_count between 1 and 50);
alter table public.team_catalog_updaters
  add column grow_count smallint
  constraint team_catalog_updaters_grow_count_range check (grow_count between 1 and 50);

-- A grown recipe was «one more product» by constraint; it is now «up to fifty more».
alter table private.catalog_growth_video_recipes
  drop constraint catalog_growth_video_recipes_check,
  add constraint catalog_growth_video_recipes_check check (
    product_count > base_product_count and product_count <= base_product_count + 50
    and product_count <= 400);

-- The exact number a round adds; null when the round does not grow or has no number of its own.
create function private.catalog_round_grow_count(p_snapshot jsonb)
returns integer language sql immutable set search_path = '' as $$
  select case
    when p_snapshot ->> 'growProducts' = 'true'
     and jsonb_typeof(p_snapshot -> 'growCount') = 'number'
     and p_snapshot ->> 'growCount' ~ '^[0-9]{1,2}$'
     and (p_snapshot ->> 'growCount')::integer between 1 and 50
    then (p_snapshot ->> 'growCount')::integer end;
$$;
revoke all on function private.catalog_round_grow_count(jsonb) from public, anon, authenticated, service_role;

-- 1. The round keeps the number it started with -------------------------------------------------

create function private.freeze_catalog_round_grow_count() returns trigger
language plpgsql security definer set search_path = '' as $$
declare n smallint;
begin
  select p.grow_count into n from public.team_catalog_update_profiles p
   where p.catalog_material_id = new.catalog_material_id and p.team_id = new.team_id and p.grow_products;
  if n is not null then
    new.profile_snapshot := coalesce(new.profile_snapshot, '{}'::jsonb) || jsonb_build_object('growCount', n);
  end if;
  return new;
end $$;
revoke all on function private.freeze_catalog_round_grow_count() from public, anon, authenticated, service_role;
-- Before insert, so the after-insert video snapshot (catalog_round_video_snapshot) reads it.
create trigger catalog_round_grow_count before insert on public.team_catalog_update_attempts
  for each row execute function private.freeze_catalog_round_grow_count();

-- 2. The three places that decide how many -------------------------------------------------------

create function private.patch_function_096s(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_096S_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- A round that makes video variations.
select private.patch_function_096s(
  'private.capture_catalog_round_video_snapshot()'::regprocedure,
  $find$case when new.profile_snapshot->>'growProducts'='true'then 1 else 0 end$find$,
  $repl$case when new.profile_snapshot->>'growProducts'='true'then coalesce(private.catalog_round_grow_count(new.profile_snapshot),1) else 0 end$repl$);

-- A round without re-stitch on a catalog with a video set: `n` new rows instead of one.
select private.patch_function_096s(
  'private.prepare_catalog_growth_video_recipe(uuid,text)'::regprocedure,
  $find$nextrow uuid:=gen_random_uuid();variant integer;target jsonb;$find$,
  $repl$nextrow uuid;variant integer;target jsonb;n integer;newrows jsonb;$repl$);
select private.patch_function_096s(
  'private.prepare_catalog_growth_video_recipe(uuid,text)'::regprocedure,
  $find$if c.product_count>=400 then return;end if;$find$,
  $repl$if c.product_count>=400 then return;end if;
 -- 20261226960000: the round's own number, one without it; never past the 400 a sheet holds.
 n:=least(coalesce(private.catalog_round_grow_count(a.profile_snapshot),1),400-c.product_count);
 select jsonb_agg(gen_random_uuid())into newrows from generate_series(1,n);$repl$);
select private.patch_function_096s(
  'private.prepare_catalog_growth_video_recipe(uuid,text)'::regprocedure,
  $find$generate_series(1,c.product_count+1)$find$,
  $repl$generate_series(1,c.product_count+n)$repl$);
select private.patch_function_096s(
  'private.prepare_catalog_growth_video_recipe(uuid,text)'::regprocedure,
  $find$rev,c.product_count+1,md5($find$,
  $repl$rev,c.product_count+n,md5($repl$);
-- Each new row takes the variation used least in the new revision so far (with one row this is
-- the choice made before: the new revision starts as a copy of the published one).
select private.patch_function_096s(
  'private.prepare_catalog_growth_video_recipe(uuid,text)'::regprocedure,
  $find$ select v.video_variant_index into variant from private.catalog_video_variants v left join private.catalog_video_assignments z on z.video_set_id=v.video_set_id and z.video_variant_index=v.video_variant_index and z.recipe_revision=t.recipe_revision where v.video_set_id=s.id group by v.video_variant_index order by count(z.recipe_row_id),md5(a.attempt_id::text||v.video_variant_index::text)limit 1;
  insert into private.catalog_video_assignments(video_set_id,team_id,recipe_revision,recipe_row_id,video_variant_index)values(s.id,i.team_id,rev,nextrow,variant);$find$,
  $repl$ for nextrow in select x.id::uuid from jsonb_array_elements_text(newrows) with ordinality x(id,o) order by x.o loop
   select v.video_variant_index into variant from private.catalog_video_variants v left join private.catalog_video_assignments z on z.video_set_id=v.video_set_id and z.video_variant_index=v.video_variant_index and z.recipe_revision=rev where v.video_set_id=s.id group by v.video_variant_index order by count(z.recipe_row_id),md5(a.attempt_id::text||v.video_variant_index::text)limit 1;
   insert into private.catalog_video_assignments(video_set_id,team_id,recipe_revision,recipe_row_id,video_variant_index)values(s.id,i.team_id,rev,nextrow,variant);
  end loop;$repl$);
select private.patch_function_096s(
  'private.prepare_catalog_growth_video_recipe(uuid,text)'::regprocedure,
  $find$rows:=rows||jsonb_build_array(nextrow);$find$,
  $repl$rows:=rows||newrows;$repl$);
select private.patch_function_096s(
  'private.prepare_catalog_growth_video_recipe(uuid,text)'::regprocedure,
  $find$c.product_count,c.product_count+1,c.update_count+1$find$,
  $repl$c.product_count,c.product_count+n,c.update_count+1$repl$);

-- The worker's own draw: the number of the round it holds, null to draw 1–5 as before.
create function public.service_catalog_update_grow_count(p_item uuid, p_worker text)
returns integer language sql stable security definer set search_path = '' as $$
  select private.catalog_round_grow_count(a.profile_snapshot)
    from public.team_catalog_updater_items i
    join public.team_catalog_update_attempts a
      on a.catalog_material_id = i.catalog_material_id and a.team_id = i.team_id
     and a.round_due_at = i.round_due_at
   where i.catalog_material_id = p_item and i.lease_owner = p_worker
     and i.lease_expires_at > clock_timestamp();
$$;
revoke all on function public.service_catalog_update_grow_count(uuid, text) from public, anon, authenticated;
grant execute on function public.service_catalog_update_grow_count(uuid, text) to service_role;

-- 3. Saying the number ---------------------------------------------------------------------------

-- The catalog's settings take `growCount`: a number 1–50, or null for the 1–5 draw.
select private.patch_function_096s(
  'public.patch_team_catalog_update_profile(uuid,uuid,bigint,jsonb)'::regprocedure,
  $find$    elsif key = 'schedule' then$find$,
  $repl$    elsif key = 'growCount' then
      if jsonb_typeof(p_patch -> key) <> 'null' and (
           jsonb_typeof(p_patch -> key) <> 'number' or p_patch ->> key !~ '^[0-9]{1,2}$'
           or (p_patch ->> key)::integer not between 1 and 50) then
        raise exception 'INVALID_INPUT' using errcode = '22023';
      end if;
    elsif key = 'schedule' then$repl$);
select private.patch_function_096s(
  'public.patch_team_catalog_update_profile(uuid,uuid,bigint,jsonb)'::regprocedure,
  $find$         grow_products = coalesce((p_patch ->> 'growProducts')::boolean, profile.grow_products),$find$,
  $repl$         grow_products = coalesce((p_patch ->> 'growProducts')::boolean, profile.grow_products),
         grow_count = case when p_patch ? 'growCount' then (p_patch ->> 'growCount')::smallint else profile.grow_count end,$repl$);
select private.patch_function_096s(
  'public.patch_team_catalog_update_profile(uuid,uuid,bigint,jsonb)'::regprocedure,
  $find$'growProducts',changed.grow_products,$find$,
  $repl$'growProducts',changed.grow_products,'growCount',changed.grow_count,$repl$);

-- The profile list (and the manager's snapshot, which reads it) says the number: one more column
-- at the end. The return type grows, so the function is dropped and made again, as
-- 20261221140000 did: the body below is the live one with `grow_count` added, and the drop
-- refuses to run if the live body is not the one this was copied from. A reader that does not
-- know the column ignores it.
do $guard$
begin
  if pg_catalog.md5(pg_catalog.pg_get_functiondef('public.list_team_catalog_update_profiles(uuid)'::regprocedure))
     <> '7b62ce3eefb3fdd49c98b1b4bd5f3923' then
    raise exception 'CATALOG_PROFILE_LIST_CHANGED';
  end if;
end $guard$;
drop function public.list_team_catalog_update_profiles(uuid);
create function public.list_team_catalog_update_profiles(p_team uuid)
 RETURNS TABLE(catalog_material_id uuid, refresh_images boolean, refresh_texts boolean, grow_products boolean, random_link_variation boolean, restitch boolean, version bigint, updated_at timestamp with time zone, last_error_at timestamp with time zone, restitch_status text, restitch_blocked_code text, reconciliation_required boolean, last_result text, latest_attempt_at timestamp with time zone, last_successful_at timestamp with time zone, schedule jsonb, video_variant_count integer, creative_kind text, creatives jsonb, grow_count integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return query
    select profile.catalog_material_id, profile.refresh_images, profile.refresh_texts,
           profile.grow_products, profile.random_link_variation, profile.restitch,
           profile.version, profile.updated_at, catalog.last_update_error_at,
           case when private.catalog_has_usable_spare(profile.catalog_material_id) then 'ready'
           when exists (
             select 1 from private.catalog_restitch_jobs as job
             where job.catalog_material_id = profile.catalog_material_id and job.state = 'leased' and job.lease_expires_at > clock_timestamp()
           ) then 'preparing'
           when exists (
             select 1 from private.catalog_restitch_jobs as job
             where job.catalog_material_id = profile.catalog_material_id
               and private.catalog_restitch_visible_error(profile.catalog_material_id) is not null
           ) then 'blocked'
           else 'waiting' end,
           private.catalog_restitch_visible_error(profile.catalog_material_id), (coalesce(item.reconciliation_required, false) or exists (
             select 1 from private.catalog_update_reconciliations pending
             where pending.catalog_material_id=profile.catalog_material_id)),
           latest.result, latest.started_at,
           (select max(attempt.delivery_verified_at)
              from public.team_catalog_update_attempts as attempt
             where attempt.catalog_material_id = profile.catalog_material_id
               and attempt.team_id = p_team
               and attempt.result = 'success'
               and attempt.delivery_verified_at is not null), profile.schedule,profile.video_variant_count,
           case when catalog.settings_snapshot->>'_catalogCreativeKind' in ('video','image') then catalog.settings_snapshot->>'_catalogCreativeKind' end,
           case when jsonb_typeof(catalog.settings_snapshot->'_catalogCreatives') = 'array' then
             (select coalesce(jsonb_agg(jsonb_build_object('alias', c.value->'alias', 'kind', c.value->'kind') order by c.ordinality), '[]'::jsonb)
                from jsonb_array_elements(catalog.settings_snapshot->'_catalogCreatives') with ordinality c) end,
           profile.grow_count::integer
    from public.team_catalog_update_profiles as profile
    join public.team_product_catalogs as catalog
      on catalog.material_id = profile.catalog_material_id
    join private.live_product_catalogs(p_team) as live
      on live.catalog_material_id = profile.catalog_material_id
    left join public.team_catalog_updater_items as item
      on item.catalog_material_id = profile.catalog_material_id
    left join lateral (
      select attempt.result, attempt.started_at
        from public.team_catalog_update_attempts as attempt
       where attempt.catalog_material_id = profile.catalog_material_id
         and attempt.team_id = p_team
       order by attempt.started_at desc, attempt.attempt_id desc
       limit 1
    ) as latest on true
    where profile.team_id = p_team;
end;
$function$;
revoke all on function public.list_team_catalog_update_profiles(uuid) from public, anon;
grant execute on function public.list_team_catalog_update_profiles(uuid) to authenticated, service_role;

-- The space's default for new catalogs: null is the 1–5 draw.
create function public.get_team_catalog_updater_grow_count(p_team uuid)
returns integer language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return (select updater.grow_count from public.team_catalog_updaters as updater
           where updater.team_id = p_team);
end $$;
revoke all on function public.get_team_catalog_updater_grow_count(uuid) from public, anon;
grant execute on function public.get_team_catalog_updater_grow_count(uuid) to authenticated, service_role;

create function public.set_team_catalog_updater_grow_count_as_actor(
  p_team uuid, p_count integer, p_expected_actor uuid)
returns integer language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or p_expected_actor is distinct from auth.uid()
     or not private.can(p_team, 'process', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_count is not null and p_count not between 1 and 50 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  insert into public.team_catalog_updaters (team_id, grow_count, updated_by, updated_at)
  values (p_team, p_count, auth.uid(), now())
  on conflict (team_id) do update
    set grow_count = excluded.grow_count,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at;
  return p_count;
end $$;
revoke all on function public.set_team_catalog_updater_grow_count_as_actor(uuid, integer, uuid) from public, anon;
grant execute on function public.set_team_catalog_updater_grow_count_as_actor(uuid, integer, uuid) to authenticated;

-- A new catalog starts with the space's number when the space grows its catalogs.
select private.patch_function_096s(
  'private.seed_catalog_update_profile()'::regprocedure,
  $find$refresh_texts, grow_products,$find$,
  $repl$refresh_texts, grow_products, grow_count,$repl$);
select private.patch_function_096s(
  'private.seed_catalog_update_profile()'::regprocedure,
  $find$         coalesce(updater.grow_products, false) and private.catalog_multi_creative_kind(new.material_id) is null,$find$,
  $repl$         coalesce(updater.grow_products, false) and private.catalog_multi_creative_kind(new.material_id) is null,
         case when coalesce(updater.grow_products, false) and private.catalog_multi_creative_kind(new.material_id) is null
              then updater.grow_count end,$repl$);

drop function private.patch_function_096s(regprocedure, text, text);
notify pgrst, 'reload schema';
commit;
