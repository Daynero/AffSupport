-- Material tags in the lists: every folder page, the folder tree and the picker list say which
-- tags each row carries, as `labels` (ids of the space's material tags, ordered as chips are
-- drawn; names and colours come from list_team_labels). Not `tags`, which is the old free text.
--
-- The two page functions are patched where they stand, so no later fix to them is undone. The
-- tree and list functions change their row type, so they are dropped and created again from
-- their last definitions (20261226120000; the R2 tree from 20261226420000) with one column more.
begin;

do $patch$
declare
  signature text;
  d text;
  needle text := $n$'tagColor', page.tag_color,$n$;
begin
  foreach signature in array array[
    'public.list_team_folder_page(uuid,text,text[],text,uuid,integer)',
    'private.space_list_folder_page(uuid,text,text[],text,uuid,integer)'
  ] loop
    d := pg_catalog.pg_get_functiondef(signature::regprocedure);
    if pg_catalog.strpos(d, 'team_material_label_ids') > 0 then continue; end if;
    if (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, needle, '')))
         / pg_catalog.length(needle) <> 1 then
      raise exception 'MATERIAL_LABELS_PAGE_PATCH_MISSING %', signature;
    end if;
    execute pg_catalog.replace(d, needle, needle || $r$
      'labels', private.team_material_label_ids(page.id),$r$);
  end loop;
end $patch$;

drop function public.list_team_folder_tree(uuid);
drop function private.space_list_folder_tree(uuid);

create function private.space_list_folder_tree(p_team uuid)
 returns table(id uuid, drive_file_id text, parent_folder_id text, selection_id uuid, name text, indexed_at timestamp with time zone, child_folder_count integer, child_file_count integer, thumbnail_ready_count integer, labels uuid[])
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  folder_count bigint;
  v_root uuid;
begin
  select team.storage_root_material_id into v_root from public.teams as team where team.id = p_team;
  select count(*) into folder_count
  from public.team_materials as material
  where material.team_id = p_team
    and material.connection_id is null
    and material.kind = 'folder'
    and material.lifecycle = 'active';
  if folder_count > 10000 then
    raise exception 'TREE_TOO_LARGE' using errcode = 'P0001';
  end if;

  return query
  with counts as (
    select child.parent_folder_id,
           count(*) filter (where child.kind = 'folder')::integer as folders,
           count(*) filter (
             where child.kind <> 'folder' and not private.is_housekeeping_name(child.name)
           )::integer as files,
           count(*) filter (where child.provider_thumbnail_state = 'ready')::integer as ready
    from public.team_materials as child
    where child.team_id = p_team
      and child.connection_id is null
      and child.lifecycle = 'active'
    group by child.parent_folder_id
  )
  select folder.id,
         -- 057 T029: an R2 folder's key is its own id.
         folder.id::text,
         folder.parent_folder_id,
         folder.selection_id,
         folder.name,
         coalesce(folder.folder_indexed_at, folder.created_at),
         coalesce(counts.folders, 0),
         coalesce(counts.files, 0),
         coalesce(counts.ready, 0),
         private.team_material_label_ids(folder.id)
  from public.team_materials as folder
  left join counts on counts.parent_folder_id = folder.id::text
  where folder.team_id = p_team
    and folder.connection_id is null
    and folder.kind = 'folder'
    and folder.lifecycle = 'active'
    and folder.id is distinct from v_root
  order by lower(folder.name), folder.id;
end;
$function$;

