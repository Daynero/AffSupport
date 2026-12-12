-- The space's batch (transcripts, landings) sees an R2 space's files (owner, 2026-12-04).
--
-- "Process → transcripts" over an R2 space found nothing to do: the batch named a file's
-- version as its Drive version or checksum, and a file in Soty storage has neither — its
-- content is `space_objects.content_id`. Every R2 video dropped out of the scan, the window
-- read zero and Start stayed off, with no error anywhere. The 057 inventory left these
-- functions "an empty Drive answer until their own task"; this is that task.
--
-- The same version is now read the way `list_video_text_variants` already reads it
-- (20261226430000): Drive version, then checksum, then the content of the file's object.
-- A Drive file has a Drive version, so nothing changes for a Drive space.
--
-- The three batch functions are patched in place, as 20261226430000 patched its own, so their
-- long bodies are not copied here a second time; the patch refuses to run when the text it
-- replaces is not exactly where it was. The processing context gets an R2 branch: a folder in
-- Soty storage is a material whose id is the file's parent, with no Drive connection.

do $patch$
declare
  d text;
  target record;
  needle text;
  occurrences integer;
begin
  for target in
    select * from (values
      ('public.scan_library_requirements(uuid,text,uuid[],boolean,text[])', 'material', 5),
      ('public.claim_library_job(uuid,uuid,text[],text,uuid[])', 'material', 1),
      ('public.service_accept_library_result(uuid,uuid,uuid,uuid,text,uuid,text)', 'source', 1)
    ) as t(signature, alias, expected)
  loop
    d := pg_get_functiondef(target.signature::regprocedure);
    if strpos(d, 'space_objects') > 0 then
      continue;
    end if;
    needle := format(
      $n$coalesce(nullif(%1$s.drive_version,''), nullif(%1$s.checksum,''))$n$,
      target.alias
    );
    occurrences := (length(d) - length(replace(d, needle, ''))) / length(needle);
    if occurrences <> target.expected then
      raise exception 'LIBRARY_R2_PATCH_MISMATCH % found % expected %',
        target.signature, occurrences, target.expected;
    end if;
    d := replace(d, needle, format(
      $r$coalesce(nullif(%1$s.drive_version,''), nullif(%1$s.checksum,''),
      (select object.content_id from public.space_objects as object
        where object.id = %1$s.space_object_id and object.team_id = %1$s.team_id))$r$,
      target.alias
    ));
    execute d;
  end loop;
end $patch$;

create or replace function public.get_library_processing_context(
  p_team uuid,
  p_source uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  payload jsonb;
  r2 boolean := private.space_is_r2(p_team);
begin
  if auth.uid() is null or not private.can(p_team, 'process', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'sourceMaterialId', source.id,
    'sourceName', source.name,
    'category', source.category,
    'destinationFolderId', folder.id
  ) into payload
  from public.team_materials as source
  join public.team_materials as folder
    on folder.team_id = source.team_id
   and folder.kind = 'folder' and folder.lifecycle = 'active'
   and (
     -- Drive: the folder is found by its Drive id within the same connection (unchanged).
     (not r2
       and folder.connection_id = source.connection_id
       and folder.drive_file_id = source.parent_folder_id)
     -- Soty storage: the parent is the folder's own id.
     or (r2 and folder.id::text = source.parent_folder_id)
   )
  where source.id = p_source and source.team_id = p_team
    and source.lifecycle = 'active'
    and coalesce(source.library_stage, 'library') = 'library';
  if payload is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  return payload;
end;
$$;
