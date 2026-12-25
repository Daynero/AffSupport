-- 086: the pool of videos a re-stitched video may end with.
--
-- Two pools feed a video tail. The space's own: videos picked (files, or folders opened) in the end
-- slot's sources of an R2 space. And Soty's shared pool: a few videos the operator adds, kept in
-- the space bucket under `tail/v1/<id>` (outside `t/<team>/`, so no space's sweeper or quota sees
-- them) and read through a ticket route, because no member's grant opens that prefix.
--
-- What this migration adds, all additive:
--
-- 1. `private.restitch_global_videos`: the shared pool (ready/retired, how often it was handed out).
-- 2. `private.restitch_tail_tickets`: a ticket to read one shared video, with a use budget (ffmpeg
--    reads a file in many range requests) and a range limit. Only hashes are stored.
-- 3. `private.restitch_pool_videos_r2(team, user)`: the videos of a space's end pool, resolved the
--    way `restitch_pool_images_r2` resolves pictures: chosen files and the content of chosen
--    folders, active, in R2, not hidden (`._*`, `.DS_Store`), a video extension, with bytes.
-- 4. `public.restitch_pool_videos(team, scope)`: their count, for the settings panel.
-- 5. `public.service_draw_restitch_tail_videos(team, actor, exclude)`: up to six of the space's own
--    and three shared videos, in random order, for one claim; and
--    `public.service_draw_global_restitch_tail_video()`, one shared video for the compressor.
--    Service role only.
-- 6. `public.service_issue_restitch_tail_ticket(...)` / `public.service_take_restitch_tail_ticket(...)`.
-- 7. `public.admin_restitch_global_videos(action, payload)`: add, retire, list. Service role only
--    (the operator's script).
-- 8. Two anchored replacements: `effective_restitch_defaults_json` counts a pool that holds videos
--    as the end's own pool when the end is a video, and `draw_restitch_screens_for` no longer
--    refuses a draw with no picture when the end is a video (its candidates come with the claim).
--
-- Anchored replacements fail loudly when an anchor moved; applying the file twice changes nothing.
-- Forward-only; ROLLBACK.md names the reverse steps.
begin;

-- 1. The shared pool -----------------------------------------------------------------------------
create table if not exists private.restitch_global_videos (
  id uuid primary key default gen_random_uuid(),
  object_key text not null unique,
  duration_seconds numeric not null check (duration_seconds > 0),
  width integer check (width is null or width > 0),
  height integer check (height is null or height > 0),
  frame_rate numeric check (frame_rate is null or frame_rate > 0),
  size_bytes bigint not null check (size_bytes > 0),
  checksum text not null check (checksum ~ '^[0-9a-f]{64}$'),
  state text not null default 'ready' check (state in ('ready', 'retired')),
  issued_count bigint not null default 0,
  added_at timestamptz not null default now(),
  retired_at timestamptz,
  constraint restitch_global_videos_key_check check (object_key = 'tail/v1/' || id::text),
  constraint restitch_global_videos_retired_check check ((state = 'retired') = (retired_at is not null))
);
alter table private.restitch_global_videos enable row level security;
alter table private.restitch_global_videos force row level security;
revoke all on private.restitch_global_videos from public, anon, authenticated;

-- 2. Tickets to read one of them --------------------------------------------------------------------
create table if not exists private.restitch_tail_tickets (
  token_hash bytea primary key,
  video_id uuid not null references private.restitch_global_videos(id) on delete cascade,
  actor_id uuid not null,
  team_id uuid,
  expires_at timestamptz not null,
  uses_left integer not null check (uses_left >= 0),
  max_range_bytes integer not null check (max_range_bytes > 0),
  created_at timestamptz not null default now()
);
create index if not exists restitch_tail_tickets_expiry_idx
  on private.restitch_tail_tickets (expires_at);
alter table private.restitch_tail_tickets enable row level security;
alter table private.restitch_tail_tickets force row level security;
revoke all on private.restitch_tail_tickets from public, anon, authenticated;

-- 3. The space's own videos ----------------------------------------------------------------------------
-- A video the tail may be cut from: a video extension, a name that is not a hidden file, bytes, a
-- content id. The extensions are RESTITCH_TAIL_VIDEO_EXTENSIONS of packages/shared.
create or replace function private.restitch_video_ok(p_name text, p_size bigint, p_content text)
returns boolean language sql immutable set search_path = '' as $$
  select lower(p_name) ~ '\.(mp4|mov|m4v|webm|mkv)$'
     and p_name !~ '(^|/)\.[^/]*$'
     and p_size is not null and p_size > 0
     and p_content ~ '^[0-9a-f]{64}$';
$$;
revoke all on function private.restitch_video_ok(text, bigint, text)
  from public, anon, authenticated;

create or replace function private.restitch_pool_videos_r2(p_team uuid, p_user uuid)
returns table (material_id uuid, name text, content_id text, size_bytes bigint)
language sql stable security definer set search_path = '' as $$
  with recursive folders as (
    select folder.id::text as folder_key
    from public.team_restitch_sources as source
    join public.team_materials as folder
      on folder.id = source.material_id and folder.team_id = source.team_id
    where source.team_id = p_team and source.slot = 'end' and source.kind = 'folder'
      and source.user_id is not distinct from p_user
      and folder.kind = 'folder' and folder.lifecycle = 'active' and folder.connection_id is null
    union
    select child.id::text
    from public.team_materials as child
    join folders on child.parent_folder_id = folders.folder_key
    where child.team_id = p_team and child.kind = 'folder' and child.lifecycle = 'active'
      and child.connection_id is null
  ), candidates as (
    select video.id, video.name, object.content_id, object.byte_size as size_bytes
    from public.team_materials as video
    join public.space_objects as object
      on object.id = video.space_object_id and object.team_id = video.team_id
     and object.kind = 'original' and object.state = 'committed'
    where video.team_id = p_team and video.lifecycle = 'active' and video.kind = 'file'
      and video.category = 'video' and video.connection_id is null
      and private.restitch_video_ok(video.name, object.byte_size, object.content_id)
      and (
        video.parent_folder_id in (select folder_key from folders)
        or exists (
          select 1 from public.team_restitch_sources as source
          where source.team_id = p_team and source.slot = 'end' and source.kind = 'file'
            and source.material_id = video.id and source.user_id is not distinct from p_user
        )
      )
  ), unique_bytes as (
    select distinct on (candidates.content_id) *
    from candidates
    order by candidates.content_id, lower(candidates.name), candidates.id
  )
  select unique_bytes.id, unique_bytes.name, unique_bytes.content_id, unique_bytes.size_bytes
  from unique_bytes
  order by lower(unique_bytes.name), unique_bytes.id;
$$;
revoke all on function private.restitch_pool_videos_r2(uuid, uuid) from public, anon, authenticated;

-- 4. The count for the settings panel --------------------------------------------------------------------
create or replace function public.restitch_pool_videos(p_team uuid, p_scope text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid;
  v_count integer;
  v_sources jsonb;
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'RESTITCH_FORBIDDEN' using errcode = '42501';
  end if;
  if p_scope not in ('owner', 'self') then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  if not private.space_is_r2(p_team) then
    return jsonb_build_object('count', 0, 'sources', '{}'::jsonb);
  end if;
  v_user := case when p_scope = 'self' then auth.uid() else null end;
  select count(*) into v_count from private.restitch_pool_videos_r2(p_team, v_user);
  -- One number per source row the panel shows: a file is 0 or 1, a folder the videos below it.
  select coalesce(jsonb_object_agg(entry.source_id, entry.videos), '{}'::jsonb) into v_sources
  from (
    select source.material_id::text as source_id,
      case when source.kind = 'file' then (
        select count(*) from public.team_materials as video
        join public.space_objects as object
          on object.id = video.space_object_id and object.team_id = video.team_id
         and object.kind = 'original' and object.state = 'committed'
        where video.id = source.material_id and video.team_id = p_team
          and video.lifecycle = 'active' and video.kind = 'file' and video.category = 'video'
          and video.connection_id is null
          and private.restitch_video_ok(video.name, object.byte_size, object.content_id))
      else (
        with recursive folders as (
          select folder.id::text as folder_key
          from public.team_materials as folder
          where folder.id = source.material_id and folder.team_id = p_team
            and folder.kind = 'folder' and folder.lifecycle = 'active'
            and folder.connection_id is null
          union
          select child.id::text
          from public.team_materials as child
          join folders on child.parent_folder_id = folders.folder_key
          where child.team_id = p_team and child.kind = 'folder' and child.lifecycle = 'active'
            and child.connection_id is null
        )
        select count(*) from public.team_materials as video
        join public.space_objects as object
          on object.id = video.space_object_id and object.team_id = video.team_id
         and object.kind = 'original' and object.state = 'committed'
        where video.team_id = p_team and video.lifecycle = 'active' and video.kind = 'file'
          and video.category = 'video' and video.connection_id is null
          and video.parent_folder_id in (select folder_key from folders)
          and private.restitch_video_ok(video.name, object.byte_size, object.content_id))
      end as videos
    from public.team_restitch_sources as source
    where source.team_id = p_team and source.slot = 'end'
      and source.user_id is not distinct from v_user and source.material_id is not null
  ) as entry;
  return jsonb_build_object('count', v_count, 'sources', v_sources);
end $$;
revoke all on function public.restitch_pool_videos(uuid, text) from public, anon;
grant execute on function public.restitch_pool_videos(uuid, text) to authenticated;

-- 5. One claim's candidates ----------------------------------------------------------------------------------
create or replace function public.service_draw_restitch_tail_videos(
  p_team uuid, p_actor uuid, p_exclude uuid[] default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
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
           'sizeBytes', pick.size_bytes, 'durationSeconds', pick.duration_seconds)), '[]'::jsonb)
    into v_global
  from (
    select video.id, video.checksum, video.size_bytes, video.duration_seconds
    from private.restitch_global_videos as video
    where video.state = 'ready' and not (video.id = any (coalesce(p_exclude, '{}')))
    order by random() limit 3
  ) as pick;
  return jsonb_build_object('own', v_own, 'global', v_global);
