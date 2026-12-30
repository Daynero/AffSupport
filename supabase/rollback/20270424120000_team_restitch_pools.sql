-- Takes 20270424120000 back: a re-stitch draws from the space's files or a person's own, as before. What the
-- team's keepers picked, what goes with one's own files and what was switched off are lost; the files stay
-- in their folders. A catalog made meanwhile is again made with the settings of whoever takes its round.
--   psql -v ON_ERROR_STOP=1 -f supabase/rollback/20270424120000_team_restitch_pools.sql
begin;
set local lock_timeout = '1900ms';

create or replace function pg_temp.pools_edit(p_function regprocedure, p_old text, p_new text, p_times integer default 1)
returns void language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) <> length(p_old) * p_times then
    raise exception 'POOLS_PATCH_MISSING: % in %', left(p_old, 80), p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

-- The lines the migration put into functions, out of them again.
select pg_temp.pools_edit('private.restitch_pool_images_r2(uuid,uuid,text)'::regprocedure,
'private.restitch_sources_all as source',
'public.team_restitch_sources as source', 2);
select pg_temp.pools_edit('private.restitch_pool_videos_r2(uuid,uuid)'::regprocedure,
'private.restitch_sources_all as source',
'public.team_restitch_sources as source', 2);
select pg_temp.pools_edit('private.restitch_pool_json_r2(uuid,uuid,text)'::regprocedure,
'private.restitch_sources_all as source',
'public.team_restitch_sources as source');
select pg_temp.pools_edit('private.effective_restitch_defaults_json(uuid,uuid,text)'::regprocedure,
$b$  -- team_pools_102: the files of the space's team and what a person switched off count too.
  if base->>'sourceMode' is distinct from 'drive' and private.restitch_crew(p_team) is not null
     and jsonb_array_length(coalesce(base->'startImageIds', '[]'::jsonb)) = 0
     and jsonb_array_length(coalesce(base->'endImageIds', '[]'::jsonb)) = 0 then
    base := base || jsonb_build_object('sourceMode', 'drive');
  end if;
  if base->>'sourceMode' = 'drive' then
    own_start := start_on and exists(select 1 from private.restitch_pool(p_team, p_actor, 'start'));
    -- end_pool_videos_086: a pool of videos is the end's own pool when the end is a video.
    own_end := end_on and (
      exists(select 1 from private.restitch_pool(p_team, p_actor, 'end'))
      or (coalesce(base ->> 'endKind', '') = 'video'
          and exists(select 1 from private.restitch_pool(p_team, p_actor, 'video'))));
$b$,
$a$  if base->>'sourceMode' = 'drive' then
    own_start := start_on and exists(select 1 from private.restitch_pool_images(p_team, pool_user, 'start'));
    -- end_pool_videos_086: a pool of videos is the end's own pool when the end is a video.
    own_end := end_on and (
      exists(select 1 from private.restitch_pool_images(p_team, pool_user, 'end'))
      or (coalesce(base ->> 'endKind', '') = 'video'
          and exists(select 1 from private.restitch_pool_videos_r2(p_team, pool_user))));
$a$);
select pg_temp.pools_edit('public.draw_restitch_screens_for_end(uuid,text,uuid[])'::regprocedure,
$b$  return private.draw_restitch_pool(p_team, auth.uid(),
    private.effective_restitch_defaults_json(p_team, auth.uid(), p_end), p_exclude, false);$b$,
$a$  return private.draw_restitch_screens_for(p_team, private.restitch_pool_user(p_team, auth.uid()),
    private.effective_restitch_defaults_json(p_team, auth.uid(), p_end), p_exclude);$a$);
select pg_temp.pools_edit('public.prepare_launch_restitch_unchecked(uuid,uuid,uuid[])'::regprocedure,
'pool_user:=g.actor_id;',
'pool_user:=private.launch_restitch_pool_user(p_team,g.actor_id);');
select pg_temp.pools_edit('public.restitch_pool_refused(uuid,text,text,jsonb)'::regprocedure,
$b$  from private.restitch_pool(
          p_team, case when p_scope = 'self' then auth.uid() else null end, p_slot) as pool
  where pool.place <= 500;$b$,
$a$  from (select * from private.restitch_pool_images(
          p_team, case when p_scope = 'self' then auth.uid() else null end, p_slot) limit 500) as pool;$a$);