create function public.list_team_folder_tree(p_team uuid)
 RETURNS TABLE(id uuid, drive_file_id text, parent_folder_id text, selection_id uuid, name text, indexed_at timestamp with time zone, child_folder_count integer, child_file_count integer, thumbnail_ready_count integer, labels uuid[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  active_connection uuid;
  folder_count bigint;
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  -- 057: an R2 space counts children by folder id, without a Drive connection.
  if private.space_is_r2(p_team) then
    return query select * from private.space_list_folder_tree(p_team);
    return;
  end if;
  select connection.id into active_connection
  from public.team_drive_connections as connection
  where connection.team_id = p_team
    and connection.state in ('connected', 'needs_reauth', 'root_missing')
  order by connection.connected_at desc nulls last
  limit 1;
  if active_connection is null then
    return;
  end if;

  select count(*) into folder_count
  from public.team_materials as material
  where material.team_id = p_team
    and material.connection_id = active_connection
    and material.kind = 'folder'
    and material.lifecycle = 'active';
  if folder_count > 10000 then
    raise exception 'TREE_TOO_LARGE' using errcode = 'P0001';
  end if;

  return query
  with counts as (
    select child.parent_folder_id,
           count(*) filter (where child.kind = 'folder')::integer as folders,
           count(*) filter (
             where child.kind <> 'folder' and not private.is_housekeeping_name(child.name)
           )::integer as files,
           count(*) filter (where child.provider_thumbnail_state = 'ready')::integer as ready
    from public.team_materials as child
    where child.team_id = p_team
      and child.connection_id = active_connection
      and child.lifecycle = 'active'
    group by child.parent_folder_id
  )
  select folder.id,
         folder.drive_file_id,
         folder.parent_folder_id,
         folder.selection_id,
         folder.name,
         folder.folder_indexed_at,
         coalesce(counts.folders, 0),
         coalesce(counts.files, 0),
         coalesce(counts.ready, 0),
         private.team_material_label_ids(folder.id)
  from public.team_materials as folder
  left join counts on counts.parent_folder_id = folder.drive_file_id
  where folder.team_id = p_team
    and folder.connection_id = active_connection
    and folder.kind = 'folder'
    and folder.lifecycle = 'active'
  order by lower(folder.name), folder.id;
end;
$function$;

drop function public.list_team_materials(uuid, text);

create function public.list_team_materials(p_team uuid, p_parent_folder_id text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, team_id uuid, drive_file_id text, parent_folder_id text, name text, kind text, category text, mime_type text, file_extension text, size_bytes bigint, modified_at timestamp with time zone, preview_state text, labels uuid[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  active_connection_id uuid;
  resolved_parent_folder_id text;
begin
  if not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;

  -- 057: an R2 space reads its folders by id, without a Drive connection.
  if private.space_is_r2(p_team) then
    return query
    select material.id, material.team_id, material.drive_file_id, material.parent_folder_id,
           material.name, material.kind, material.category, material.mime_type,
           material.file_extension, material.size_bytes, material.modified_at, material.preview_state,
           private.team_material_label_ids(material.id)
    from public.team_materials as material
    where material.team_id = p_team
      and material.connection_id is null
      and material.lifecycle = 'active'
      and material.parent_folder_id = coalesce(p_parent_folder_id,
        (select team.storage_root_material_id::text from public.teams as team where team.id = p_team))
    order by material.kind desc, lower(material.name), material.id
    limit 500;
    return;
  end if;

  select connection.id, connection.root_folder_id
    into active_connection_id, resolved_parent_folder_id
  from public.team_drive_connections as connection
  where connection.team_id = p_team
    and connection.state = 'connected'
  limit 1;

  resolved_parent_folder_id := coalesce(p_parent_folder_id, resolved_parent_folder_id);

  return query
  select material.id,
         material.team_id,
         material.drive_file_id,
         material.parent_folder_id,
         material.name,
         material.kind,
         material.category,
         material.mime_type,
         material.file_extension,
         material.size_bytes,
         material.modified_at,
         material.preview_state,
         private.team_material_label_ids(material.id)
  from public.team_materials as material
  where material.team_id = p_team
    and material.connection_id = active_connection_id
    and material.lifecycle = 'active'
    and material.parent_folder_id is not distinct from resolved_parent_folder_id
  order by material.kind desc, lower(material.name), material.id
  limit 500;
end;
$function$;

revoke all on function private.space_list_folder_tree(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.list_team_folder_tree(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.list_team_folder_tree(uuid) to authenticated;
revoke all on function public.list_team_materials(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.list_team_materials(uuid, text) to authenticated;

comment on function public.list_team_materials(uuid, text) is
  'Caller-checked catalog listing; material rows are scoped to the currently connected Drive root.';

commit;
