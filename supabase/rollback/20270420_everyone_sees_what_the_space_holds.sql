-- Takes 20270420100000 back: the reads as they were. Safe to run once; nothing is stored.

begin;
set local lock_timeout = '1900ms';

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
  $a$    'trashBytes', private.space_trash_bytes(p_team, null)::text,
    'segments', ($a$,
  $b$    'segments', ($b$);

select pg_temp.edit('private.pool_share_summary(uuid,uuid)'::regprocedure,
  $a$    'segments', v.r -> 'segments',
    'trashBytes', private.space_trash_bytes(p_team, coalesce(private.pool_mine(p_team, p_user), array[]::uuid[]))::text,
    'space', jsonb_build_object(
      'capacityBytes', private.space_capacity_bytes(p_team)::text,
      'usedBytes', private.space_used_bytes(p_team)::text,
      'reservedBytes', private.space_reserved_bytes(p_team)::text))$a$,
  $b$    'segments', v.r -> 'segments')$b$);

select pg_temp.edit('public.list_space_storage_items(uuid,text,text,text,text,integer)'::regprocedure,
  $a$    where p_category = 'catalogs' and catalog.team_id = p_team and material.lifecycle = 'active'$a$,
  $b$    where p_category = 'catalogs' and catalog.team_id = p_team$b$,
  $a$  gone as (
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
  named as ($a$,
  $b$  named as ($b$,
  $a$    from gone as items left join public.profiles profile on profile.id = items.author_id$a$,
  $b$    from items left join public.profiles profile on profile.id = items.author_id$b$);

select pg_temp.edit('private.space_catalog_breakdown(uuid,uuid)'::regprocedure,
  $a$where other.copy_id = copy.id and other.catalog_material_id <> p_catalog
          and exists (select 1 from public.team_materials m where m.id = other.catalog_material_id and m.lifecycle = 'active'))$a$,
  $b$where other.copy_id = copy.id and other.catalog_material_id <> p_catalog)$b$,
  $a$where other.image_id = image.id and other.catalog_material_id <> p_catalog
          and exists (select 1 from public.team_materials m where m.id = other.catalog_material_id and m.lifecycle = 'active'))$a$,
  $b$where other.image_id = image.id and other.catalog_material_id <> p_catalog)$b$);

drop function public.list_team_trashed_materials_v2(uuid, integer, timestamptz, uuid);
CREATE FUNCTION public.list_team_trashed_materials_v2(p_team uuid, p_limit integer DEFAULT 50, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, name text, kind text, trashed_at timestamp with time zone, parent_path_hint text)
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
    select material.id, material.name, material.kind, material.trashed_at, parent.name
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
  select material.id, material.name, material.kind, material.trashed_at, parent.name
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

drop function private.space_trash_bytes(uuid, uuid[]);
drop function private.space_trash_items(uuid, uuid[]);

commit;