select pg_temp.pools_edit('public.service_draw_restitch_screens(uuid,uuid,uuid[])'::regprocedure,
'p_team, v_owner, private.effective_restitch_defaults_json(p_team, v_owner), p_exclude);',
'p_team, null, private.effective_restitch_defaults_json(p_team, v_owner), p_exclude);');
select pg_temp.pools_edit('public.service_draw_restitch_screens_for_settings(uuid,uuid,jsonb,uuid[])'::regprocedure,
'p_team, p_actor, p_settings, p_exclude);',
'p_team, private.restitch_pool_user(p_team, p_actor), p_settings, p_exclude);');
select pg_temp.pools_edit('private.queue_catalog_r2_round_sets(uuid)'::regprocedure,
'v_defaults := private.catalog_restitch_settings(v_team, private.catalog_restitch_person(p_catalog, v_actor), p_catalog);',
'v_defaults := private.catalog_restitch_settings(v_team, v_actor, p_catalog);');
select pg_temp.pools_edit('public.service_claim_restitch_job(uuid,uuid,bytea,integer)'::regprocedure,
'private.catalog_restitch_settings(claimed.team_id, private.catalog_restitch_person(claimed.catalog_material_id, team.owner_id), claimed.catalog_material_id)',
'private.catalog_restitch_settings(claimed.team_id, team.owner_id, claimed.catalog_material_id)');
select pg_temp.pools_edit('public.service_draw_catalog_restitch_screens(uuid,uuid,uuid[])'::regprocedure,
$b$  if v_owner is null then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  v_owner := private.catalog_restitch_person(p_catalog, v_owner);
  return private.draw_restitch_screens_for(
    p_team, v_owner, $b$,
$a$  if v_owner is null then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  return private.draw_restitch_screens_for(
    p_team, null, $a$);
select pg_temp.pools_edit('private.consume_team_transfer_grant(bytea,text)'::regprocedure,
$b$     and not (grant_row.purpose = 'download_range'
       and (private.reads_insert(grant_row.actor_id, grant_row.team_id, grant_row.material_id)
         or private.reads_pool(grant_row.actor_id, grant_row.team_id, grant_row.material_id))) then$b$,
$a$     and not (grant_row.purpose = 'download_range'
       and private.reads_insert(grant_row.actor_id, grant_row.team_id, grant_row.material_id)) then$a$);
select pg_temp.pools_edit('public.service_space_insert_reader(uuid,uuid)'::regprocedure,
'and (private.insert_reader(p_user, p_source) or private.pool_reader(p_user, p_source));',
'and private.insert_reader(p_user, p_source);');
select pg_temp.pools_edit('public.service_space_insert_file(uuid,uuid,uuid)'::regprocedure,
'and (private.reads_insert(p_user, p_source, p_material) or private.reads_pool(p_user, p_source, p_material));',
'and private.reads_insert(p_user, p_source, p_material);');
select pg_temp.pools_edit('private.task_cleanup_exempt_tables()'::regprocedure,
$b$    ('private', 'restitch_pool_choices', 'team_id,user_id,slot,mode', 'which files a person draws from, not the files'),
    ('private', 'restitch_pool_offs', 'user_id,content', 'what a picture shows, by its content'),
    ('private', 'restitch_released_executor_claims',$b$,
$a$    ('private', 'restitch_released_executor_claims',$a$);

-- The functions it replaced whole, as they were.
CREATE OR REPLACE FUNCTION private.draw_restitch_screens_for(p_team uuid, p_user uuid, p_settings jsonb, p_exclude uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_operation text := coalesce(p_settings ->> 'operation', 'restitch');
  v_screens jsonb := '[]'::jsonb;
  v_pool jsonb := '{}'::jsonb;
  v_slot text;
  v_enabled boolean;
  v_pick record;
  v_state text;
begin
  if p_settings is null then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  if coalesce(p_settings ->> 'sourceMode', 'legacy') <> 'drive' then
    return jsonb_build_object(
      'sourceMode', 'legacy',
      'pool', jsonb_build_object('start', 'empty', 'end', 'empty'),
      'screens', '[]'::jsonb);
  end if;
  perform private.resolve_restitch_pending(p_team);
  foreach v_slot in array array['start', 'end'] loop
    v_enabled := coalesce((p_settings ->> (v_slot || 'Enabled'))::boolean, true);
    v_state := (private.restitch_pool_json(p_team, p_user, v_slot)) ->> 'state';
    v_pool := v_pool || jsonb_build_object(v_slot, v_state);
    if v_operation = 'unstitch' or not v_enabled or v_state = 'empty' then
      continue;
    end if;
    select * into v_pick from (
      select * from private.restitch_pool_images(p_team, p_user, v_slot) limit 500
    ) as pool
    where not (pool.material_id = any (coalesce(p_exclude, '{}')))
    order by random() limit 1;
    if v_pick.material_id is not null then
      v_screens := v_screens || jsonb_build_array(jsonb_build_object(
        'slot', v_slot,
        'materialId', v_pick.material_id,
        'checksum', v_pick.checksum,
        'name', v_pick.name,
        'fileName', v_pick.name,
        'mimeType', v_pick.mime_type,
        'sizeBytes', v_pick.size_bytes,
        'driveVersion', v_pick.drive_version
      ));
    end if;
  end loop;
  -- end_video_draw_086: with a video end the tail's candidates come with the claim, so a
  -- pool with no picture in it is not a refusal.
  if v_operation <> 'unstitch' and jsonb_array_length(v_screens) = 0
     and coalesce(p_settings ->> 'endKind', 'image') <> 'video'
     and (coalesce((p_settings ->> 'startEnabled')::boolean, true)
          or coalesce((p_settings ->> 'endEnabled')::boolean, true)) then
    raise exception 'RESTITCH_POOL_EMPTY' using errcode = '22023';
  end if;
  return jsonb_build_object('sourceMode', 'drive', 'pool', v_pool, 'screens', v_screens);
end;
$function$;

CREATE OR REPLACE FUNCTION public.draw_restitch_screens(p_team uuid, p_exclude uuid[] DEFAULT '{}'::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_owner uuid;
  v_preference public.team_member_restitch_preferences;
  v_user uuid := null;
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'RESTITCH_FORBIDDEN' using errcode = '42501';
  end if;
  select owner_id into v_owner from public.teams where id = p_team;
  select * into v_preference from public.team_member_restitch_preferences
   where team_id = p_team and user_id = auth.uid();
  if auth.uid() <> v_owner and v_preference.user_id is not null and not v_preference.use_owner then
    v_user := auth.uid();
  end if;
  return private.draw_restitch_screens_for(
    p_team, v_user, private.effective_restitch_defaults_json(p_team, auth.uid()), p_exclude);
end;
$function$;

CREATE OR REPLACE FUNCTION private.launch_restitch_settings_version(p_team uuid, p_actor uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select encode(extensions.digest(jsonb_build_object(
 'defaults',private.effective_restitch_defaults_json(p_team,p_actor)-'updatedBy',
 'start',(select coalesce(jsonb_agg(jsonb_build_array(material_id,drive_file_id,resource_key,coalesce(checksum,drive_version)) order by material_id),'[]') from private.restitch_pool_images(p_team,private.launch_restitch_pool_user(p_team,p_actor),'start')),
 'end',(select coalesce(jsonb_agg(jsonb_build_array(material_id,drive_file_id,resource_key,coalesce(checksum,drive_version)) order by material_id),'[]') from private.restitch_pool_images(p_team,private.launch_restitch_pool_user(p_team,p_actor),'end'))
 )::text,'sha256'),'hex');
$function$;

CREATE OR REPLACE FUNCTION private.catalog_restitch_basis(p_catalog uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select encode(sha256(convert_to(jsonb_build_object(
      'creatives', coalesce((
        select jsonb_agg(jsonb_build_array(segment.material_id, object.content_id, segment.variant_count)
                         order by segment.segment)
        from private.catalog_r2_round_segments(p_catalog) as segment
        left join public.team_materials as material
          on material.id = segment.material_id and material.team_id = catalog.team_id
        left join public.space_objects as object
          on object.id = material.space_object_id and object.team_id = material.team_id), '[]'::jsonb),
      'settings', private.catalog_restitch_settings(
        catalog.team_id, coalesce(private.catalog_r2_round_actor(p_catalog), team.owner_id), p_catalog)
    )::text, 'UTF8')), 'hex')
  from public.team_product_catalogs as catalog
  join public.teams as team on team.id = catalog.team_id
  where catalog.material_id = p_catalog;
$function$;

CREATE OR REPLACE FUNCTION public.service_draw_restitch_tail_videos(p_team uuid, p_actor uuid, p_exclude uuid[] DEFAULT '{}'::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_owner uuid;
  v_pool_user uuid;
  v_preference public.team_member_restitch_preferences;
  v_own jsonb;
  v_global jsonb;
begin
  select owner_id into v_owner from public.teams where id = p_team;
  if v_owner is null then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  if not private.space_is_r2(p_team) then
    return jsonb_build_object('own', '[]'::jsonb, 'global', '[]'::jsonb);
  end if;
  -- Whose pool: a member with settings of their own draws from theirs, as
  -- effective_restitch_defaults_json hands it out; everyone else from the space's.
  select * into v_preference from public.team_member_restitch_preferences
   where team_id = p_team and user_id = p_actor;
  if p_actor <> v_owner and v_preference.user_id is not null and not v_preference.use_owner then
    v_pool_user := v_preference.user_id;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'materialId', pick.material_id, 'contentId', pick.content_id,
           'sizeBytes', pick.size_bytes, 'name', pick.name)), '[]'::jsonb)
    into v_own
  from (
    select * from private.restitch_pool_videos_r2(p_team, v_pool_user) as pool
    where not (pool.material_id = any (coalesce(p_exclude, '{}')))
    order by random() limit 6
  ) as pick;
  select coalesce(jsonb_agg(jsonb_build_object(
           'videoId', pick.id, 'contentId', pick.checksum,
           'sizeBytes', pick.size_bytes, 'durationSeconds', pick.duration_seconds,
           /* tail_copies_0119 */ 'copies', private.restitch_tail_copies_json(pick.id))), '[]'::jsonb)
    into v_global
  from (
    select video.id, video.checksum, video.size_bytes, video.duration_seconds
    from private.restitch_global_videos as video
    where video.state = 'ready' and not (video.id = any (coalesce(p_exclude, '{}')))
    order by random() limit 3
  ) as pick;
  return jsonb_build_object('own', v_own, 'global', v_global);
end $function$;

drop view private.restitch_sources_all;
drop function public.draw_restitch_pool_screens(uuid, text, uuid[]), public.restitch_pools(uuid),
  public.restitch_pool_files(uuid, text, text), public.set_restitch_pool_choice(uuid, text, text),
  public.set_restitch_pool_off(uuid, text[], boolean), public.save_my_restitch_sources(uuid, text, jsonb),
  public.set_my_restitch_use_owner(uuid, boolean), public.catalog_restitch_author(uuid, uuid),
  public.crew_restitch_sources(uuid), public.set_crew_restitch_sources(uuid, text, jsonb),
  public.service_draw_space_variant_restitch(uuid, uuid, uuid[]),
  public.service_draw_catalog_restitch(uuid, uuid, uuid[]),
  public.service_draw_space_variant_tails(uuid, uuid, uuid[]),
  public.service_draw_catalog_tails(uuid, uuid, uuid[]);
drop function private.crew_pool_user(), private.restitch_crew(uuid), private.restitch_level(uuid, uuid, text),
  private.restitch_pool_rule(uuid, uuid, text), private.restitch_pool_all(uuid, uuid, text),
  private.restitch_pool(uuid, uuid, text), private.draw_restitch_pool(uuid, uuid, jsonb, uuid[], boolean),
  private.restitch_pools_since(), private.catalog_restitch_person(uuid, uuid),
  private.space_variant_set_person(uuid), private.restitch_pools_basis(uuid, uuid, jsonb),
  private.draw_restitch_or_standard(uuid, uuid, jsonb, uuid[]), private.draw_restitch_tails(uuid, uuid, uuid[]),
  private.pool_reader(uuid, uuid), private.reads_pool(uuid, uuid, uuid), private.restitch_pool_member(uuid),
  private.restitch_pool_freeze(uuid, uuid, text), private.restitch_pool_slot(uuid, uuid, text),
  private.crew_pool_manager(uuid);
drop table private.crew_restitch_sources, private.restitch_pool_choices, private.restitch_pool_offs;

commit;
