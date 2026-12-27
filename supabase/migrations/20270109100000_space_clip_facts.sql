-- Studio (087): what a montage needs to know about its clips, in one call.
--
-- Reading a folder of 82 clips cost 82 browser reads of the file's metadata plus 82 note calls
-- (get_team_material_note), about seven seconds. The length and the frame size of an R2 file are
-- already on its object (`space_objects.duration_ms / width / height`, recorded at upload), and
-- the note is on the material, so one function answers for any number of files.
--
-- Same door as `get_team_material_note`: a member who may view the space, anyone else gets
-- PERMISSION_DENIED. Only live files of the space come back: a file in the trash, a file gone
-- missing, a folder or a file of another space is simply absent, so the caller reads "gone" from
-- what did not come back. A file with no recorded length comes back with a null one, and the
-- browser measures it as before.
--
-- Forward-only: adds one function. Reverse step in ROLLBACK.md.

create or replace function public.space_clip_facts(p_team uuid, p_materials uuid[])
returns table (
  id uuid,
  content_id text,
  name text,
  duration_ms bigint,
  width integer,
  height integer,
  note text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_materials is null or pg_catalog.cardinality(p_materials) > 500 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  return query
  select material.id,
         object.content_id,
         material.name,
         object.duration_ms,
         object.width,
         object.height,
         material.note
  from public.team_materials as material
  left join public.space_objects as object
    on object.id = material.space_object_id
   and object.team_id = material.team_id
  where material.team_id = p_team
    and material.id = any (p_materials)
    and material.kind <> 'folder'
    and material.lifecycle = 'active';
end;
$$;

revoke all on function public.space_clip_facts(uuid, uuid[])
from public, anon, authenticated, service_role;
grant execute on function public.space_clip_facts(uuid, uuid[]) to authenticated;
