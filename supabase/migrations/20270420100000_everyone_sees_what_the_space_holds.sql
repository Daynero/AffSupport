-- What the space holds, for everybody in it (owner, 2026-12-28).
--
-- 1. What lies in the trash is told apart. It takes none of the space (20270411110000 takes a
--    deleted thing out of the ledger), so no segment has it; `trashBytes` beside the segments says
--    how much is still kept there. Whoever lives in a share is told of their own.
-- 2. The list of `catalogs` shows the live ones; the trashed are in the list of `trash`, a catalog
--    with the files that went along as one row. Erasing anything there frees nothing.
-- 3. Whoever lives in a share of the team's pool is also told what the whole space holds and has:
--    three numbers, no segment, no name.
-- 4. The trash says of each thing when it goes: what was deleted before the one-day trash keeps
--    its seven days, so the day is the server's to tell.
--
-- Older clients do not read the new keys. Only reads change. Rollback: supabase/migrations/ROLLBACK.md.

set lock_timeout = '1900ms';

-- The accounting stands first: without it the trash of every R2 space would fail at the first look.
select 'private.space_trash_until(timestamptz)'::regprocedure;

-- 1. What the trash holds --------------------------------------------------------------------------

-- One row for each thing that lies there, and each byte once. A catalog weighs its feed, the videos
-- and pictures only trashed catalogs still use (a shared one is the first catalog's), and the files
-- that went into the trash with it; a file deleted by itself has its own row. `p_people` null is
-- the whole space; otherwise what those people are charged for, as their ledger (20270331100000)
-- counts it, under catalogs of their own: what another's catalog still holds is not named here.
create function private.space_trash_items(p_team uuid, p_people uuid[])
returns table (kind text, id uuid, object_id uuid, bytes bigint)
language sql
stable
rows 200
security definer
set search_path = ''
as $$
  with lying as materialized (
    -- A feed the accounting has not let go of yet (20270411110000) is still in what is used.
    select c.material_id, case when c.feed_revision > 0 and exists (
      select 1 from private.space_catalog_uncounted as gone where gone.catalog_id = c.material_id)
      then c.feed_bytes else 0 end as feed
    from public.team_product_catalogs as c
    join public.team_materials as m on m.id = c.material_id
    where c.team_id = p_team and m.lifecycle = 'trashed'
      and (p_people is null or c.created_by = any (p_people))
  ), files as (
    select distinct on (o.id) o.id as object_id, o.byte_size, m.id, l.material_id as catalog
    from public.space_objects as o
    join public.team_materials as m
      on m.space_object_id = o.id and m.team_id = p_team and m.lifecycle = 'trashed'
    left join lying as l on l.material_id = m.folder_trash_root
    where o.team_id = p_team and o.kind = 'original' and o.state = 'committed'
      and (p_people is null or o.charged_to = any (p_people))
      and o.id in (select ref.object_id from public.space_object_refs as ref
                   where ref.team_id = p_team and ref.category = 'trash')
      and not exists (select 1 from public.space_object_refs as ref
                      where ref.object_id = o.id and ref.counted)
    order by o.id, l.material_id nulls first, m.created_at, m.id
  ), media as (
    select (select u.catalog_material_id from private.catalog_video_r2_uses as u
            join lying as l on l.material_id = u.catalog_material_id
            where u.copy_id = copy.id order by u.catalog_material_id limit 1) as catalog, copy.size_bytes
    from private.catalog_video_r2_copies as copy
    where copy.team_id = p_team and copy.state in ('ready', 'retiring') and not copy.space_counted
      and (p_people is null or copy.charged_to = any (p_people))
      and not exists (select 1 from private.catalog_video_r2_uses as u
                      join public.team_materials as m on m.id = u.catalog_material_id
                      where u.copy_id = copy.id and m.lifecycle = 'active')
    union all
    select (select u.catalog_material_id from private.launch_creative_image_uses as u
            join lying as l on l.material_id = u.catalog_material_id
            where u.image_id = image.id order by u.catalog_material_id limit 1), image.size_bytes
    from private.launch_creative_images as image
    where image.team_id = p_team and image.state in ('ready', 'retiring') and not image.space_counted
      and (p_people is null or image.charged_to = any (p_people))
      and not exists (select 1 from private.launch_creative_image_uses as u
                      join public.team_materials as m on m.id = u.catalog_material_id
                      where u.image_id = image.id and m.lifecycle = 'active')
  ), weight as (
    select held.catalog, sum(held.bytes) as bytes
    from (
      select f.catalog, f.byte_size as bytes from files as f
      union all select media.catalog, media.size_bytes from media
      union all select l.material_id, l.feed from lying as l) as held
    where held.catalog is not null
    group by held.catalog
  )
  select 'file', f.id, f.object_id, f.byte_size from files as f where f.catalog is null
  union all
  select 'catalog', w.catalog, null, w.bytes::bigint from weight as w;
$$;
revoke all on function private.space_trash_items(uuid, uuid[]) from public, anon, authenticated, service_role;

create function private.space_trash_bytes(p_team uuid, p_people uuid[])
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(item.bytes), 0)::bigint from private.space_trash_items(p_team, p_people) as item;
$$;
revoke all on function private.space_trash_bytes(uuid, uuid[]) from public, anon, authenticated, service_role;

