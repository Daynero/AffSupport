-- A space with no product picture left is a final answer, not a passing one.
--
-- The draw answers '[]' and the plan of a catalog raised a bare WRONG_STATE, which the server takes for
-- another executor's turn and repeats: a quick-catalog row went round 24 times and said «the server is
-- not answering», and the recovery of creations took the same intent every five minutes without end.
-- Now the refusal carries DETAIL 'catalog_images_empty'; the functions of this release turn it into
-- CATALOG_IMAGE_POOL_EMPTY, which ends the row, parks the creation and closes an update round.
-- The message stays WRONG_STATE, so functions deployed before this one behave as they did, in either
-- order. Older pages show an unknown code by its general sentence and do not read `retryPictures`.
--
-- Forward-only: no row is changed. Reverse: supabase/rollback/20270428100000_empty_picture_pool_is_final.sql.

set local lock_timeout = '1950ms';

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
  -- A space without product pictures says so in DETAIL; the message stays what older functions know.
  perform pg_temp.edit('public.service_plan_catalog_resources(uuid, uuid, uuid, uuid, text)',
    'if images=''[]''::jsonb then raise exception ''WRONG_STATE'' using errcode=''55000''; end if;',
    'if images=''[]''::jsonb then raise exception ''WRONG_STATE'' using errcode=''55000'', detail=''catalog_images_empty''; end if;');
  perform pg_temp.edit('private.freeze_launch_catalog_resources(uuid, uuid, uuid)',
    'if images=''[]''::jsonb then raise exception ''WRONG_STATE'' using errcode=''55000''; end if;',
    'if images=''[]''::jsonb then raise exception ''WRONG_STATE'' using errcode=''55000'', detail=''catalog_images_empty''; end if;');
  -- The recovery pass leaves such a creation alone; a person still continues it.
  perform pg_temp.edit('private.catalog_intent_variants_failed_park()',
    '  if new.state=''interrupted'' and new.checkpoint->>''variantsFailed''=''true''
',
    '  if new.state=''interrupted'' and new.checkpoint->>''safeErrorCode''=''CATALOG_IMAGE_POOL_EMPTY'' then
    new.next_attempt_at:=''infinity'';
  end if;
  if new.state=''interrupted'' and new.checkpoint->>''variantsFailed''=''true''
');
  -- «Retry» takes such a row up again, and the receipt says that it can.
  perform pg_temp.edit('public.retry_quick_catalog_row(uuid, uuid, integer, uuid)',
    '    join private.creation_closures c on c.intent_id = i.id',
    '    left join private.creation_closures c on c.intent_id = i.id');
  perform pg_temp.edit('public.retry_quick_catalog_row(uuid, uuid, integer, uuid)',
    '     and c.reason = ''no_computer''
',
    '     and (c.reason = ''no_computer'' or (c.intent_id is null and target.error_code = ''CATALOG_IMAGE_POOL_EMPTY''))
');
  perform pg_temp.edit('private.quick_catalog_receipt(uuid)',
    '          ''stoppedFor'', (select jsonb_build_object(',
    '          ''retryPictures'', r.state = ''failed'' and r.error_code = ''CATALOG_IMAGE_POOL_EMPTY'' and exists (
            select 1 from private.catalog_generation_intents pi
              left join private.creation_closures pc on pc.intent_id = pi.id
             where pi.team_id = r.team_id and pi.actor_id = a.actor_id
               and pi.request_key = ''product-catalog:'' || r.child_key
               and (pc.intent_id is null or pc.reason = ''no_computer'')
               and pi.state not in (''registered'', ''canceled'', ''cleanup_pending'')),
          ''stoppedFor'', (select jsonb_build_object(');
  -- An update round ends on the first such answer, not on the fifth.
  perform pg_temp.edit('public.service_retry_catalog_update(uuid, text, text, timestamptz)',
    '     and tries >= private.catalog_round_try_limit()
',
    '     and (tries >= private.catalog_round_try_limit() or p_error = ''CATALOG_IMAGE_POOL_EMPTY'')
');
end;
$pool$;

-- The view of creations names only the codes of its list and calls the rest UNKNOWN; its columns and
-- grants stay. Product pictures are the person's to add: Vady does not take it for a failure of ours.
do $view$
declare
  body text := pg_get_viewdef('public.analytics_catalog_generations'::regclass);
  anchor constant text := '''STORAGE_QUOTA_EXCEEDED''::text])) THEN failure.code';
begin
  if (length(body) - length(replace(body, anchor, ''))) <> length(anchor) then
    raise exception 'EMPTY_PICTURE_POOL_PATCH_MISSING: the codes of analytics_catalog_generations';
  end if;
  execute 'create or replace view public.analytics_catalog_generations as '
    || replace(body, anchor, '''STORAGE_QUOTA_EXCEEDED''::text, ''CATALOG_IMAGE_POOL_EMPTY''::text])) THEN failure.code');
end $view$;

create or replace function private.vady_user_failure_codes() returns text[]
language sql immutable set search_path = '' as $$
  select array['SOURCE_CHANGED', 'NEEDS_REAUTH', 'PERMISSION_DENIED', 'STORAGE_QUOTA_EXCEEDED',
    'CATALOG_IMAGE_POOL_EMPTY']::text[]
$$;

-- A launch names the code in its analytics.
do $guard$
declare
  definition text := pg_get_functiondef('public.analytics_properties_are_safe_v2(jsonb)'::regprocedure);
begin
  if (length(definition) - length(replace(definition, 'payload ->> ''launch_code'' in (''CREATIVES_MIXED'',', ''))) <> length('payload ->> ''launch_code'' in (''CREATIVES_MIXED'',') then
    raise exception 'ANALYTICS_GUARD_CHANGED';
  end if;
  execute replace(definition,'payload ->> ''launch_code'' in (''CREATIVES_MIXED'',','payload ->> ''launch_code'' in (''CATALOG_IMAGE_POOL_EMPTY'',''CREATIVES_MIXED'',');
end $guard$;
