-- Takes 20270429100000 back: a catalog planned without pictures keeps its empty list at every «Retry».
--   psql -v ON_ERROR_STOP=1 -f supabase/rollback/20270429100000_empty_picture_pool_retry_redraws.sql
begin;
set local lock_timeout = '1900ms';

create or replace function pg_temp.edit(p_function regprocedure, p_old text, p_new text) returns void
language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) <> length(p_old) then
    raise exception 'EMPTY_POOL_RETRY_PATCH_MISSING: % in %', left(p_old, 80), p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

do $edit$
begin
  perform pg_temp.edit('public.service_plan_catalog_resources(uuid, uuid, uuid, uuid, text)',
    ' if r.checkpoint->>''poolResourcesReady''=''true'' and not private.catalog_pictures_awaited(r.checkpoint, private.catalog_intent_part(r.id, r.checkpoint, ''images'')) then return',
    ' if r.checkpoint->>''poolResourcesReady''=''true'' then return');
  perform pg_temp.edit('public.service_plan_catalog_resources(uuid, uuid, uuid, uuid, text)',
    '  if r.checkpoint->>''poolResourcesReady''=''true'' and not private.catalog_pictures_awaited(r.checkpoint, private.catalog_intent_part(r.id, r.checkpoint, ''images'')) then
',
    '  if r.checkpoint->>''poolResourcesReady''=''true'' then
');
  perform pg_temp.edit('private.freeze_launch_catalog_resources(uuid, uuid, uuid)',
    '  values(p_team,g.id,''catalog_planning'',''catalog_resources'',''succeeded'',expected,frozen,g.fence)
  on conflict(generation_id,stable_step_key) do update set state=excluded.state,input_signature=excluded.input_signature,checkpoint=excluded.checkpoint,fence=excluded.fence;',
    '  values(p_team,g.id,''catalog_planning'',''catalog_resources'',''succeeded'',expected,frozen,g.fence);');
  perform pg_temp.edit('private.freeze_launch_catalog_resources(uuid, uuid, uuid)',
    'else private.launch_catalog_settings_version_legacy(p_team) end) is distinct from actual then raise exception ''SOURCE_CHANGED''',
    'else private.launch_catalog_settings_version_legacy(p_team) end) is distinct from expected then raise exception ''SOURCE_CHANGED''');
  perform pg_temp.edit('private.freeze_launch_catalog_resources(uuid, uuid, uuid)',
    'or expected is null or (actual is distinct from expected and not (automatic and private.catalog_pictures_awaited(stopped,''[]''::jsonb))) then raise exception ''SOURCE_CHANGED''',
    'or expected is null or actual is distinct from expected then raise exception ''SOURCE_CHANGED''');
  perform pg_temp.edit('private.freeze_launch_catalog_resources(uuid, uuid, uuid)',
    ' if found and coalesce(frozen->''images'',''[]''::jsonb)<>''[]''::jsonb then return frozen;end if;
 select checkpoint into stopped from private.catalog_generation_intents where team_id=p_team and request_key=''launch:''||g.id::text||'':catalog'';
 if frozen is not null and not private.catalog_pictures_awaited(stopped,frozen->''images'') then return frozen;end if;',
    ' if found then return frozen;end if;');
  perform pg_temp.edit('private.freeze_launch_catalog_resources(uuid, uuid, uuid)',
    'automatic boolean;stopped jsonb;
begin',
    'automatic boolean;
begin');
end;
$edit$;

drop function private.catalog_pictures_awaited(jsonb, jsonb);
commit;
