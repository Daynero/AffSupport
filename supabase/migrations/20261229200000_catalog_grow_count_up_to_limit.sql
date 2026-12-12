-- An update may add any number of products, up to what the catalog holds (owner, 2026-12-05:
-- «прибери цей бар'єр, головне щоб сумарно було не більше 2500, або обрізай якщо більше … тільки
-- не помилками а запобіжниками»).
--
-- The number a catalog is told to add was 1–50 (20261226960000). It is now 1–2 500, the most a
-- catalog holds (20261227600000). What stops a catalog past 2 500 is not this number but the
-- round itself, as before: the worker adds min(number, 2 500 − products), and the video recipe
-- takes least(number, 2 500 − products) rows; a full catalog adds none and does not fail. The
-- page clamps the field to 2 500 as it is typed, so the refusal here is never seen.

create function private.patch_function_0292(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_0292_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

alter table public.team_catalog_update_profiles
  drop constraint team_catalog_update_profiles_grow_count_range,
  add constraint team_catalog_update_profiles_grow_count_range check (grow_count between 1 and 2500);
alter table public.team_catalog_updaters
  drop constraint team_catalog_updaters_grow_count_range,
  add constraint team_catalog_updaters_grow_count_range check (grow_count between 1 and 2500);
alter table private.catalog_growth_video_recipes
  drop constraint catalog_growth_video_recipes_check,
  add constraint catalog_growth_video_recipes_check check (
    product_count > base_product_count
    and product_count <= base_product_count + 2500
    and product_count <= 2500);

select private.patch_function_0292(
  'public.patch_team_catalog_update_profile(uuid,uuid,bigint,jsonb)'::regprocedure,
  $f$p_patch ->> key !~ '^[0-9]{1,2}$'$f$, $r$p_patch ->> key !~ '^[0-9]{1,4}$'$r$);
select private.patch_function_0292(
  'public.patch_team_catalog_update_profile(uuid,uuid,bigint,jsonb)'::regprocedure,
  $f$(p_patch ->> key)::integer not between 1 and 50) then$f$,
  $r$(p_patch ->> key)::integer not between 1 and 2500) then$r$);
select private.patch_function_0292(
  'private.catalog_round_grow_count(jsonb)'::regprocedure,
  $f$p_snapshot ->> 'growCount' ~ '^[0-9]{1,2}$'$f$, $r$p_snapshot ->> 'growCount' ~ '^[0-9]{1,4}$'$r$);
select private.patch_function_0292(
  'private.catalog_round_grow_count(jsonb)'::regprocedure,
  $f$(p_snapshot ->> 'growCount')::integer between 1 and 50$f$,
  $r$(p_snapshot ->> 'growCount')::integer between 1 and 2500$r$);
select private.patch_function_0292(
  'public.set_team_catalog_updater_grow_count_as_actor(uuid,integer,uuid)'::regprocedure,
  $f$p_count not between 1 and 50 then$f$, $r$p_count not between 1 and 2500 then$r$);

drop function private.patch_function_0292(regprocedure, text, text);
notify pgrst, 'reload schema';
