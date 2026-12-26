-- A round of a catalog whose file is a second copy of the same content writes its use down.
--
-- 20270221104000 made the link of such a catalog hold the shared public video. A round confirms the
-- link again through `service_catalog_video_r2_confirm_use`, which looked the copy up by the file it
-- is written under: for the second file it found none, refused with VIDEO_R2_CATALOG_WRITE_FAILED,
-- and a use lost on the way (the catalog lay in the trash and came back) was never written again.
-- In an R2 space the copy is now looked up by the content, and the use names the catalog's own file.
--
-- Together with it: neither the confirm nor `service_catalog_video_r2_resolve` brings back a copy
-- whose object is erased already and only the CDN was not told (`retiring` with an error). Such an
-- address answers 404 for good; left alone the copy is deleted within minutes and a new one is made.
--
-- Drive spaces look the copy up as before. Additive; reverse steps in ROLLBACK.md.

set lock_timeout = '1950ms';

create function private.patch_body_0221106000(p_function regprocedure, p_from text, p_to text) returns void
language plpgsql set search_path = '' as $$
declare v_body text := pg_catalog.pg_get_functiondef(p_function);
begin
  if position(p_to in v_body) > 0 then return; end if;
  if (length(v_body) - length(replace(v_body, p_from, ''))) <> length(p_from) then
    raise exception 'TWIN_CONFIRM_BODY_MOVED %', p_function using errcode = '55000';
  end if;
  execute replace(v_body, p_from, p_to);
end;
$$;

select private.patch_body_0221106000('public.service_catalog_video_r2_confirm_use(uuid,text,jsonb,uuid)'::regprocedure,
  $a$where id=(item->>'copyId')::uuid and team_id=m.team_id and source_material_id=(item->>'sourceMaterialId')::uuid for update$a$,
  $a$where id=(item->>'copyId')::uuid and team_id=m.team_id and (source_material_id=(item->>'sourceMaterialId')::uuid
      or (private.space_is_r2(m.team_id) and source_version=(select object.content_id from public.team_materials material
        join public.space_objects object on object.id=material.space_object_id and object.team_id=material.team_id
        where material.id=(item->>'sourceMaterialId')::uuid and material.team_id=m.team_id))) for update$a$);
select private.patch_body_0221106000('public.service_catalog_video_r2_confirm_use(uuid,text,jsonb,uuid)'::regprocedure,
  $a$where team_id=m.team_id and source_material_id=(item->>'sourceMaterialId')::uuid and source_version=item->>'sourceVersion' and state not in ('deleted','failed') for update$a$,
  $a$where team_id=m.team_id and (source_material_id=(item->>'sourceMaterialId')::uuid or private.space_is_r2(m.team_id)) and source_version=item->>'sourceVersion' and state not in ('deleted','failed') for update$a$);
select private.patch_body_0221106000('public.service_catalog_video_r2_confirm_use(uuid,text,jsonb,uuid)'::regprocedure,
  $a$values(v_catalog,c.source_material_id,c.id,m.team_id)$a$,
  $a$values(v_catalog,(item->>'sourceMaterialId')::uuid,c.id,m.team_id)$a$);
select private.patch_body_0221106000('public.service_catalog_video_r2_confirm_use(uuid,text,jsonb,uuid)'::regprocedure,
  $a$if not found or c.state not in ('ready','retiring') then$a$,
  $a$if not found or c.state not in ('ready','retiring') or (c.state='retiring' and c.last_error is not null and private.space_is_r2(m.team_id)) then$a$);
select private.patch_body_0221106000('public.service_catalog_video_r2_resolve(uuid,uuid,text,bigint,text,text,uuid,uuid,boolean)'::regprocedure,
  $a$if c.state='retiring' and (c.lease_until is null or c.lease_until<=clock_timestamp()) then$a$,
  $a$if c.state='retiring' and (c.last_error is null or not private.space_is_r2(c.team_id)) and (c.lease_until is null or c.lease_until<=clock_timestamp()) then$a$);

drop function private.patch_body_0221106000(regprocedure, text, text);

reset lock_timeout;
