-- A catalog of an R2 space is deleted at once and for good.
--
-- Owner, 2026-12-05: «з якою логікою ми відправляємо каталог в корзину а відос видаляємо? навіщо
-- такий каталог потрібен без відео? його вже не воставновити. Тому видаляємо все одразу».
-- Trashing a catalog in an R2 space retires its public video copies in the same transaction
-- (20261226200000), so the row left in the trash for thirty days was a catalog nobody could bring
-- back to work. It now leaves with them:
--
-- 1. `service_purge_trashed_space_catalogs` deletes the trashed catalogs among the given
--    materials for good. space-storage calls it right after a trash, whoever asked (the storage
--    list, the catalog manager, the explorer). A catalog something else still refers to stays in
--    the trash, as «Очистити кошик» leaves it.
-- 2. A catalog deleted for good takes the copies its updater made (20261227200000): its spare
--    and its video in use were files in «Restitched» that stayed behind with no catalog — and
--    with them their bytes. A copy a launch keeps, or anything else refers to, stays.
-- 3. A run still making the catalog's next video is canceled: its result has nowhere to go.
--
-- Drive spaces see no change: every step looks only at files of an R2 space.
-- Forward-only; reverse steps in ROLLBACK.md.

-- 1. Trashed catalogs leave for good ---------------------------------------------------------------

create function public.service_purge_trashed_space_catalogs(p_actor uuid, p_team uuid, p_ids uuid[])
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_ids uuid[];
  v_deleted integer := 0;
begin
  if p_ids is null or cardinality(p_ids) = 0 then
    return jsonb_build_object('deleted', 0, 'kept', 0);
  end if;
  if cardinality(p_ids) > 1000 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform 1 from public.teams where id = p_team for no key update;
  perform private.require_space_actor(p_team, p_actor, 'delete');
  select coalesce(array_agg(material.id), '{}') into v_ids
  from public.team_materials material
  where material.team_id = p_team and material.connection_id is null and material.lifecycle = 'trashed'
    and material.id = any(p_ids)
    and exists (select 1 from public.team_product_catalogs catalog where catalog.material_id = material.id);
  if cardinality(v_ids) = 0 then
    return jsonb_build_object('deleted', 0, 'kept', 0);
  end if;
  v_deleted := private.space_trash_delete(p_team, v_ids, 'trash_emptied');
  if v_deleted > 0 then
    perform private.space_content_changed(p_team, null, true);
  end if;
  return jsonb_build_object('deleted', v_deleted, 'kept', cardinality(v_ids) - v_deleted);
end;
$$;
revoke all on function public.service_purge_trashed_space_catalogs(uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.service_purge_trashed_space_catalogs(uuid, uuid, uuid[]) to service_role;

-- 2. The updater's copies leave with their catalog -------------------------------------------------

create function private.space_catalog_copy_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_previous text := coalesce(pg_catalog.current_setting('soty.space_purge_reason', true), '');
begin
  -- Only when the catalog itself is gone; a copy forgotten for any other reason keeps its file.
  if exists (select 1 from public.team_product_catalogs c where c.material_id = old.catalog_material_id) then
    return null;
  end if;
  if not exists (select 1 from public.team_materials m
                  where m.id = old.material_id and m.team_id = old.team_id and m.connection_id is null) then
    return null;
  end if;
  if private.launch_output_retained(old.team_id, old.material_id) then return null; end if;
  perform pg_catalog.set_config('soty.space_purge_reason', 'catalog_deleted', true);
  begin
    -- Its own provenance goes with it (the link restricts the delete); anything made from it
    -- since still restricts it, and then the file stays.
    delete from public.team_material_links
     where team_id = old.team_id and derivative_material_id = old.material_id and relation = 'processed_from';
    delete from public.team_materials
     where id = old.material_id and team_id = old.team_id and connection_id is null;
  exception when foreign_key_violation then
    -- Still referenced elsewhere (a task, a launch): the file stays where it is.
    null;
  end;
  perform pg_catalog.set_config('soty.space_purge_reason', v_previous, true);
  return null;
end;
$$;
revoke all on function private.space_catalog_copy_removed() from public, anon, authenticated;
create trigger space_catalog_copy_removed after delete on public.team_catalog_restitch_copies
for each row execute function private.space_catalog_copy_removed();

-- 3. A run making the next video of a catalog that is gone is canceled -----------------------------

create function private.space_catalog_spare_job_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.operation_id is null or not private.space_is_r2(old.team_id) then return null; end if;
  if exists (select 1 from public.team_product_catalogs c where c.material_id = old.catalog_material_id) then
    return null;
  end if;
  if exists (select 1 from public.team_operations o
              where o.id = old.operation_id and o.state in ('pending', 'running')) then
    perform public.service_transition_team_operation(old.operation_id, 'canceled', 'canceled', 0, null, null, false);
  end if;
  return null;
end;
$$;
revoke all on function private.space_catalog_spare_job_removed() from public, anon, authenticated;
create trigger space_catalog_spare_job_removed after delete on private.catalog_restitch_jobs
for each row execute function private.space_catalog_spare_job_removed();
