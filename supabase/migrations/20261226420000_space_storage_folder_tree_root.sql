-- 057 beta acceptance 2026-11-28: the folder tree of an R2 space.
--
-- private.space_list_folder_tree (20261226120000) listed the space's own root folder as a folder,
-- so the explorer tree showed «All files → <space name> → …», one level deeper than a Drive space
-- (whose root is its connection, not a row). And an R2 folder has no Drive index, so its
-- `folder_indexed_at` stayed null and every folder of an R2 space read «still being read…» forever.
--
-- * The root (teams.storage_root_material_id) is left out: its children are the top level, as the
--   Drive root's are; «All files» is the root.
-- * `indexed_at` is the folder's creation time when there is no index time: an R2 folder is known
--   whole the moment it exists.
--
-- Drive spaces: list_team_folder_tree reaches this function only for an R2 space.

create or replace function private.space_list_folder_tree(p_team uuid)
 returns table(id uuid, drive_file_id text, parent_folder_id text, selection_id uuid, name text, indexed_at timestamp with time zone, child_folder_count integer, child_file_count integer, thumbnail_ready_count integer)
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
         coalesce(counts.ready, 0)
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
revoke all on function private.space_list_folder_tree(uuid) from public, anon, authenticated;