end $$;
revoke all on function public.service_draw_restitch_tail_videos(uuid, uuid, uuid[])
  from public, anon, authenticated;
grant execute on function public.service_draw_restitch_tail_videos(uuid, uuid, uuid[])
  to service_role;

-- One shared video for the compressor, which has no space and no claim.
create or replace function public.service_draw_global_restitch_tail_video()
returns jsonb language sql security definer set search_path = '' as $$
  select jsonb_build_object(
           'videoId', video.id, 'contentId', video.checksum,
           'sizeBytes', video.size_bytes, 'durationSeconds', video.duration_seconds)
  from private.restitch_global_videos as video
  where video.state = 'ready'
  order by random() limit 1;
$$;
revoke all on function public.service_draw_global_restitch_tail_video()
  from public, anon, authenticated;
grant execute on function public.service_draw_global_restitch_tail_video() to service_role;

-- 6. Tickets -------------------------------------------------------------------------------------------------------
create or replace function public.service_issue_restitch_tail_ticket(
  p_actor uuid, p_team uuid, p_video uuid, p_token_hash bytea, p_expires_at timestamptz,
  p_max_uses integer, p_max_range_bytes integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if p_actor is null or p_token_hash is null or p_expires_at is null
     or p_max_uses is null or p_max_uses < 1 or p_max_range_bytes is null or p_max_range_bytes < 1
     or p_expires_at <= clock_timestamp() then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- Spent tickets of a day ago go on the way: the table stays a few hundred rows.
  delete from private.restitch_tail_tickets
   where token_hash in (
     select stale.token_hash from private.restitch_tail_tickets as stale
      where stale.expires_at < clock_timestamp() - interval '1 day' limit 500);
  update private.restitch_global_videos set issued_count = issued_count + 1
   where id = p_video and state = 'ready';
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  insert into private.restitch_tail_tickets
    (token_hash, video_id, actor_id, team_id, expires_at, uses_left, max_range_bytes)
  values (p_token_hash, p_video, p_actor, p_team, p_expires_at, p_max_uses, p_max_range_bytes);
  return jsonb_build_object('videoId', p_video, 'expiresAt', p_expires_at);
end $$;
revoke all on function public.service_issue_restitch_tail_ticket(
  uuid, uuid, uuid, bytea, timestamptz, integer, integer) from public, anon, authenticated;
grant execute on function public.service_issue_restitch_tail_ticket(
  uuid, uuid, uuid, bytea, timestamptz, integer, integer) to service_role;

create or replace function public.service_take_restitch_tail_ticket(p_token_hash bytea)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_ticket private.restitch_tail_tickets;
  v_video private.restitch_global_videos;
begin
  select * into v_ticket from private.restitch_tail_tickets
   where token_hash = p_token_hash for update;
  if v_ticket.token_hash is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_ticket.expires_at <= clock_timestamp() or v_ticket.uses_left < 1 then
    raise exception 'EXPIRED' using errcode = 'P0001';
  end if;
  select * into v_video from private.restitch_global_videos where id = v_ticket.video_id;
  if v_video.id is null or v_video.state <> 'ready' then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  update private.restitch_tail_tickets set uses_left = uses_left - 1
   where token_hash = p_token_hash;
  return jsonb_build_object('objectKey', v_video.object_key, 'sizeBytes', v_video.size_bytes,
                            'maxRangeBytes', v_ticket.max_range_bytes, 'videoId', v_video.id,
                            'contentId', v_video.checksum, 'expiresAt', v_ticket.expires_at);
end $$;
revoke all on function public.service_take_restitch_tail_ticket(bytea)
  from public, anon, authenticated;
grant execute on function public.service_take_restitch_tail_ticket(bytea) to service_role;

-- 7. The operator's door ------------------------------------------------------------------------------------------------
create or replace function public.admin_restitch_global_videos(p_action text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_row private.restitch_global_videos;
begin
  if p_action = 'add' then
    v_id := coalesce((p_payload ->> 'id')::uuid, gen_random_uuid());
    insert into private.restitch_global_videos
      (id, object_key, duration_seconds, width, height, frame_rate, size_bytes, checksum)
    values (v_id, 'tail/v1/' || v_id::text, (p_payload ->> 'durationSeconds')::numeric,
            (p_payload ->> 'width')::integer, (p_payload ->> 'height')::integer,
            (p_payload ->> 'frameRate')::numeric, (p_payload ->> 'sizeBytes')::bigint,
            p_payload ->> 'checksum')
    on conflict (id) do nothing;
    select * into v_row from private.restitch_global_videos where id = v_id;
    -- The same id with other bytes is a mistake, not an update.
    if v_row.checksum is distinct from (p_payload ->> 'checksum') then
      raise exception 'CONFLICT' using errcode = 'P0001';
    end if;
    return jsonb_build_object('id', v_row.id, 'objectKey', v_row.object_key);
  elsif p_action = 'retire' then
    update private.restitch_global_videos
       set state = 'retired', retired_at = clock_timestamp()
     where id = (p_payload ->> 'id')::uuid and state = 'ready'
     returning * into v_row;
    if v_row.id is null then
      select * into v_row from private.restitch_global_videos where id = (p_payload ->> 'id')::uuid;
      if v_row.id is null then
        raise exception 'NOT_FOUND' using errcode = 'P0001';
      end if;
    end if;
    return jsonb_build_object('id', v_row.id, 'state', v_row.state);
  elsif p_action = 'list' then
    return coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', video.id, 'objectKey', video.object_key, 'state', video.state,
        'durationSeconds', video.duration_seconds, 'width', video.width, 'height', video.height,
        'frameRate', video.frame_rate, 'sizeBytes', video.size_bytes, 'checksum', video.checksum,
        'issuedCount', video.issued_count, 'addedAt', video.added_at,
        'retiredAt', video.retired_at,
        'liveTickets', (select count(*) from private.restitch_tail_tickets as ticket
                         where ticket.video_id = video.id and ticket.expires_at > clock_timestamp()
                           and ticket.uses_left > 0)
      ) order by video.added_at, video.id)
      from private.restitch_global_videos as video), '[]'::jsonb);
  end if;
  raise exception 'INVALID_INPUT' using errcode = '22023';
