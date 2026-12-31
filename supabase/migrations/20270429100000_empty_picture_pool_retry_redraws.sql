-- A catalog that stopped for want of a product picture takes the pictures added since.
--
-- A space that never had a picture answers its draw with '[]' and no refusal (its mode is still
-- `legacy`), and the plan was written down with that empty list. A launch froze the list at its
-- start and read it back at every «Retry»: the person added pictures as asked and got «no product
-- pictures» again, for good (walk of 1.9.0 on the beta, 2026-12-31).
-- Now an empty list is drawn anew once the creation has stopped with CATALOG_IMAGE_POOL_EMPTY. The
-- version of the picture source is allowed to differ then: adding pictures is what changes it. A list
-- with pictures is never redrawn, and an empty one beside a picture link of the settings never stopped.
--
-- Forward-only: no row is changed; creations already stuck are taken up by the next «Retry».
-- Reverse: supabase/rollback/20270429100000_empty_picture_pool_retry_redraws.sql.

set local lock_timeout = '1950ms';

create function private.catalog_pictures_awaited(p_checkpoint jsonb, p_images jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p_checkpoint ->> 'safeErrorCode' = 'CATALOG_IMAGE_POOL_EMPTY', false)
    and coalesce(p_images, '[]'::jsonb) = '[]'::jsonb
$$;
revoke all on function private.catalog_pictures_awaited(jsonb, jsonb) from public, anon, authenticated, service_role;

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
  perform pg_temp.edit('private.freeze_launch_catalog_resources(uuid, uuid, uuid)',
    'automatic boolean;
begin',
    'automatic boolean;stopped jsonb;
begin');
  perform pg_temp.edit('private.freeze_launch_catalog_resources(uuid, uuid, uuid)',
    ' if found then return frozen;end if;',
    ' if found and coalesce(frozen->''images'',''[]''::jsonb)<>''[]''::jsonb then return frozen;end if;
 select checkpoint into stopped from private.catalog_generation_intents where team_id=p_team and request_key=''launch:''||g.id::text||'':catalog'';
 if frozen is not null and not private.catalog_pictures_awaited(stopped,frozen->''images'') then return frozen;end if;');
  perform pg_temp.edit('private.freeze_launch_catalog_resources(uuid, uuid, uuid)',
    'or expected is null or actual is distinct from expected then raise exception ''SOURCE_CHANGED''',
    'or expected is null or (actual is distinct from expected and not (automatic and private.catalog_pictures_awaited(stopped,''[]''::jsonb))) then raise exception ''SOURCE_CHANGED''');
  perform pg_temp.edit('private.freeze_launch_catalog_resources(uuid, uuid, uuid)',
    'else private.launch_catalog_settings_version_legacy(p_team) end) is distinct from expected then raise exception ''SOURCE_CHANGED''',
    'else private.launch_catalog_settings_version_legacy(p_team) end) is distinct from actual then raise exception ''SOURCE_CHANGED''');
  perform pg_temp.edit('private.freeze_launch_catalog_resources(uuid, uuid, uuid)',
    '  values(p_team,g.id,''catalog_planning'',''catalog_resources'',''succeeded'',expected,frozen,g.fence);',
    '  values(p_team,g.id,''catalog_planning'',''catalog_resources'',''succeeded'',expected,frozen,g.fence)
  on conflict(generation_id,stable_step_key) do update set state=excluded.state,input_signature=excluded.input_signature,checkpoint=excluded.checkpoint,fence=excluded.fence;');
  perform pg_temp.edit('public.service_plan_catalog_resources(uuid, uuid, uuid, uuid, text)',
    '  if r.checkpoint->>''poolResourcesReady''=''true'' then
',
    '  if r.checkpoint->>''poolResourcesReady''=''true'' and not private.catalog_pictures_awaited(r.checkpoint, private.catalog_intent_part(r.id, r.checkpoint, ''images'')) then
');
  perform pg_temp.edit('public.service_plan_catalog_resources(uuid, uuid, uuid, uuid, text)',
    ' if r.checkpoint->>''poolResourcesReady''=''true'' then return',
    ' if r.checkpoint->>''poolResourcesReady''=''true'' and not private.catalog_pictures_awaited(r.checkpoint, private.catalog_intent_part(r.id, r.checkpoint, ''images'')) then return');
end;
$edit$;
