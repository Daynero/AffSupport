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
-- a person who made it theirs: gave it a name, a place, a note, a label. The name and the place Soty
-- gave are read from the run that made the copy; without that run only the rest is asked.
create or replace function private.restitch_copy_kept_by_person(p_team uuid, p_material uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.launch_output_retained(p_team, p_material)
    or exists (select 1 from public.team_task_attachments attached where attached.material_id = p_material)
    or exists (select 1 from public.space_share_links link
                where link.material_id = p_material and link.revoked_at is null)
    or exists (select 1 from public.team_material_label_links label where label.material_id = p_material)
    or exists (select 1 from public.team_material_links link
                where link.team_id = p_team and link.source_material_id = p_material)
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
   where material.id = p_material and material.team_id = p_team and material.connection_id is null;
  -- In the trash already: whoever put it there has answered.
  if not found or (v_lifecycle <> 'trashed' and private.restitch_copy_taken(p_team, p_material)) then return; end if;
  perform pg_catalog.set_config('soty.space_purge_reason', 'catalog_deleted', true);
  begin
    -- The batch window may have asked for this copy's transcript: that request goes with it.
    begin
      perform private.release_library_work(p_team, p_material);
    exception when integrity_constraint_violation then
      v_busy := true;
      raise;
    end;
    delete from public.team_material_links
     where team_id = p_team and derivative_material_id = p_material and relation = 'processed_from';
    -- A transcript that stays becomes a file of its own: the pair of columns goes together.
    update public.team_materials set companion_of = null, companion_kind = null
     where companion_of = p_material and team_id = p_team and companion_kind = 'transcript';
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

-- The copies an updater replaced: the queue does not hold them, a person's hand does.
do $patch$
declare
  v_function constant regprocedure := 'public.service_retire_space_restitch_copies(integer)'::regprocedure;
  v_body text := pg_catalog.pg_get_functiondef(v_function);
  v_from constant text := $a$      perform pg_catalog.set_config('soty.space_purge_reason', 'catalog_deleted', true);$a$;
  v_to constant text := $a$      if private.restitch_copy_kept_by_person(due.team_id, due.material_id) then
        raise exception 'IN_USE' using errcode = '23503';
      end if;
      perform private.release_library_work(due.team_id, due.material_id);
      perform pg_catalog.set_config('soty.space_purge_reason', 'catalog_deleted', true);$a$;
begin
  if position('private.release_library_work(due.team_id' in v_body) > 0 then return; end if;
  if (length(v_body) - length(replace(v_body, v_from, ''))) <> length(v_from) then
    raise exception 'RETIRE_COPIES_BODY_MOVED' using errcode = '55000';
  end if;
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

-- A catalog whose copies lie in the trash under it was held by them, and they by its set of variations.
do $patch$
declare
  v_function constant regprocedure := 'private.space_trash_delete_until(uuid,uuid[],text,timestamptz)'::regprocedure;
  v_body text := pg_catalog.pg_get_functiondef(v_function);
  v_from constant text := $a$      delete from public.team_materials where id = v_id and team_id = p_team and lifecycle = 'trashed';$a$;
  v_to constant text := $a$      -- The copies that lie under a catalog leave with it, or after it as rows of their own.
      update public.team_materials copy set folder_trash_root = null
       where copy.team_id = p_team and copy.folder_trash_root = v_id and copy.lifecycle = 'trashed'
         and exists (select 1 from public.team_materials own where own.id = v_id and own.companion_kind = 'product_catalog');
      delete from public.team_materials where id = v_id and team_id = p_team and lifecycle = 'trashed';$a$;
begin
  if position('copy.folder_trash_root = v_id' in v_body) > 0 then return; end if;
  if (length(v_body) - length(replace(v_body, v_from, ''))) <> length(v_from) then
    raise exception 'TRASH_DELETE_BODY_MOVED' using errcode = '55000';
  end if;
  execute replace(v_body, v_from, v_to);
end;
$patch$;

commit;
