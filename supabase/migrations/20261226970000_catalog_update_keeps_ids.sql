-- A catalog can keep its product IDs when it updates.
--
-- Owner, 2026-12-05: «додай щоб тут окремою кнопочкою між перезашивкою і текстами було
-- налаштування ID — окремо змінює айді, або не змінює (по дефолту змінює)».
--
-- Until now every update wrote each product under an ID made at that moment. That stays the
-- default. A catalog (and a space's default for new catalogs) may now say «do not change»: the
-- products the catalog already has keep the IDs they carry, and only products an update adds
-- get new ones.
--
-- What this migration holds:
--   * `change_ids` on the catalog's settings and on the space's defaults, true by default;
--   * the round keeps the choice it started with: a before-insert trigger writes
--     `changeIds: false` into the attempt's profile snapshot. A snapshot without the key is the
--     old shape and means «change», so rounds that were running when this is applied are not
--     touched;
--   * public.service_catalog_update_kept_ids — what the updater worker asks before it builds the
--     rows: null when the round changes IDs, otherwise the IDs on record. The record is the
--     catalog's own snapshot (`_catalogPublicIds`, which the worker now writes at every update),
--     or the sheet as it was created while the catalog has never been updated. With no record
--     the worker reads the IDs back from the sheet or the feed itself;
--   * the settings patch, the profile list and the seed of a new catalog know the field.
--
-- Additive: two columns with a default, new functions, one trigger; two functions are patched
-- at seams that refuse to apply if they have moved, and the profile list gains a column at its
-- end. Applies after 20261226960000 (it copies that migration's profile list).
-- Rollback: see ROLLBACK.md.

begin;

alter table public.team_catalog_update_profiles
  add column change_ids boolean not null default true;
alter table public.team_catalog_updaters
  add column change_ids boolean not null default true;

-- 1. The round keeps the choice it started with --------------------------------------------------

create function private.freeze_catalog_round_change_ids() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.team_catalog_update_profiles p
              where p.catalog_material_id = new.catalog_material_id and p.team_id = new.team_id
                and not p.change_ids) then
    new.profile_snapshot := coalesce(new.profile_snapshot, '{}'::jsonb) || jsonb_build_object('changeIds', false);
  end if;
  return new;
end $$;
revoke all on function private.freeze_catalog_round_change_ids() from public, anon, authenticated, service_role;
create trigger catalog_round_change_ids before insert on public.team_catalog_update_attempts
  for each row execute function private.freeze_catalog_round_change_ids();

-- 2. What the worker asks -------------------------------------------------------------------------

-- A list of IDs is a record of the catalog only when it names every product once.
create function private.catalog_public_ids_of(p_ids jsonb, p_count integer)
returns jsonb language sql immutable set search_path = '' as $$
  select case
    when jsonb_typeof(p_ids) = 'array' and jsonb_array_length(p_ids) = p_count
     and not exists (select 1 from jsonb_array_elements(p_ids) as id(value)
                      where jsonb_typeof(id.value) <> 'string'
                         or length(id.value #>> '{}') not between 1 and 100)
     and (select count(distinct id.value #>> '{}') from jsonb_array_elements(p_ids) as id(value)) = p_count
    then p_ids end;
$$;
revoke all on function private.catalog_public_ids_of(jsonb, integer) from public, anon, authenticated, service_role;

-- Null: the round changes IDs (the default, and every round from before this migration).
-- Otherwise {"ids": [...]} with the IDs on record in product order, or {"ids": null} when the
-- records hold none — a catalog last written before the worker recorded them.
create function public.service_catalog_update_kept_ids(p_item uuid, p_worker text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare snapshot jsonb; c public.team_product_catalogs%rowtype; ids jsonb;
begin
  select a.profile_snapshot into snapshot
    from public.team_catalog_updater_items i
    join public.team_catalog_update_attempts a
      on a.catalog_material_id = i.catalog_material_id and a.team_id = i.team_id
     and a.round_due_at = i.round_due_at
   where i.catalog_material_id = p_item and i.lease_owner = p_worker
     and i.lease_expires_at > clock_timestamp();
  if not found or snapshot -> 'changeIds' is distinct from 'false'::jsonb then return null; end if;
  select * into c from public.team_product_catalogs where material_id = p_item;
  if c.material_id is null then return null; end if;
  ids := private.catalog_public_ids_of(c.settings_snapshot -> '_catalogPublicIds', c.product_count);
  -- Never updated: the sheet still reads as it was created, and its creation kept the rows.
  if ids is null and c.update_count = 0 then
    select private.catalog_public_ids_of(
             (select jsonb_agg(cell.value -> 0 -> 'v' order by cell.ordinality)
                from jsonb_array_elements(i.checkpoint -> 'sheetRows') with ordinality cell(value, ordinality)
               where cell.ordinality > 2),
             c.product_count)
      into ids
      from private.catalog_generation_intents i
     where i.team_id = c.team_id and i.checkpoint ->> 'materialId' = p_item::text
       and jsonb_typeof(i.checkpoint -> 'sheetRows') = 'array'
     order by i.created_at desc limit 1;
  end if;
  return jsonb_build_object('ids', ids);
end $$;
revoke all on function public.service_catalog_update_kept_ids(uuid, text) from public, anon, authenticated;
grant execute on function public.service_catalog_update_kept_ids(uuid, text) to service_role;

-- 3. Saying the choice ---------------------------------------------------------------------------

create function private.patch_function_097s(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_097S_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- The catalog's settings take `changeIds`, a boolean like the other ticks. Any catalog may keep
-- its IDs: several videos or pictures change nothing about what an ID is.
select private.patch_function_097s(
  'public.patch_team_catalog_update_profile(uuid,uuid,bigint,jsonb)'::regprocedure,
  $find$elsif key not in ('refreshImages','refreshTexts','growProducts','randomLinkVariation','restitch')$find$,
  $repl$elsif key not in ('refreshImages','refreshTexts','growProducts','randomLinkVariation','restitch','changeIds')$repl$);
select private.patch_function_097s(
  'public.patch_team_catalog_update_profile(uuid,uuid,bigint,jsonb)'::regprocedure,
  $find$         grow_products = coalesce((p_patch ->> 'growProducts')::boolean, profile.grow_products),$find$,
  $repl$         grow_products = coalesce((p_patch ->> 'growProducts')::boolean, profile.grow_products),
         change_ids = coalesce((p_patch ->> 'changeIds')::boolean, profile.change_ids),$repl$);
select private.patch_function_097s(
  'public.patch_team_catalog_update_profile(uuid,uuid,bigint,jsonb)'::regprocedure,
  $find$'growProducts',changed.grow_products,$find$,
  $repl$'growProducts',changed.grow_products,'changeIds',changed.change_ids,$repl$);

-- The profile list says the choice: one more column at the end, made the way 20261226960000
-- added `grow_count`. The drop refuses to run if the live body is not that migration's.
do $guard$
begin
  if pg_catalog.md5(pg_catalog.pg_get_functiondef('public.list_team_catalog_update_profiles(uuid)'::regprocedure))
     <> '2f2608090ef97e1b49b403c3bd6790d4' then
    raise exception 'CATALOG_PROFILE_LIST_CHANGED';
  end if;
end $guard$;
drop function public.list_team_catalog_update_profiles(uuid);
create function public.list_team_catalog_update_profiles(p_team uuid)
 RETURNS TABLE(catalog_material_id uuid, refresh_images boolean, refresh_texts boolean, grow_products boolean, random_link_variation boolean, restitch boolean, version bigint, updated_at timestamp with time zone, last_error_at timestamp with time zone, restitch_status text, restitch_blocked_code text, reconciliation_required boolean, last_result text, latest_attempt_at timestamp with time zone, last_successful_at timestamp with time zone, schedule jsonb, video_variant_count integer, creative_kind text, creatives jsonb, grow_count integer, change_ids boolean)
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
           profile.grow_count::integer, profile.change_ids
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

-- The space's default for new catalogs: true is «change», as before.
create function public.get_team_catalog_updater_change_ids(p_team uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return coalesce((select updater.change_ids from public.team_catalog_updaters as updater
                    where updater.team_id = p_team), true);
end $$;
revoke all on function public.get_team_catalog_updater_change_ids(uuid) from public, anon;
grant execute on function public.get_team_catalog_updater_change_ids(uuid) to authenticated, service_role;

create function public.set_team_catalog_updater_change_ids_as_actor(
  p_team uuid, p_change boolean, p_expected_actor uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or p_expected_actor is distinct from auth.uid()
     or not private.can(p_team, 'process', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_change is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  insert into public.team_catalog_updaters (team_id, change_ids, updated_by, updated_at)
  values (p_team, p_change, auth.uid(), now())
  on conflict (team_id) do update
    set change_ids = excluded.change_ids,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at;
  return p_change;
end $$;
revoke all on function public.set_team_catalog_updater_change_ids_as_actor(uuid, boolean, uuid) from public, anon;
grant execute on function public.set_team_catalog_updater_change_ids_as_actor(uuid, boolean, uuid) to authenticated;

-- A new catalog starts with the space's choice.
select private.patch_function_097s(
  'private.seed_catalog_update_profile()'::regprocedure,
  $find$refresh_texts, grow_products, grow_count,$find$,
  $repl$refresh_texts, grow_products, grow_count, change_ids,$repl$);
select private.patch_function_097s(
  'private.seed_catalog_update_profile()'::regprocedure,
  $find$              then updater.grow_count end,$find$,
  $repl$              then updater.grow_count end,
         coalesce(updater.change_ids, true),$repl$);

drop function private.patch_function_097s(regprocedure, text, text);
notify pgrst, 'reload schema';
commit;
