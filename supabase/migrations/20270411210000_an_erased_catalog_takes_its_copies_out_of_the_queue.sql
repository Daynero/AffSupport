-- A catalog erased for good takes the copies Soty re-stitched for it, also the ones that were once in
-- the batch window «Transcribe».
--
-- The copies leave through private.space_catalog_variant_removed, a delete of its own. The queue's
-- row names the copy with `on delete restrict`; the trigger met that and said nothing, so the catalog
-- was gone and its copies stayed among the person's files, with nothing left to say whose they were.
-- A copy that someone else needs or a person made theirs now stays: before, only what the database
-- itself refused to delete did.
--
-- Emptying the trash says how many files a task holds, and tries those last: what cannot leave no
-- longer takes the time of what can.
--
-- Needs 20270411100000 (private.release_library_work).
begin;
set local lock_timeout = '1900ms';

-- Does anyone but its own catalog need this copy? Another catalog, a launch, a task, a shared link, or
-- a person who made it theirs: gave it a name, a place, a note, a label of its own. The name and the place Soty
-- gave are read from the run that made the copy; without that run only the rest is asked.
create or replace function private.restitch_copy_kept_by_person(p_team uuid, p_material uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.launch_output_retained(p_team, p_material)
    or exists (select 1 from public.team_task_attachments attached where attached.material_id = p_material)
    or exists (select 1 from public.space_share_links link
                where link.material_id = p_material and link.revoked_at is null)
    -- A copy is born with the labels of its original: those are not a person's word about the copy.
    or exists (
      select 1 from public.team_material_label_links label
       where label.material_id = p_material and not exists (
         select 1 from public.team_material_links born
          where born.team_id = p_team and born.derivative_material_id = p_material and born.relation = 'processed_from'
            and (label.attached_at <= born.created_at or exists (
              select 1 from public.team_material_label_links original
               where original.material_id = born.source_material_id and original.label_id = label.label_id)))
         -- The original may be gone, and that link with it; the run that made the copy is still known.
         and not exists (
         select 1 from public.team_operations made
          join private.team_operation_intents intent on intent.operation_id = made.id
          where made.team_id = p_team and made.result_material_id = p_material and made.kind = 'process'
            and made.state = 'succeeded' and intent.tool_id = 'restitch' and label.attached_at <= made.finished_at))
    -- A file made out of it by hand; what the batch window made for it is the queue's.
    or exists (
      select 1 from public.team_material_links link
       where link.team_id = p_team and link.source_material_id = p_material
         and link.tool_id is distinct from 'transcription'
         and not exists (select 1 from public.team_library_results result
                          where result.source_material_id = p_material and result.material_id = link.derivative_material_id)
         and not exists (select 1 from public.team_materials text
                          where text.id = link.derivative_material_id and text.companion_of = p_material
                            and text.companion_kind = 'transcript'))
    or exists (
      select 1 from public.team_materials file
       where file.id = p_material and file.team_id = p_team
         and (coalesce(file.note, '') <> '' or file.tag_color is not null or cardinality(file.tags) > 0
           or coalesce(file.offer, '') <> '' or file.geo is not null
           or exists (
             select 1 from (
               select made.id, made.destination_folder_id as folder, intent.expected_name as name
                 from public.team_operations made
                 join private.team_operation_intents intent on intent.operation_id = made.id
                where made.team_id = p_team and made.result_material_id = p_material
                  and made.kind = 'process' and made.state = 'succeeded' and intent.tool_id = 'restitch'
                order by made.finished_at desc nulls last limit 1) run
              where not (file.name = run.name or exists (
                      select 1 from public.space_uploads upload
                       where upload.team_id = p_team and upload.result_material_id = p_material and upload.name = file.name))
                 or not (run.folder is null or file.parent_folder_id = run.folder::text or exists (
                      select 1 from public.space_uploads upload
                       where upload.team_id = p_team and upload.result_material_id = p_material
                         and upload.parent_material_id::text = file.parent_folder_id)))));
$$;

create or replace function private.restitch_copy_taken(p_team uuid, p_material uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.space_material_in_live_catalog(p_team, p_material)
    or private.restitch_copy_kept_by_person(p_team, p_material);
$$;

-- Rows Soty keeps for itself that name a file and would hold it in the trash for good.
create or replace function private.release_service_rows(p_team uuid, p_material uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  -- The former names of a catalog: there is no catalog to find by them any more.
  delete from private.catalog_name_aliases alias where alias.team_id = p_team and alias.material_id = p_material;
  -- The public picture a creative used: its object is gone from the storage already.
  delete from private.launch_creative_images image
   where image.team_id = p_team and image.material_id = p_material and image.state = 'purged'
     and not exists (select 1 from private.launch_creative_image_uses used where used.image_id = image.id)
     and not exists (select 1 from private.catalog_publication_target_segments shown where shown.image_id = image.id);
  -- A finished run that was to replace this file; one still going keeps it.
  begin
    update private.team_operation_intents intent set version_of_material_id = null
      from public.team_operations run
     where intent.version_of_material_id = p_material and intent.team_id = p_team
       and run.id = intent.operation_id and run.state in ('succeeded', 'failed', 'canceled');
  exception when object_not_in_prerequisite_state then
    null; -- A launch still names it (private.guard_launch_output_intent): the file stays, as before.
  end;
end;
$$;
revoke all on function private.release_service_rows(uuid, uuid) from public, anon, authenticated, service_role;

-- Everything of Soty's own that stands on a copy goes; its transcript goes to the trash, or stays as a
-- file of its own when a task, a link or a person's hand holds it.
create or replace function private.release_restitch_copy(p_team uuid, p_material uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_texts uuid[];
  v_others uuid[];
  v_other uuid;
begin
  select coalesce(array_agg(text.id), '{}') into v_texts from public.team_materials text
   where text.team_id = p_team and text.category = 'transcript'
     and ((text.companion_of = p_material and text.companion_kind = 'transcript')
       or text.id in (select result.material_id from public.team_library_results result
                       where result.team_id = p_team and result.source_material_id = p_material));
  perform private.release_library_work(p_team, p_material);
  perform private.release_service_rows(p_team, p_material);
  with gone as (
    delete from public.team_material_links link
     where link.team_id = p_team and link.relation = 'processed_from'
       and (link.derivative_material_id = p_material or link.source_material_id = p_material)
    returning case when link.derivative_material_id = p_material
      then link.source_material_id else link.derivative_material_id end as other)
  select coalesce(array_agg(distinct other), '{}') into v_others from gone;
  -- The pair of columns goes together.
  update public.team_materials set companion_of = null, companion_kind = null where id = any(v_texts);
  update public.team_materials text
     set lifecycle = 'trashed', trashed_at = now(), placement_state = 'ready', folder_trash_root = null
   where text.id = any(v_texts) and text.lifecycle = 'active' and coalesce(text.note, '') = ''
     and not exists (select 1 from public.team_material_links made where made.source_material_id = text.id)
     and not exists (select 1 from public.team_task_attachments attached where attached.material_id = text.id)
     and not exists (select 1 from public.space_share_links link where link.material_id = text.id and link.revoked_at is null);
  foreach v_other in array v_others loop
    perform private.space_material_ref_sync(v_other);
  end loop;
end;
$$;
revoke all on function private.release_restitch_copy(uuid, uuid) from public, anon, authenticated, service_role;

-- Erases a copy whose catalog is gone. What someone needs stays where it is; what a computer works on
-- this minute waits in the trash and leaves by itself.
create or replace function private.erase_restitch_copy(p_team uuid, p_material uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_busy boolean := false;
  v_lifecycle text;
  v_previous text := coalesce(pg_catalog.current_setting('soty.space_purge_reason', true), '');
begin
  select material.lifecycle into v_lifecycle from public.team_materials material
   where material.id = p_material and material.team_id = p_team and material.connection_id is null
     for update;
  -- In the trash already: whoever put it there has answered.
  if not found or (v_lifecycle <> 'trashed' and private.restitch_copy_taken(p_team, p_material)) then return; end if;
  perform pg_catalog.set_config('soty.space_purge_reason', 'catalog_deleted', true);
  begin
    -- The batch window may have asked for this copy's transcript: that request goes with it.
    begin
      perform private.release_restitch_copy(p_team, p_material);
    exception when integrity_constraint_violation then
      v_busy := true;
      raise;
    end;
    delete from public.team_materials
     where id = p_material and team_id = p_team and connection_id is null;
  exception when integrity_constraint_violation then
    if v_busy then
      update public.team_materials material
         set lifecycle = 'trashed', trashed_at = coalesce(material.trashed_at, now()), placement_state = 'ready',
             -- It lay there under the catalog that is leaving: now it is a row of its own.
             folder_trash_root = null
       where material.id = p_material and material.team_id = p_team
         and material.connection_id is null and material.lifecycle in ('active', 'trashed');
    end if;
  end;
  perform pg_catalog.set_config('soty.space_purge_reason', v_previous, true);
end;
$$;
revoke all on function private.restitch_copy_taken(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.restitch_copy_kept_by_person(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.erase_restitch_copy(uuid, uuid) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.space_catalog_variant_removed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  -- A run still making this variation is canceled: its result has nowhere to go (US10.1).
  if old.operation_id is not null and exists (
    select 1 from public.team_operations o where o.id = old.operation_id and o.state in ('pending', 'running')) then
    perform public.service_transition_team_operation(old.operation_id, 'canceled', 'canceled', 0, null, null, false);
  end if;
  if old.output_material_id is not null then
    perform private.erase_restitch_copy(old.team_id, old.output_material_id);
  end if;
  return null;
end;
$function$;

-- The updater's spare and retired copies leave their catalog the same way.
CREATE OR REPLACE FUNCTION private.space_catalog_copy_removed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  -- Only when the catalog itself is gone; a copy forgotten for any other reason keeps its file.
  if exists (select 1 from public.team_product_catalogs c where c.material_id = old.catalog_material_id) then
    return null;
  end if;
  perform private.erase_restitch_copy(old.team_id, old.material_id);
  return null;
end;
$function$;

-- The copies an updater replaced: the queue does not hold them, a person's hand does. One a person
-- keeps is passed over, as one a launch keeps was, and takes no place among those due.
do $patch$
declare
  v_function constant regprocedure := 'public.service_retire_space_restitch_copies(integer)'::regprocedure;
  v_body text := pg_catalog.pg_get_functiondef(v_function);
  v_pick constant text := $a$and not private.launch_output_retained(copy.team_id, copy.material_id)$a$;
  v_loop constant text := $a$  for due in
    select copy.material_id, copy.team_id$a$;
  v_later constant text := $a$  -- A copy a person keeps is asked about once a day: while it is due the clock wakes the worker for it.
  update public.team_catalog_restitch_copies as copy set next_delete_at = clock_timestamp() + interval '1 day'
   where copy.material_id in (
     select waiting.material_id from public.team_catalog_restitch_copies as waiting
      join public.team_materials as file on file.id = waiting.material_id
      where waiting.role = 'retired' and waiting.next_delete_at <= clock_timestamp()
        and file.connection_id is null and private.space_is_r2(waiting.team_id)
        and private.restitch_copy_kept_by_person(waiting.team_id, waiting.material_id)
      order by waiting.next_delete_at limit 50 for update of waiting skip locked);
$a$;
  v_from constant text := $a$      perform pg_catalog.set_config('soty.space_purge_reason', 'catalog_deleted', true);$a$;
  v_to constant text := $a$      -- Read again under the lock: a person may have named it theirs meanwhile.
      perform 1 from public.team_materials where id = due.material_id for update;
      if private.restitch_copy_kept_by_person(due.team_id, due.material_id) then
        raise exception 'IN_USE' using errcode = '23503';
      end if;
      perform private.release_restitch_copy(due.team_id, due.material_id);
      perform pg_catalog.set_config('soty.space_purge_reason', 'catalog_deleted', true);$a$;
begin
  if position('private.release_restitch_copy(due.team_id' in v_body) > 0 then return; end if;
  if (length(v_body) - length(replace(v_body, v_from, ''))) <> length(v_from)
    or (length(v_body) - length(replace(v_body, v_loop, ''))) <> length(v_loop)
    or (length(v_body) - length(replace(v_body, v_pick, ''))) <> length(v_pick) then
    raise exception 'RETIRE_COPIES_BODY_MOVED' using errcode = '55000';
  end if;
  v_body := replace(v_body, v_pick, 'and not private.restitch_copy_kept_by_person(copy.team_id, copy.material_id)');
  v_body := replace(v_body, v_loop, v_later || v_loop);
  execute replace(v_body, v_from, v_to);
end;
$patch$;

CREATE OR REPLACE FUNCTION public.service_empty_space_trash(p_actor uuid, p_team uuid, p_ids uuid[])
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select public.service_empty_space_trash(p_actor, p_team, p_ids, '{}'::uuid[]);
$function$
;

CREATE OR REPLACE FUNCTION public.service_empty_space_trash(p_actor uuid, p_team uuid, p_ids uuid[], p_with_catalogs uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_outcome record;
  v_queued integer;
  v_untold integer := 0;
  v_tasks integer;
  v_revision bigint;
begin
  if cardinality(p_ids) > 1000 or cardinality(p_with_catalogs) > 1000 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform 1 from public.teams where id = p_team for no key update;
  perform private.require_space_actor(p_team, p_actor, 'delete');
  if p_ids is not null then
    select count(*) into v_untold from private.space_trash_catalogs_along(p_team, p_ids) along(id)
     where not along.id = any(p_ids) and not along.id = any(coalesce(p_with_catalogs, '{}'));
  end if;
  if v_untold > 0 then
    return jsonb_build_object('deleted', 0, 'purgesQueued', 0, 'remaining', 0, 'held', 0, 'untoldCatalogs', v_untold,
      'contentRevision', (select content_revision::text from public.teams where id = p_team));
  end if;
  select count(*) into v_queued from public.space_object_purges where team_id = p_team and state = 'due';
  select * into v_outcome from private.space_trash_delete_until(p_team, p_ids, 'trash_emptied',
    pg_catalog.clock_timestamp() + interval '4 seconds');
  v_queued := (select count(*) from public.space_object_purges where team_id = p_team and state = 'due') - v_queued;
  if v_outcome.deleted > 0 then
    v_revision := private.space_content_changed(p_team, null, true);
  else
    select content_revision into v_revision from public.teams where id = p_team;
  end if;
  select count(distinct attached.material_id) into v_tasks from public.team_task_attachments attached
   where attached.team_id = p_team and attached.material_id = any(v_outcome.held);
  return jsonb_build_object('deleted', v_outcome.deleted, 'purgesQueued', greatest(v_queued, 0),
    'contentRevision', v_revision::text, 'remaining', v_outcome.remaining,
    'held', cardinality(v_outcome.held))
    || case when v_tasks > 0 then jsonb_build_object('heldByTasks', v_tasks) else '{}'::jsonb end;
end;
$function$;

do $patch$
declare
  v_function constant regprocedure := 'private.space_trash_delete_until(uuid,uuid[],text,timestamptz)'::regprocedure;
  v_body text := pg_catalog.pg_get_functiondef(v_function);
  v_from constant text := $a$(material.kind = 'folder'),
      levels.level desc nulls last,$a$;
  v_to constant text := $a$(material.kind = 'folder'),
      -- What a task holds stays anyway: it is tried after everything that can leave.
      (exists (select 1 from public.team_task_attachments attached where attached.material_id = picked.id)),
      levels.level desc nulls last,$a$;
begin
  if position('attached.material_id = picked.id' in v_body) > 0 then return; end if;
  if (length(v_body) - length(replace(v_body, v_from, ''))) <> length(v_from) then
    raise exception 'TRASH_DELETE_BODY_MOVED' using errcode = '55000';
  end if;
  execute replace(v_body, v_from, v_to);
end;
$patch$;

-- Two things before a row goes, each added on its own: 20270411110000 may have brought the second.
-- Soty's own rows let go of the file; and a catalog lets go of the copies that lie in the trash under
-- it, for they held the catalog, and its set of variations held them.
do $patch$
declare
  v_function constant regprocedure := 'private.space_trash_delete_until(uuid,uuid[],text,timestamptz)'::regprocedure;
  v_body text := pg_catalog.pg_get_functiondef(v_function);
  v_delete constant text := $a$      delete from public.team_materials where id = v_id and team_id = p_team and lifecycle = 'trashed';$a$;
  v_copies constant text := $a$      -- The copies that lie under a catalog leave with it, or after it as rows of their own.
      update public.team_materials copy set folder_trash_root = null
       where copy.team_id = p_team and copy.folder_trash_root = v_id and copy.lifecycle = 'trashed'
         and exists (select 1 from public.team_materials own where own.id = v_id and own.companion_kind = 'product_catalog');
$a$;
  v_rows constant text := $a$      perform private.release_service_rows(p_team, v_id);
$a$;
begin
  if (length(v_body) - length(replace(v_body, v_delete, ''))) <> length(v_delete) then
    raise exception 'TRASH_DELETE_BODY_MOVED' using errcode = '55000';
  end if;
  if position('copy.folder_trash_root = v_id' in v_body) = 0 then
    v_body := replace(v_body, v_delete, v_copies || v_delete);
  end if;
  if position('private.release_service_rows(p_team, v_id)' in v_body) = 0 then
    v_body := replace(v_body, v_delete, v_rows || v_delete);
  end if;
  execute v_body;
end;
$patch$;

commit;
