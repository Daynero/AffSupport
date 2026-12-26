-- Two files with the same content share one public video, and both catalogs hold it.
--
-- A space keeps one public copy of a content (`catalog_video_r2_live_copy`), written down under the
-- file that asked first. `service_catalog_video_r2_resolve` gives its address to a catalog of the
-- second file too, but `private.space_catalog_use_copy` looked the copy up by the file, found none
-- and wrote nothing. Reproduced 2026-12-23 on the beta database: deleting the first catalog retired
-- the copy at once, and the live second catalog kept an address that answers 404.
--
-- The copy is looked up by the content, the file's own first. The use names the catalog's own file
-- and the shared copy: what retires a copy counts uses by the copy, and the guard of copies
-- (20270221100000) keeps the first file while the second catalog lives.
--
-- Additive; one body replaced, missing uses written. Reverse steps in ROLLBACK.md.

set lock_timeout = '1850ms';

create or replace function private.space_catalog_use_copy(p_catalog uuid, p_team uuid, p_material uuid, p_required boolean)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  c private.catalog_video_r2_copies%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('catalog-video-r2:' || p_team::text, 0));
  select copy.* into c
  from public.team_materials material
  join public.space_objects object on object.id = material.space_object_id and object.team_id = material.team_id
  join private.catalog_video_r2_copies copy on copy.team_id = material.team_id and copy.source_version = object.content_id
  where material.id = p_material and material.team_id = p_team and copy.state not in ('deleted', 'failed')
    -- Not one that is being erased, or whose object is gone and only the CDN was not told: brought
    -- back, it would be an address that answers 404 for good. `resolve` plans a new one instead.
    and (copy.state <> 'retiring' or (copy.last_error is null
      and (copy.lease_until is null or copy.lease_until <= pg_catalog.clock_timestamp())))
  order by (copy.source_material_id = p_material) desc, copy.created_at desc limit 1
  for update of copy;
  if c.id is null then
    if p_required then raise exception 'VIDEO_R2_SOURCE_UNAVAILABLE' using errcode = '55000'; end if;
    return;
  end if;
  if c.state = 'retiring' then
    update private.catalog_video_r2_copies set state = 'ready', retire_after = null, retire_reason = null where id = c.id;
  end if;
  update private.catalog_video_r2_copies set requested_by_catalog = p_catalog
   where id = c.id and requested_by_catalog is null;
  insert into private.catalog_video_r2_uses (catalog_material_id, source_material_id, copy_id, team_id)
  values (p_catalog, p_material, c.id, p_team)
  on conflict (catalog_material_id, source_material_id) do update set copy_id = excluded.copy_id, confirmed_at = clock_timestamp();
end;
$$;
revoke all on function private.space_catalog_use_copy(uuid, uuid, uuid, boolean) from public, anon, authenticated, service_role;

-- The live catalogs that were linked without a use: only where the copy still stands and is the
-- very address the catalog has.
do $missing$
declare
  r record;
begin
  for r in
    select distinct catalog.material_id, catalog.team_id, catalog.video_material_id
      from public.team_product_catalogs catalog
      join public.team_materials record on record.id = catalog.material_id
       and record.lifecycle = 'active' and record.connection_id is null
      join public.team_materials video on video.id = catalog.video_material_id and video.connection_id is null
      join public.space_objects object on object.id = video.space_object_id and object.team_id = video.team_id
      join private.catalog_video_r2_copies copy on copy.team_id = catalog.team_id
       and copy.source_version = object.content_id and copy.source_material_id <> video.id
       and copy.state not in ('deleted', 'failed')
     where strpos(coalesce(catalog.current_video_link, catalog.video_link, ''), copy.object_key) > 0
       and not exists (select 1 from private.catalog_video_r2_uses link
                        where link.catalog_material_id = catalog.material_id and link.copy_id = copy.id)
  loop
    begin
      perform private.space_catalog_use_copy(r.material_id, r.team_id, r.video_material_id, false);
    exception when others then
      raise warning 'catalog % keeps its address without a use: %', r.material_id, sqlerrm;
    end;
  end loop;
end;
$missing$;

reset lock_timeout;
