-- What the space holds, for everybody in it (owner, 2026-12-28).
--
-- 1. A catalog in the trash counts under the trash. Its bytes stay under `catalogs` in the ledger,
--    because the ledger moves with what is written and erased, and a trashed catalog of an R2 space
--    keeps its video, its feed and its address for seven days (20270221110000). So a space that had
--    just trashed 211 catalogs still read «Catalogs: 56.9 GB». Which bytes only trashed catalogs hold
--    is asked when the numbers are read: no table changes, nothing is counted anew, and the sum stays
--    what admission checks against. What a live catalog also uses stays with the catalogs, once.
-- 2. The list of `catalogs` shows the live ones; the trashed are in the list of `trash`. A file of a
--    catalog that lies in the trash by itself has its own row there, so its bytes are left out of
--    the catalog's row: one file, one row.
-- 3. Whoever lives in a share of the team's pool is also told what the whole space holds and has:
--    three numbers, no segment, no name. Older clients do not read the key.
--
-- Only reads change. Rollback: supabase/migrations/ROLLBACK.md.

set lock_timeout = '1900ms';

-- 1. The segments, with what lies in the trash moved there -----------------------------------------

-- `p_people` null is the whole space; otherwise what those people are charged for, as their ledger
-- (20270331100000) counts it.
create function private.space_segments_with_trash(p_team uuid, p_people uuid[], p_segments jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with lying as materialized (
    select c.material_id, c.feed_bytes, c.feed_revision, c.created_by
    from public.team_product_catalogs as c
    join public.team_materials as m on m.id = c.material_id
    where c.team_id = p_team and m.lifecycle <> 'active'
  ), held as (
    select l.feed_bytes as bytes, false as shared from lying as l
    where l.feed_revision > 0 and (p_people is null or l.created_by = any (p_people))
    union all
    select copy.size_bytes, false
    from private.catalog_video_r2_copies as copy
    where copy.team_id = p_team and copy.space_counted
      and (p_people is null or copy.charged_to = any (p_people))
      and copy.id in (
        select u.copy_id from private.catalog_video_r2_uses as u
        where u.catalog_material_id in (select l.material_id from lying as l))
      and not exists (
        select 1 from private.catalog_video_r2_uses as u
        join public.team_materials as m on m.id = u.catalog_material_id
        where u.copy_id = copy.id and m.lifecycle = 'active')
    union all
    select image.size_bytes, false
    from private.launch_creative_images as image
    where image.team_id = p_team and image.space_counted
      and (p_people is null or image.charged_to = any (p_people))
      and image.id in (
        select u.image_id from private.launch_creative_image_uses as u
        where u.catalog_material_id in (select l.material_id from lying as l))
      and not exists (
        select 1 from private.launch_creative_image_uses as u
        join public.team_materials as m on m.id = u.catalog_material_id
        where u.image_id = image.id and m.lifecycle = 'active')
    union all
    -- A variation counts under `catalogs` while its file is live (20261226250000).
    select o.byte_size, o.usage_shared
    from public.space_objects as o
    where o.team_id = p_team and o.kind = 'original' and o.state = 'committed' and o.usage_category = 'catalogs'
      and (p_people is null or o.charged_to = any (p_people))
      and o.id in (
        select output.space_object_id
        from private.space_catalog_variant_sets as s
        join private.space_catalog_variants as v on v.set_id = s.id
        join public.team_materials as output on output.id = v.output_material_id
        where s.catalog_material_id in (select l.material_id from lying as l) and s.state <> 'canceled')
      and not exists (
        select 1
        from public.team_materials as file
        join private.space_catalog_variants as v on v.output_material_id = file.id
        join private.space_catalog_variant_sets as s on s.id = v.set_id and s.state <> 'canceled'
        left join public.team_materials as m on m.id = s.catalog_material_id
        where file.space_object_id = o.id and file.lifecycle = 'active'
          and coalesce(m.lifecycle, 'active') = 'active')
  ), sums as (
    select coalesce(sum(h.bytes), 0)::bigint as bytes, count(*)::bigint as objects,
           coalesce(sum(h.bytes) filter (where h.shared and p_people is null), 0)::bigint as shared
    from held as h
  ), moved as (
    -- Never more than the ledger has: the segments must add up to what is used.
    select least(sums.bytes, (c.s ->> 'bytes')::bigint) as bytes,
           least(sums.objects, (c.s ->> 'objects')::bigint) as objects,
           least(sums.shared, (c.s ->> 'sharedBytes')::bigint) as shared
    from sums cross join (
      select e.s from jsonb_array_elements(p_segments) as e(s) where e.s ->> 'category' = 'catalogs') as c
  )
  select case when coalesce((select moved.bytes + moved.objects from moved), 0) = 0 then p_segments else (
    select jsonb_agg(case e.s ->> 'category'
      when 'catalogs' then e.s || jsonb_build_object(
        'bytes', ((e.s ->> 'bytes')::bigint - moved.bytes)::text,
        'objects', (e.s ->> 'objects')::bigint - moved.objects,
        'sharedBytes', least((e.s ->> 'sharedBytes')::bigint - moved.shared,
                             (e.s ->> 'bytes')::bigint - moved.bytes)::text)
      when 'trash' then e.s || jsonb_build_object(
        'bytes', ((e.s ->> 'bytes')::bigint + moved.bytes)::text,
        'objects', (e.s ->> 'objects')::bigint + moved.objects,
        'sharedBytes', ((e.s ->> 'sharedBytes')::bigint + least(moved.shared, moved.bytes))::text)
      else e.s end order by e.at)
    from jsonb_array_elements(p_segments) with ordinality as e(s, at) cross join moved) end;
$$;
revoke all on function private.space_segments_with_trash(uuid, uuid[], jsonb)
  from public, anon, authenticated, service_role;

-- A catalog's row in the trash leaves out its files that are listed there themselves. What it
-- subtracts is counted as `space_catalog_breakdown` counts the variations.
create function private.space_catalog_filed_apart(p_team uuid, p_catalog uuid)
returns table (bytes bigint, shared bigint)
language sql
stable
security definer
set search_path = ''
as $$
  with outputs as (
    select distinct v.output_material_id as material_id
    from private.space_catalog_variant_sets as s
    join private.space_catalog_variants as v on v.set_id = s.id
    where s.catalog_material_id = p_catalog and s.team_id = p_team and s.state <> 'canceled'
      and v.output_material_id is not null
  )
  select coalesce(sum(o.byte_size), 0)::bigint,
    coalesce(sum(o.byte_size) filter (where exists (
      select 1 from public.space_object_refs as ref
      where ref.object_id = o.id and ref.counted
        and not (ref.owner_kind = 'material' and ref.owner_id in (select material_id from outputs)))), 0)::bigint
  from public.space_objects as o
  where o.team_id = p_team and o.kind = 'original' and o.state = 'committed' and o.usage_category = 'trash'
    and o.id in (select m.space_object_id from public.team_materials as m
                 where m.team_id = p_team and m.id in (select material_id from outputs));
$$;
revoke all on function private.space_catalog_filed_apart(uuid, uuid)
  from public, anon, authenticated, service_role;

-- 2. Who reads them --------------------------------------------------------------------------------

create or replace function pg_temp.edit(p_function regprocedure, variadic p_pairs text[])
returns void
language plpgsql
as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  for i in 1 .. array_length(p_pairs, 1) by 2 loop
    if (length(body) - length(replace(body, p_pairs[i], ''))) <> length(p_pairs[i]) then
      raise exception 'SPACE_STORAGE_PATCH_MISSING: % in %', left(p_pairs[i], 80), p_function;
    end if;
    body := replace(body, p_pairs[i], p_pairs[i + 1]);
  end loop;
  execute body;
end;
$$;

select pg_temp.edit('public.get_space_storage_summary(uuid)'::regprocedure,
  $a$    'segments', ($a$,
  $b$    'segments', private.space_segments_with_trash(p_team, null, ($b$,
  $a$usage.category = category.name));$a$,
  $b$usage.category = category.name)));$b$);

