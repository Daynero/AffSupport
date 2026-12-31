-- Takes 20270428100000 back: an empty picture pool is a bare WRONG_STATE again. The code stays in
-- public.team_error_codes, since rows may name it. Creations already parked stay parked.
--   psql -v ON_ERROR_STOP=1 -f supabase/rollback/20270428100000_empty_picture_pool_is_final.sql
begin;
set local lock_timeout = '1900ms';

create or replace function pg_temp.edit(p_function regprocedure, p_old text, p_new text) returns void
language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) <> length(p_old) then
    raise exception 'EMPTY_PICTURE_POOL_PATCH_MISSING: % in %', left(p_old, 80), p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

do $pool$
begin
  perform pg_temp.edit('public.service_retry_catalog_update(uuid, text, text, timestamptz)',
    '     and (tries >= private.catalog_round_try_limit() or p_error = ''CATALOG_IMAGE_POOL_EMPTY'')
',
    '     and tries >= private.catalog_round_try_limit()
');
  perform pg_temp.edit('private.quick_catalog_receipt(uuid)',
    '          ''retryPictures'', r.state = ''failed'' and r.error_code = ''CATALOG_IMAGE_POOL_EMPTY'' and exists (
            select 1 from private.catalog_generation_intents pi
              left join private.creation_closures pc on pc.intent_id = pi.id
             where pi.team_id = r.team_id and pi.actor_id = a.actor_id
               and pi.request_key = ''product-catalog:'' || r.child_key
               and (pc.intent_id is null or pc.reason = ''no_computer'')
               and pi.state not in (''registered'', ''canceled'', ''cleanup_pending'')),
          ''stoppedFor'', (select jsonb_build_object(',
    '          ''stoppedFor'', (select jsonb_build_object(');
  perform pg_temp.edit('public.retry_quick_catalog_row(uuid, uuid, integer, uuid)',
    '     and (c.reason = ''no_computer'' or (c.intent_id is null and target.error_code = ''CATALOG_IMAGE_POOL_EMPTY''))
',
    '     and c.reason = ''no_computer''
');
  perform pg_temp.edit('public.retry_quick_catalog_row(uuid, uuid, integer, uuid)',
    '    left join private.creation_closures c on c.intent_id = i.id',
    '    join private.creation_closures c on c.intent_id = i.id');
  perform pg_temp.edit('private.catalog_intent_variants_failed_park()',
    '  if new.state=''interrupted'' and new.checkpoint->>''safeErrorCode''=''CATALOG_IMAGE_POOL_EMPTY'' then
    new.next_attempt_at:=''infinity'';
  end if;
  if new.state=''interrupted'' and new.checkpoint->>''variantsFailed''=''true''
',
    '  if new.state=''interrupted'' and new.checkpoint->>''variantsFailed''=''true''
');
  perform pg_temp.edit('private.freeze_launch_catalog_resources(uuid, uuid, uuid)',
    'if images=''[]''::jsonb then raise exception ''WRONG_STATE'' using errcode=''55000'', detail=''catalog_images_empty''; end if;',
    'if images=''[]''::jsonb then raise exception ''WRONG_STATE'' using errcode=''55000''; end if;');
  perform pg_temp.edit('public.service_plan_catalog_resources(uuid, uuid, uuid, uuid, text)',
    'if images=''[]''::jsonb then raise exception ''WRONG_STATE'' using errcode=''55000'', detail=''catalog_images_empty''; end if;',
    'if images=''[]''::jsonb then raise exception ''WRONG_STATE'' using errcode=''55000''; end if;');
end;
$pool$;

do $view$
declare
  body text := pg_get_viewdef('public.analytics_catalog_generations'::regclass);
  anchor constant text := '''STORAGE_QUOTA_EXCEEDED''::text, ''CATALOG_IMAGE_POOL_EMPTY''::text])) THEN failure.code';
begin
  if (length(body) - length(replace(body, anchor, ''))) <> length(anchor) then
    raise exception 'EMPTY_PICTURE_POOL_PATCH_MISSING: the codes of analytics_catalog_generations';
  end if;
  execute 'create or replace view public.analytics_catalog_generations as '
    || replace(body, anchor, '''STORAGE_QUOTA_EXCEEDED''::text])) THEN failure.code');
end $view$;

create or replace function private.vady_user_failure_codes() returns text[]
language sql immutable set search_path = '' as $$
  select array['SOURCE_CHANGED', 'NEEDS_REAUTH', 'PERMISSION_DENIED', 'STORAGE_QUOTA_EXCEEDED']::text[]
$$;

do $guard$
declare
  definition text := pg_get_functiondef('public.analytics_properties_are_safe_v2(jsonb)'::regprocedure);
begin
  if (length(definition) - length(replace(definition, 'payload ->> ''launch_code'' in (''CATALOG_IMAGE_POOL_EMPTY'',''CREATIVES_MIXED'',', ''))) <> length('payload ->> ''launch_code'' in (''CATALOG_IMAGE_POOL_EMPTY'',''CREATIVES_MIXED'',') then
    raise exception 'ANALYTICS_GUARD_CHANGED';
  end if;
  execute replace(definition,'payload ->> ''launch_code'' in (''CATALOG_IMAGE_POOL_EMPTY'',''CREATIVES_MIXED'',','payload ->> ''launch_code'' in (''CREATIVES_MIXED'',');
end $guard$;

commit;