-- 2. Who reads it ----------------------------------------------------------------------------------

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
  $b$    'trashBytes', private.space_trash_bytes(p_team, null)::text,
    'segments', ($b$);

-- The share stays the summary; its own trash and the space's three numbers stand beside it.
select pg_temp.edit('private.pool_share_summary(uuid,uuid)'::regprocedure,
  $a$    'segments', v.r -> 'segments')$a$,
  $b$    'segments', v.r -> 'segments',
    'trashBytes', private.space_trash_bytes(p_team, coalesce(private.pool_mine(p_team, p_user), array[]::uuid[]))::text,
    'space', jsonb_build_object(
      'capacityBytes', private.space_capacity_bytes(p_team)::text,
      'usedBytes', private.space_used_bytes(p_team)::text,
      'reservedBytes', private.space_reserved_bytes(p_team)::text))$b$);

select pg_temp.edit('public.list_space_storage_items(uuid,text,text,text,text,integer)'::regprocedure,
  $a$    where p_category = 'catalogs' and catalog.team_id = p_team$a$,
  $b$    where p_category = 'catalogs' and catalog.team_id = p_team and material.lifecycle = 'active'$b$,
  $a$  named as ($a$,
  $b$  gone as (
    select items.* from items
    union all
    -- What lies in the trash takes no space, so erasing it frees none.
    select lying.kind, lying.id, material.name, lying.bytes, 0::bigint, 0::bigint,
      case when lying.kind = 'catalog'
        then (select catalog.created_by from public.team_product_catalogs catalog where catalog.material_id = lying.id)
        else (select upload.actor_id from public.space_uploads upload
          where upload.object_id = lying.object_id and upload.state = 'committed'
          order by upload.created_at limit 1) end,
      material.trashed_at, material.parent_folder_id,
      case when lying.kind = 'file' then material.category end,
      case when lying.kind = 'file' then material.mime_type end, material.lifecycle
    from private.space_trash_items(p_team, v_mine) lying
    join public.team_materials material on material.id = lying.id
    where p_category = 'trash'
  ),
  named as ($b$,
  $a$    from items left join public.profiles profile on profile.id = items.author_id$a$,
  $b$    from gone as items left join public.profiles profile on profile.id = items.author_id$b$);

-- What only a trashed catalog shares goes with this one: it is no reason to say «shared».
select pg_temp.edit('private.space_catalog_breakdown(uuid,uuid)'::regprocedure,
  $a$where other.copy_id = copy.id and other.catalog_material_id <> p_catalog)$a$,
  $b$where other.copy_id = copy.id and other.catalog_material_id <> p_catalog
          and exists (select 1 from public.team_materials m where m.id = other.catalog_material_id and m.lifecycle = 'active'))$b$,
  $a$where other.image_id = image.id and other.catalog_material_id <> p_catalog)$a$,
  $b$where other.image_id = image.id and other.catalog_material_id <> p_catalog
          and exists (select 1 from public.team_materials m where m.id = other.catalog_material_id and m.lifecycle = 'active'))$b$);

-- 3. When a deleted thing goes ---------------------------------------------------------------------

-- One more column; its callers name the ones they read.
drop function public.list_team_trashed_materials_v2(uuid, integer, timestamptz, uuid);

CREATE FUNCTION public.list_team_trashed_materials_v2(p_team uuid, p_limit integer DEFAULT 50, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, name text, kind text, trashed_at timestamp with time zone, parent_path_hint text,
               delete_after timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if (p_before is null) <> (p_before_id is null)
     or (p_before is not null and not pg_catalog.isfinite(p_before)) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- 057: an R2 row names its parent folder by id.
  if private.space_is_r2(p_team) then
    return query
    select material.id, material.name, material.kind, material.trashed_at, parent.name,
           private.space_trash_until(material.trashed_at)
    from public.team_materials as material
    left join public.team_materials as parent
      on parent.team_id = material.team_id
     and parent.id::text = material.parent_folder_id
     and parent.kind = 'folder'
    where material.team_id = p_team and material.lifecycle = 'trashed'
      and material.connection_id is null
      and material.trashed_at is not null and material.folder_trash_root is null
      and (p_before is null or (material.trashed_at, material.id) < (p_before, p_before_id))
    order by material.trashed_at desc, material.id desc
    limit p_limit;
    return;
  end if;
  return query
  -- Drive empties its own bin, on its own day.
  select material.id, material.name, material.kind, material.trashed_at, parent.name, null::timestamptz
  from public.team_materials as material
  left join public.team_materials as parent
    on parent.team_id = material.team_id
   and parent.drive_file_id = material.parent_folder_id
   and parent.kind = 'folder'
  where material.team_id = p_team and material.lifecycle = 'trashed'
    and not exists (select 1 from private.catalog_video_r2_preferences as pref
                    where pref.catalog_material_id = material.id and pref.enabled)
    and material.trashed_at is not null and material.folder_trash_root is null
    and (p_before is null or (material.trashed_at, material.id) < (p_before, p_before_id))
  order by material.trashed_at desc, material.id desc
  limit p_limit;
end;
$function$;
revoke all on function public.list_team_trashed_materials_v2(uuid, integer, timestamptz, uuid)
  from public, anon, service_role;
grant execute on function public.list_team_trashed_materials_v2(uuid, integer, timestamptz, uuid)
  to authenticated;

reset lock_timeout;
