-- A catalog erased for good takes the copies Soty re-stitched for it, also the ones that were once in
-- the batch window «Transcribe».
--
-- The copies leave through private.space_catalog_variant_removed, a delete of its own. The queue's
-- row names the copy with `on delete restrict`; the trigger met that and said nothing, so the catalog
-- was gone and its copies stayed among the person's files, with nothing left to say whose they were.
--
-- Emptying the trash says how many files a task holds, and tries those last: what cannot leave no
-- longer takes the time of what can.
--
-- Needs 20270411100000 (private.release_library_work).
begin;
set local lock_timeout = '1900ms';

CREATE OR REPLACE FUNCTION private.space_catalog_variant_removed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_busy boolean := false;
  v_previous text := coalesce(pg_catalog.current_setting('soty.space_purge_reason', true), '');
begin
  -- A run still making this variation is canceled: its result has nowhere to go (US10.1).
  if old.operation_id is not null and exists (
    select 1 from public.team_operations o where o.id = old.operation_id and o.state in ('pending', 'running')) then
    perform public.service_transition_team_operation(old.operation_id, 'canceled', 'canceled', 0, null, null, false);
  end if;
  if old.output_material_id is null then return null; end if;
  perform pg_catalog.set_config('soty.space_purge_reason', 'catalog_deleted', true);
  -- The batch window may have asked for this copy's transcript: that request goes with it.
  begin
    perform private.release_library_work(old.team_id, old.output_material_id);
  exception when integrity_constraint_violation then
    v_busy := true;
  end;
  begin
    delete from public.team_material_links
     where team_id = old.team_id and derivative_material_id = old.output_material_id and relation = 'processed_from';
    delete from public.team_materials
     where id = old.output_material_id and team_id = old.team_id and connection_id is null;
  exception when integrity_constraint_violation then
    -- A computer is working on it this minute: it waits in the trash and leaves by itself. What a
    -- task, a launch or another catalog stands on stays where it is.
    if v_busy then
      update public.team_materials material
         set lifecycle = 'trashed', trashed_at = coalesce(material.trashed_at, now()), placement_state = 'ready',
             -- It lay there under the catalog that is leaving: now it is a row of its own.
             folder_trash_root = null
       where material.id = old.output_material_id and material.team_id = old.team_id
         and material.connection_id is null and material.lifecycle in ('active', 'trashed')
         and not private.space_material_in_live_catalog(old.team_id, material.id)
         and not private.launch_output_retained(old.team_id, material.id)
         and not exists (select 1 from public.team_task_attachments attached where attached.material_id = material.id);
    end if;
  end;
  perform pg_catalog.set_config('soty.space_purge_reason', v_previous, true);
  return null;
end;
$function$;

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