end $$;
revoke all on function public.admin_restitch_global_videos(text, jsonb)
  from public, anon, authenticated;
grant execute on function public.admin_restitch_global_videos(text, jsonb) to service_role;

-- 8. The two replacements ---------------------------------------------------------------------------------------------------------
do $effective$
declare
  d text;
begin
  select pg_get_functiondef('private.effective_restitch_defaults_json(uuid,uuid)'::regprocedure)
    into d;
  if strpos(d, 'end_pool_videos_086') = 0 then
    d := private.restitch_patch_once(d,
      $a$    own_end := end_on and exists(select 1 from private.restitch_pool_images(p_team, pool_user, 'end'));$a$,
      $a$    -- end_pool_videos_086: a pool of videos is the end's own pool when the end is a video.
    own_end := end_on and (
      exists(select 1 from private.restitch_pool_images(p_team, pool_user, 'end'))
      or (coalesce(base ->> 'endKind', '') = 'video'
          and exists(select 1 from private.restitch_pool_videos_r2(p_team, pool_user))));$a$);
    execute d;
  end if;
end $effective$;

do $draw$
declare
  d text;
begin
  select pg_get_functiondef('private.draw_restitch_screens_for(uuid,uuid,jsonb,uuid[])'::regprocedure)
    into d;
  if strpos(d, 'end_video_draw_086') = 0 then
    d := private.restitch_patch_once(d,
      $a$  if v_operation <> 'unstitch' and jsonb_array_length(v_screens) = 0$a$,
      $a$  -- end_video_draw_086: with a video end the tail's candidates come with the claim, so a
  -- pool with no picture in it is not a refusal.
  if v_operation <> 'unstitch' and jsonb_array_length(v_screens) = 0
     and coalesce(p_settings ->> 'endKind', 'image') <> 'video'$a$);
    execute d;
  end if;
end $draw$;

commit;
