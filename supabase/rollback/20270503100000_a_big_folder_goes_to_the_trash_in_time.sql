-- Takes 20270503100000 back: every file of a folder is counted by itself again, and a folder of some
-- thousands of files can run into the 8 s of a call and not go to the trash at all.
--   psql -v ON_ERROR_STOP=1 -f supabase/rollback/20270503100000_a_big_folder_goes_to_the_trash_in_time.sql
begin;
set local lock_timeout = '1900ms';

CREATE OR REPLACE FUNCTION private.track_catalog_settings_observation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare id uuid; material uuid;
begin
  if tg_table_name = 'team_materials' then
    material := case when tg_op = 'DELETE' then old.id else new.id end;
    -- The sheet itself and catalogs whose original/current companion is this video.
    for id in
      select candidate from (
        select material as candidate
        union select catalog.material_id from public.team_product_catalogs as catalog
          left join public.team_materials as sheet on sheet.id = catalog.material_id
          where catalog.video_material_id = material or sheet.companion_of = material
      ) as affected
      where exists(select 1 from public.team_catalog_update_profiles where catalog_material_id = candidate)
         or exists(select 1 from private.catalog_settings_journal where catalog_material_id = candidate)
      order by candidate
    loop perform private.record_catalog_settings_observation(id); end loop;
  elsif tg_table_name = 'team_product_catalogs' then
    perform private.record_catalog_settings_observation(case when tg_op = 'DELETE' then old.material_id else new.material_id end);
  else
    perform private.record_catalog_settings_observation(case when tg_op = 'DELETE' then old.catalog_material_id else new.catalog_material_id end);
  end if;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION private.space_restore_weighs(p_team uuid, p_ids uuid[])
 RETURNS TABLE(payer uuid, bytes bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with recursive back as (
    select material.id, material.companion_kind, material.companion_of, material.space_object_id
      from public.team_materials material
     where material.team_id = p_team and material.connection_id is null and material.lifecycle = 'trashed'
       and material.id = any(p_ids)
    union
    select other.id, other.companion_kind, other.companion_of, other.space_object_id
      from back join public.team_materials other
        on other.folder_trash_root = back.id or (back.companion_kind = 'product_catalog' and other.id = back.companion_of)
     where other.team_id = p_team and other.connection_id is null and other.lifecycle = 'trashed'
  ), catalogs as (
    select record.material_id, record.feed_bytes, record.created_by from back
      join public.team_product_catalogs record on record.material_id = back.id
      join private.space_catalog_uncounted gone on gone.catalog_id = record.material_id
  )
  select object.charged_to, object.byte_size from public.space_objects object
   where object.usage_category is null and object.id in (select back.space_object_id from back)
  union all
  select catalogs.created_by, catalogs.feed_bytes from catalogs
  union all
  select copy.charged_to, copy.size_bytes from private.catalog_video_r2_copies copy
   where copy.state = 'ready' and not copy.space_counted and copy.id in (
     select link.copy_id from private.catalog_video_r2_uses link join catalogs on catalogs.material_id = link.catalog_material_id)
  union all
  select image.charged_to, image.size_bytes from private.launch_creative_images image
   where image.state = 'ready' and not image.space_counted and image.id in (
     select link.image_id from private.launch_creative_image_uses link join catalogs on catalogs.material_id = link.catalog_material_id);
$function$;

CREATE OR REPLACE FUNCTION private.space_restore_fits(p_team uuid, p_ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_bytes bigint;
begin
  if not private.space_is_r2(p_team) then return; end if;
  select coalesce(sum(back.bytes), 0) into v_bytes from private.space_restore_weighs(p_team, p_ids) back;
  if v_bytes = 0 then return; end if;
  if private.space_used_bytes(p_team) + private.space_reserved_bytes(p_team) + v_bytes > private.space_capacity_bytes(p_team)
     or exists (
       select 1 from (
         select private.pool_head(p_team, back.payer) as head, sum(back.bytes) as bytes
           from private.space_restore_weighs(p_team, p_ids) back where back.payer is not null group by 1) whose
        where whose.head is not null and private.pool_room(p_team, whose.head) < whose.bytes) then
    raise exception 'STORAGE_QUOTA_EXCEEDED' using errcode = '55000';
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION private.space_trash_catalogs_along(p_team uuid, p_ids uuid[])
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with recursive reached as (
    select material.id from public.team_materials material
     where material.team_id = p_team and material.connection_id is null and material.id = any(p_ids)
    union
    select child.id from public.team_materials child
      join reached on child.folder_trash_root = reached.id or child.companion_of = reached.id
     where child.team_id = p_team and child.connection_id is null and child.lifecycle = 'trashed'
  )
  select material.id from reached join public.team_materials material on material.id = reached.id
   where material.lifecycle = 'trashed' and material.companion_kind = 'product_catalog';
$function$;

CREATE OR REPLACE FUNCTION private.space_trash_delete_until(p_team uuid, p_ids uuid[], p_reason text, p_deadline timestamp with time zone)
 RETURNS TABLE(deleted integer, held uuid[], remaining integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_chosen uuid[];
  v_id uuid;
  v_other uuid;
  v_others uuid[];
  v_tried integer := 0;
  v_busy integer := 0;
  v_previous text := coalesce(pg_catalog.current_setting('soty.space_purge_reason', true), '');
begin
  if p_reason not in ('trash_emptied', 'trash_expired') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  deleted := 0;
  held := '{}';
  -- The chosen trashed materials and everything their trashing hid. A person who empties the trash
  -- also lets go of what belongs to a chosen video and is in the trash by itself; the clock does
  -- not decide that: a transcript or a catalog has seven days of its own.
  with recursive chosen as (
    select material.id, 0 as depth from public.team_materials material
    where material.team_id = p_team and material.connection_id is null and material.lifecycle = 'trashed'
      and (p_ids is null or material.id = any(p_ids))
    union
    select child.id, chosen.depth + 1 from public.team_materials child
    join chosen on child.folder_trash_root = chosen.id
      or (p_reason = 'trash_emptied' and child.companion_of = chosen.id)
    where child.team_id = p_team and child.connection_id is null and child.lifecycle = 'trashed' and chosen.depth < 1000
  ), picked as (
    select chosen.id, max(chosen.depth) as depth from chosen group by chosen.id
  ), folders as (
    -- How deep a chosen folder really lies: everything trashing a folder hid names that folder as
    -- its root, however deep it was.
    select folder.id, 0 as level from picked join public.team_materials folder on folder.id = picked.id
    where folder.kind = 'folder'
      and not exists (select 1 from picked above where above.id::text = folder.parent_folder_id)
    union all
    select inner_folder.id, folders.level + 1 from folders
    join public.team_materials inner_folder on inner_folder.team_id = p_team and inner_folder.connection_id is null
      and inner_folder.parent_folder_id = folders.id::text and inner_folder.kind = 'folder'
    join picked on picked.id = inner_folder.id
    where folders.level < 1000
  ), levels as (
    select folders.id, max(folders.level) as level from folders group by folders.id
  )
  -- Companions first (nothing stands on them, their video does not leave while they do), then files,
  -- then folders, the deepest first.
  select coalesce(array_agg(picked.id order by (material.companion_kind is null), (material.kind = 'folder'),
      -- What a task holds stays anyway: it is tried after everything that can leave.
      (exists (select 1 from public.team_task_attachments attached where attached.material_id = picked.id)),
      levels.level desc nulls last, picked.depth desc, picked.id), '{}')
    into v_chosen
    from picked join public.team_materials material on material.id = picked.id
    left join levels on levels.id = picked.id;

  perform pg_catalog.set_config('soty.space_purge_reason', p_reason, true);
  foreach v_id in array v_chosen loop
    exit when p_deadline is not null and v_tried > 0 and pg_catalog.clock_timestamp() >= p_deadline;
    v_tried := v_tried + 1;
    -- A folder leaves empty: what stays in it (a video a catalog stands on) would come back with the
    -- folder into a place nobody can open. What was trashed by itself does not hold it: restoring
    -- that finds its folder gone and puts it in the root.
    if exists (
      select 1 from public.team_materials child
      where child.team_id = p_team and child.connection_id is null and child.parent_folder_id = v_id::text
        and (child.lifecycle = 'active' or exists (
          select 1 from public.team_materials root where root.id = child.folder_trash_root and root.kind = 'folder'
             and (child.companion_of is null or root.id = v_id
               or root.id = (select own.folder_trash_root from public.team_materials own where own.id = v_id)))))
    then
      held := held || v_id;
      continue;
    end if;
    begin
      -- T109: its provenance leaves with it, whichever side of the run it was on.
      with gone as (
        delete from public.team_material_links link
         where link.team_id = p_team and link.relation = 'processed_from'
           and (link.derivative_material_id = v_id or link.source_material_id = v_id)
        returning case when link.derivative_material_id = v_id
          then link.source_material_id else link.derivative_material_id end as other)
      select coalesce(array_agg(distinct other), '{}') into v_others from gone;
      -- A transcript that stays becomes a file of its own: the pair of columns goes together.
      update public.team_materials set companion_of = null, companion_kind = null
       where companion_of = v_id and team_id = p_team and companion_kind = 'transcript';
      perform private.retire_catalog_creative_images(v_id);
      -- What the processing queue knows about the file goes with it (undone if the file stays).
      perform private.release_library_work(p_team, v_id);
      -- The copies that lie under a catalog leave with it, or after it as rows of their own.
      update public.team_materials copy set folder_trash_root = null
       where copy.team_id = p_team and copy.folder_trash_root = v_id and copy.lifecycle = 'trashed'
         and exists (select 1 from public.team_materials own where own.id = v_id and own.companion_kind = 'product_catalog');
      perform private.release_service_rows(p_team, v_id);
      delete from public.team_materials where id = v_id and team_id = p_team and lifecycle = 'trashed';
      if found then
        deleted := deleted + 1;
        foreach v_other in array v_others loop
          perform private.space_material_ref_sync(v_other);
        end loop;
      end if;
    exception
      when integrity_constraint_violation then
        -- Still referenced (a task, a catalog, another kind of link, a child that stays): it stays
        -- in the trash, and so do its links (the subtransaction rolls them back).
        held := held || v_id;
      when lock_not_available or deadlock_detected then
        v_busy := v_busy + 1;
      when others then
        -- Anything else is this file's trouble, not the trash's: it stays, and is written down.
        held := held || v_id;
        perform private.note_settle_row_failure('space_trash_delete', v_id, sqlstate, sqlerrm);
    end;
  end loop;
  perform pg_catalog.set_config('soty.space_purge_reason', v_previous, true);
  remaining := cardinality(v_chosen) - v_tried + v_busy;
  return next;
end;
$function$;

CREATE OR REPLACE FUNCTION public.service_delete_space_materials_for_good(p_actor uuid, p_team uuid, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_result jsonb;
  v_ids uuid[];
  v_told uuid[];
  v_untold integer;
  v_outcome record;
  v_revision bigint;
begin
  if p_input is null or p_input ->> 'action' is distinct from 'trash' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if not private.space_is_r2(p_team) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  begin
    select coalesce(array_agg(value::uuid), array[]::uuid[]) into v_told
      from jsonb_array_elements_text(coalesce(p_input -> 'withCatalogs', '[]'::jsonb));
  exception when others then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end;
  -- The ordinary deletion first: the actor check, the revisions, the lock on the space.
  v_result := public.service_mutate_space_materials(p_actor, p_team, p_input - 'withCatalogs');
  if v_result ->> 'kind' is distinct from 'ok' then
    return v_result;
  end if;
  select coalesce(array_agg(value::uuid), array[]::uuid[]) into v_ids
  from jsonb_array_elements_text(coalesce(p_input -> 'materialIds', '[]'::jsonb));
  -- A catalog chosen by itself must be named too: an open tab of the older web sends the catalogs of
  -- a video on its own, without a word to the person.
  select count(*) into v_untold from private.space_trash_catalogs_along(p_team, v_ids) along(id)
   where not along.id = any(v_told);
  if v_untold > 0 then
    return v_result || jsonb_build_object('deleted', 0, 'untoldCatalogs', v_untold);
  end if;
  select * into v_outcome from private.space_trash_delete_until(p_team, v_ids, 'trash_emptied',
    pg_catalog.clock_timestamp() + interval '4 seconds');
  if v_outcome.deleted > 0 then
    v_revision := private.space_content_changed(p_team, null, true);
    v_result := v_result || jsonb_build_object('contentRevision', v_revision::text);
  end if;
  return v_result || jsonb_build_object('deleted', v_outcome.deleted,
    'held', cardinality(v_outcome.held), 'remaining', v_outcome.remaining);
end;
$function$;

CREATE OR REPLACE FUNCTION private.space_catalog_variant_output(p_material uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from private.space_catalog_variants v
    join private.space_catalog_variant_sets s on s.id = v.set_id
    where v.output_material_id = p_material and s.state <> 'canceled');
$function$;

CREATE OR REPLACE FUNCTION private.space_material_refs_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if tg_op = 'DELETE' then
    if old.connection_id is null and old.space_object_id is not null then
      delete from public.space_object_refs where owner_kind = 'material' and owner_id = old.id;
    end if;
    return old;
  end if;
  if new.connection_id is null then
    perform private.space_material_ref_sync(new.id);
  end if;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION private.space_object_refs_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if tg_op in ('UPDATE', 'DELETE') then perform private.space_object_account(old.object_id); end if;
  if tg_op in ('INSERT', 'UPDATE') and (tg_op = 'INSERT' or new.object_id is distinct from old.object_id) then
    perform private.space_object_account(new.object_id);
  end if;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION private.space_payer_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if tg_table_name = 'space_object_refs' then
    perform private.space_object_recharge(old.object_id, true);
  else
    perform private.space_object_recharge(new.object_id, exists (
      select 1 from public.space_object_refs as r
      where r.object_id = new.object_id and r.counted
        and not (r.owner_kind = 'material' and r.owner_id is not distinct from new.result_material_id)));
  end if;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION private.space_object_author_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if tg_op = 'UPDATE' and old.usage_category is not distinct from new.usage_category
     and old.charged_to is not distinct from new.charged_to and old.byte_size = new.byte_size then
    return null;
  end if;
  if tg_op <> 'INSERT' and old.kind = 'original' and old.usage_category is not null and old.charged_to is not null then
    perform private.space_author_add(old.team_id, old.charged_to, old.usage_category, -old.byte_size, -1);
  end if;
  if tg_op <> 'DELETE' and new.kind = 'original' and new.usage_category is not null and new.charged_to is not null then
    perform private.space_author_add(new.team_id, new.charged_to, new.usage_category, new.byte_size, 1);
  end if;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION private.cascade_space_folder_trash()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if pg_trigger_depth() > 1 or new.kind <> 'folder' or new.lifecycle = old.lifecycle
     or new.lifecycle <> 'trashed' then
    return new;
  end if;
  with recursive descendants as (
    select child.id from public.team_materials child
    where child.team_id = new.team_id and child.connection_id is null and child.parent_folder_id = new.id::text
    union
    select child.id from public.team_materials child
    join descendants parent on child.parent_folder_id = parent.id::text
    where child.team_id = new.team_id and child.connection_id is null
  ), changed as (
    update public.team_materials material
       set lifecycle = 'trashed', trashed_at = new.trashed_at, folder_trash_root = new.id, placement_state = 'ready'
     where material.team_id = new.team_id and material.id in (select id from descendants)
       and material.lifecycle = 'active'
    returning material.id
  )
  insert into public.team_catalog_events (team_id, material_id, event_kind)
  select new.team_id, id, 'tombstoned' from changed;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION private.cascade_team_folder_trash()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if pg_trigger_depth() > 1 or new.kind <> 'folder'
     or new.lifecycle = old.lifecycle then
    return new;
  end if;

  if new.lifecycle = 'trashed' then
    with recursive descendants as (
      select child.id, child.drive_file_id
      from public.team_materials as child
      where child.team_id = new.team_id
        and child.parent_folder_id = new.drive_file_id
      union all
      select child.id, child.drive_file_id
      from public.team_materials as child
      join descendants as parent on child.parent_folder_id = parent.drive_file_id
      where child.team_id = new.team_id
    ), changed as (
      update public.team_materials as material
         set lifecycle = 'trashed', trashed_at = new.trashed_at,
             folder_trash_root = new.id, placement_state = 'ready'
       where material.team_id = new.team_id
         and material.id in (select id from descendants)
         and material.lifecycle = 'active'
      returning material.id
    )
    insert into public.team_catalog_events (team_id, material_id, event_kind)
    select new.team_id, id, 'tombstoned' from changed;
  elsif new.lifecycle = 'active' then
    with changed as (
      update public.team_materials as material
         set lifecycle = 'active', trashed_at = null,
             folder_trash_root = null, missing_at = null,
             placement_state = 'ready'
       where material.team_id = new.team_id
         and material.folder_trash_root = new.id
      returning material.id
    )
    insert into public.team_catalog_events (team_id, material_id, event_kind)
    select new.team_id, id, 'upserted' from changed;
  end if;
  return new;
end;
$function$;

drop function if exists private.space_material_refs_sync_all(uuid[]);
drop function if exists private.space_objects_account_all(uuid[]);
drop function if exists private.space_ledger_step(text);
commit;