select pg_temp.edit('private.pool_share_view(uuid,uuid)'::regprocedure,
  $a$    'segments', ($a$,
  $b$    'segments', private.space_segments_with_trash(p_team,
      coalesce((select array_agg(p.user_id) from people as p), array[]::uuid[]), ($b$,
  $a$group by a.category) as k on k.category = c.name),$a$,
  $b$group by a.category) as k on k.category = c.name)),$b$);

-- The share stays the summary; the space's three numbers stand beside it.
select pg_temp.edit('private.pool_share_summary(uuid,uuid)'::regprocedure,
  $a$    'segments', v.r -> 'segments')$a$,
  $b$    'segments', v.r -> 'segments',
    'space', jsonb_build_object(
      'capacityBytes', private.space_capacity_bytes(p_team)::text,
      'usedBytes', private.space_used_bytes(p_team)::text,
      'reservedBytes', private.space_reserved_bytes(p_team)::text))$b$);

select pg_temp.edit('public.list_space_storage_items(uuid,text,text,text,text,integer)'::regprocedure,
  $a$      catalog.created_by as author_id, catalog.created_at as at,$a$,
  $b$      catalog.created_by as author_id,
      case when p_category = 'trash' then coalesce(material.trashed_at, catalog.created_at)
           else catalog.created_at end as at,$b$,
  $a$    where p_category = 'catalogs' and catalog.team_id = p_team$a$,
  $b$    where p_category in ('catalogs', 'trash') and catalog.team_id = p_team
      and (material.lifecycle = 'active') = (p_category = 'catalogs')$b$,
  $a$      (breakdown ->> 'totalBytes')::bigint as bytes, (breakdown ->> 'sharedBytes')::bigint as shared_bytes,
      (breakdown ->> 'freedBytes')::bigint as freed_bytes,$a$,
  $b$      (breakdown ->> 'totalBytes')::bigint - coalesce(apart.bytes, 0) as bytes,
      (breakdown ->> 'sharedBytes')::bigint - coalesce(apart.shared, 0) as shared_bytes,
      (breakdown ->> 'freedBytes')::bigint - coalesce(apart.bytes - apart.shared, 0) as freed_bytes,$b$,
  $a$    cross join lateral (select private.space_catalog_breakdown(p_team, catalog.material_id) as breakdown) b$a$,
  $b$    cross join lateral (select private.space_catalog_breakdown(p_team, catalog.material_id) as breakdown) b
    left join lateral private.space_catalog_filed_apart(p_team, catalog.material_id) as apart
      on p_category = 'trash'$b$);

reset lock_timeout;
