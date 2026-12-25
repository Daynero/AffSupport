-- 19.12: ready copies of Soty's shared tail videos, fitted to the shapes bodies come in.
--
-- A video tail is the pool video encoded to the body's shape (size, frame rate, bit depth) so it
-- joins the body by stream copy; that encode is minutes of a person's computer. The
-- administrator's own agent makes copies for the shapes most bodies have and keeps them in R2
-- beside the pool video (`tail/c1/<video>/<copy>`); a claim's shared candidates carry their
-- ready copies, and an agent whose body has one of those shapes downloads it instead.
--
-- Nobody else uploads a copy. An agent that had to encode a shape no copy exists for reports the
-- demand with the ticket it read the video with; the administrator's page shows the shapes enough
-- people need and its agent makes them. Copies made on demand share a ceiling (20 GB, as
-- TAIL_COPY_DEMAND_CEILING_BYTES of packages/shared); the least recently taken go first, base
-- copies never.
--
-- 1. `private.restitch_tail_copies`, `private.restitch_tail_copy_demand`.
-- 2. `private.restitch_tail_copies_json(video)`: a video's ready copies, as a candidate carries
--    them; both draws hand them out (an anchored replacement and one redefinition).
-- 3. `public.service_take_restitch_tail_copy_ticket(hash, copy, count)`: the shared video's
--    ticket reads its copies too.
-- 4. `public.service_report_tail_copy_demand(hash, shape)`: demand, with that ticket.
-- 5. `public.admin_restitch_tail_copies(action, payload)` (service role, `space-storage`): begin,
--    ready, abort, list; begin evicts and hands back the keys to delete.
-- 6. `public.admin_tail_pool`: `copies` (the page's view), and `retire` retires a video's copies.
--
-- Additive; applying it twice changes nothing. Reverse steps in ROLLBACK.md.
begin;

-- 1. Tables -------------------------------------------------------------------------------------
create table if not exists private.restitch_tail_copies (
  id uuid primary key,
  video_id uuid not null references private.restitch_global_videos(id) on delete cascade,
  shape_key text not null check (shape_key ~
    '^[1-9][0-9]{1,3}x[1-9][0-9]{1,3}@[1-9][0-9]{0,5}/[1-9][0-9]{0,4}:(8|10):(cover|contain|stretch):r[1-9][0-9]{0,2}$'),
  kind text not null check (kind in ('base', 'demand')),
  cover_ms integer not null check (cover_ms > 0),
  frames integer not null check (frames > 0),
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  object_key text not null unique,
  state text not null default 'uploading' check (state in ('uploading', 'ready', 'retired')),
  made_by uuid,
  created_at timestamptz not null default clock_timestamp(),
  ready_at timestamptz,
  last_taken_at timestamptz,
  taken_count bigint not null default 0,
  retired_at timestamptz,
  retire_reason text,
  -- When `space-storage` was handed the key to delete; a retired copy not yet handed out still has bytes.
  deleted_at timestamptz,
  constraint restitch_tail_copies_key_check
    check (object_key = 'tail/c1/' || video_id::text || '/' || id::text),
  constraint restitch_tail_copies_retired_check
    check ((state = 'retired') = (retired_at is not null)),
  constraint restitch_tail_copies_ready_check
    check (state <> 'ready' or ready_at is not null)
);
create unique index if not exists restitch_tail_copies_live_idx
  on private.restitch_tail_copies (video_id, shape_key) where state <> 'retired';
create index if not exists restitch_tail_copies_sweep_idx
  on private.restitch_tail_copies (retired_at) where state = 'retired' and deleted_at is null;
alter table private.restitch_tail_copies enable row level security;
alter table private.restitch_tail_copies force row level security;
revoke all on private.restitch_tail_copies from public, anon, authenticated;

-- One row per person, shape and hour: a catalog of forty variations is one report, not forty.
create table if not exists private.restitch_tail_copy_demand (
  shape_key text not null check (shape_key ~
    '^[1-9][0-9]{1,3}x[1-9][0-9]{1,3}@[1-9][0-9]{0,5}/[1-9][0-9]{0,4}:(8|10):(cover|contain|stretch):r[1-9][0-9]{0,2}$'),
  actor_id uuid not null,
  hour timestamptz not null,
  video_id uuid,
  team_id uuid,
  primary key (shape_key, actor_id, hour)
);
create index if not exists restitch_tail_copy_demand_hour_idx
  on private.restitch_tail_copy_demand (hour);
alter table private.restitch_tail_copy_demand enable row level security;
alter table private.restitch_tail_copy_demand force row level security;
revoke all on private.restitch_tail_copy_demand from public, anon, authenticated;

-- 2. What a candidate carries ---------------------------------------------------------------------
create or replace function private.restitch_tail_copies_json(p_video uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', copy.id, 'shapeKey', copy.shape_key, 'coverMs', copy.cover_ms,
           'frames', copy.frames, 'sizeBytes', copy.size_bytes, 'sha256', copy.sha256)
           order by copy.shape_key), '[]'::jsonb)
  from (select * from private.restitch_tail_copies
         where video_id = p_video and state = 'ready'
         order by shape_key limit 64) as copy;
$$;
revoke all on function private.restitch_tail_copies_json(uuid) from public, anon, authenticated;

do $draw$
declare
  d text;
begin
  select pg_get_functiondef('public.service_draw_restitch_tail_videos(uuid,uuid,uuid[])'::regprocedure)
    into d;
  if strpos(d, 'tail_copies_0119') = 0 then
    d := private.restitch_patch_once(d,
      $a$'sizeBytes', pick.size_bytes, 'durationSeconds', pick.duration_seconds)), '[]'::jsonb)$a$,
      $a$'sizeBytes', pick.size_bytes, 'durationSeconds', pick.duration_seconds,
           /* tail_copies_0119 */ 'copies', private.restitch_tail_copies_json(pick.id))), '[]'::jsonb)$a$);
    execute d;
  end if;
end $draw$;

create or replace function public.service_draw_global_restitch_tail_video()
returns jsonb language sql security definer set search_path = '' as $$
  select jsonb_build_object(
           'videoId', video.id, 'contentId', video.checksum,
           'sizeBytes', video.size_bytes, 'durationSeconds', video.duration_seconds,
           'copies', private.restitch_tail_copies_json(video.id))
  from private.restitch_global_videos as video
  where video.state = 'ready'
  order by random() limit 1;
$$;
revoke all on function public.service_draw_global_restitch_tail_video()
  from public, anon, authenticated;
grant execute on function public.service_draw_global_restitch_tail_video() to service_role;

-- 3. Reading a copy with the video's ticket ---------------------------------------------------------
-- `p_count`: the trade (POST) counts a take; the range reads that follow do not.
create or replace function public.service_take_restitch_tail_copy_ticket(
  p_token_hash bytea, p_copy uuid, p_count boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_ticket private.restitch_tail_tickets;
  v_copy private.restitch_tail_copies;
begin
  select * into v_ticket from private.restitch_tail_tickets
   where token_hash = p_token_hash for update;
  if v_ticket.token_hash is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_ticket.expires_at <= clock_timestamp() or v_ticket.uses_left < 1 then
    raise exception 'EXPIRED' using errcode = 'P0001';
  end if;
  select copy.* into v_copy
    from private.restitch_tail_copies as copy
    join private.restitch_global_videos as video on video.id = copy.video_id
   where copy.id = p_copy and copy.video_id = v_ticket.video_id
     and copy.state = 'ready' and video.state = 'ready';
  if v_copy.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  update private.restitch_tail_tickets set uses_left = uses_left - 1
   where token_hash = p_token_hash;
  if coalesce(p_count, false) then
    update private.restitch_tail_copies
       set taken_count = taken_count + 1, last_taken_at = clock_timestamp()
     where id = v_copy.id;
  end if;
  return jsonb_build_object('objectKey', v_copy.object_key, 'sizeBytes', v_copy.size_bytes,
                            'maxRangeBytes', v_ticket.max_range_bytes, 'videoId', v_copy.video_id,
                            'copyId', v_copy.id, 'contentId', v_copy.sha256,
                            'expiresAt', v_ticket.expires_at);
end $$;
revoke all on function public.service_take_restitch_tail_copy_ticket(bytea, uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.service_take_restitch_tail_copy_ticket(bytea, uuid, boolean)
  to service_role;

-- 4. Demand ----------------------------------------------------------------------------------------------
-- The ticket names the person, the space and the video; a ticket that ran out still says who
-- needed the shape (a report comes after the encode, which may outlast the ticket's uses).
create or replace function public.service_report_tail_copy_demand(p_token_hash bytea, p_shape text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_ticket private.restitch_tail_tickets;
  v_count integer;
begin
  if p_shape is null or p_shape !~
     '^[1-9][0-9]{1,3}x[1-9][0-9]{1,3}@[1-9][0-9]{0,5}/[1-9][0-9]{0,4}:(8|10):(cover|contain|stretch):r[1-9][0-9]{0,2}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into v_ticket from private.restitch_tail_tickets where token_hash = p_token_hash;
  if v_ticket.token_hash is null or v_ticket.expires_at < clock_timestamp() - interval '1 day' then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  -- A month of reports is what the queue reads; older ones go on the way.
  delete from private.restitch_tail_copy_demand
   where (shape_key, actor_id, hour) in (
     select old.shape_key, old.actor_id, old.hour from private.restitch_tail_copy_demand as old
      where old.hour < clock_timestamp() - interval '30 days' limit 200);
  insert into private.restitch_tail_copy_demand (shape_key, actor_id, hour, video_id, team_id)
  values (p_shape, v_ticket.actor_id, date_trunc('hour', clock_timestamp()), v_ticket.video_id,
          v_ticket.team_id)
  on conflict do nothing;
  get diagnostics v_count = row_count;
  return jsonb_build_object('recorded', v_count > 0);
end $$;
revoke all on function public.service_report_tail_copy_demand(bytea, text)
  from public, anon, authenticated;
grant execute on function public.service_report_tail_copy_demand(bytea, text) to service_role;

-- 5. The copies' door (service role: `space-storage`, after `admin_tail_pool('authorize')`) ------------------
create or replace function public.admin_restitch_tail_copies(p_action text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  -- TAIL_COPY_DEMAND_CEILING_BYTES of packages/shared.
  c_ceiling constant bigint := 20000000000;
  v_id uuid;
  v_video uuid;
  v_shape text;
  v_kind text;
  v_size bigint;
  v_recipe integer;
  v_held bigint;
  v_row private.restitch_tail_copies;
  v_victim private.restitch_tail_copies;
  v_delete jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(coalesce(p_payload, '{}'::jsonb)) is distinct from 'object' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if p_action = 'begin' then
    begin
      v_id := (p_payload ->> 'id')::uuid;
      v_video := (p_payload ->> 'videoId')::uuid;
      v_size := (p_payload ->> 'sizeBytes')::bigint;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end;
    v_shape := p_payload ->> 'shapeKey';
    v_kind := p_payload ->> 'kind';
    if v_id is null or v_video is null or v_size is null or v_size < 1
       or v_kind is null or v_kind not in ('base', 'demand') then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end if;
    perform 1 from private.restitch_global_videos where id = v_video and state = 'ready' for update;
    if not found then
      raise exception 'NOT_FOUND' using errcode = 'P0001';
    end if;
    -- One live copy of a shape: a ready one is done, an upload under way is someone's work; an
    -- upload abandoned two hours ago is not, nor one the same administrator began before (their
    -- agent was stopped mid-upload and is making it again).
    select * into v_row from private.restitch_tail_copies
     where video_id = v_video and shape_key = v_shape and state <> 'retired';
    if v_row.id is not null then
      if v_row.state = 'uploading'
         and (v_row.created_at < clock_timestamp() - interval '2 hours'
              or v_row.made_by = nullif(p_payload ->> 'madeBy', '')::uuid) then
        update private.restitch_tail_copies
           set state = 'retired', retired_at = clock_timestamp(), retire_reason = 'abandoned'
         where id = v_row.id;
      else
        raise exception 'CONFLICT' using errcode = 'P0001';
      end if;
    end if;
    v_recipe := substring(v_shape from ':r([0-9]+)$')::integer;
    -- What no longer earns its bytes goes first, whatever its kind: copies of a retired video and
    -- copies of an older recipe, which no agent of this recipe takes.
    update private.restitch_tail_copies as copy
       set state = 'retired', retired_at = clock_timestamp(),
           retire_reason = case when video.state <> 'ready' then 'video_retired' else 'old_recipe' end
      from private.restitch_global_videos as video
     where video.id = copy.video_id and copy.state = 'ready'
       and (video.state <> 'ready'
            or substring(copy.shape_key from ':r([0-9]+)$')::integer < v_recipe);
    if v_kind = 'demand' then
      select coalesce(sum(size_bytes), 0) into v_held from private.restitch_tail_copies
       where kind = 'demand' and state <> 'retired';
      for v_victim in
        select * from private.restitch_tail_copies
         where kind = 'demand' and state = 'ready'
         order by coalesce(last_taken_at, ready_at), taken_count, id
      loop
        exit when v_held + v_size <= c_ceiling;
        update private.restitch_tail_copies
           set state = 'retired', retired_at = clock_timestamp(), retire_reason = 'evicted'
         where id = v_victim.id;
        v_held := v_held - v_victim.size_bytes;
      end loop;
      if v_held + v_size > c_ceiling then
        raise exception 'TOO_LARGE' using errcode = 'P0001';
      end if;
    end if;
    begin
      insert into private.restitch_tail_copies
        (id, video_id, shape_key, kind, cover_ms, frames, size_bytes, sha256, object_key, made_by)
      values (v_id, v_video, v_shape, v_kind, (p_payload ->> 'coverMs')::integer,
              (p_payload ->> 'frames')::integer, v_size, p_payload ->> 'sha256',
              'tail/c1/' || v_video::text || '/' || v_id::text,
              nullif(p_payload ->> 'madeBy', '')::uuid);
    exception
      when check_violation or not_null_violation or invalid_text_representation
           or numeric_value_out_of_range then
        raise exception 'INVALID_INPUT' using errcode = '22023';
      when unique_violation then
        raise exception 'CONFLICT' using errcode = 'P0001';
    end;
    -- The bytes of retired copies, for `space-storage` to delete now.
    with swept as (
      update private.restitch_tail_copies set deleted_at = clock_timestamp()
       where id in (select id from private.restitch_tail_copies
                     where state = 'retired' and deleted_at is null
                     order by retired_at limit 100)
      returning object_key)
    select coalesce(jsonb_agg(object_key), '[]'::jsonb) into v_delete from swept;
    return jsonb_build_object('id', v_id, 'objectKey', 'tail/c1/' || v_video::text || '/' || v_id::text,
                              'delete', v_delete);
  elsif p_action = 'ready' then
    update private.restitch_tail_copies
       set state = 'ready', ready_at = clock_timestamp()
     where id = (p_payload ->> 'id')::uuid and state = 'uploading'
     returning * into v_row;
    if v_row.id is null then
      select * into v_row from private.restitch_tail_copies where id = (p_payload ->> 'id')::uuid;
      if v_row.id is null or v_row.state <> 'ready' then
        raise exception 'NOT_FOUND' using errcode = 'P0001';
      end if;
    end if;
    return jsonb_build_object('id', v_row.id, 'state', v_row.state);
  elsif p_action = 'abort' then
    update private.restitch_tail_copies
       set state = 'retired', retired_at = clock_timestamp(), retire_reason = 'aborted'
     where id = (p_payload ->> 'id')::uuid and state = 'uploading';
    return jsonb_build_object('id', p_payload ->> 'id');
  elsif p_action = 'get' then
    select * into v_row from private.restitch_tail_copies where id = (p_payload ->> 'id')::uuid;
    if v_row.id is null then
      raise exception 'NOT_FOUND' using errcode = 'P0001';
    end if;
    return jsonb_build_object('id', v_row.id, 'videoId', v_row.video_id,
                              'shapeKey', v_row.shape_key, 'kind', v_row.kind,
                              'coverMs', v_row.cover_ms, 'frames', v_row.frames,
                              'sizeBytes', v_row.size_bytes, 'sha256', v_row.sha256,
                              'objectKey', v_row.object_key, 'state', v_row.state);
  elsif p_action = 'list' then
    return jsonb_build_object(
      'copies', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', copy.id, 'videoId', copy.video_id, 'shapeKey', copy.shape_key,
          'kind', copy.kind, 'state', copy.state, 'coverMs', copy.cover_ms,
          'frames', copy.frames, 'sizeBytes', copy.size_bytes, 'takenCount', copy.taken_count,
          'lastTakenAt', copy.last_taken_at, 'readyAt', copy.ready_at,
          'createdAt', copy.created_at) order by copy.video_id, copy.shape_key)
        from private.restitch_tail_copies as copy
        where copy.state <> 'retired'), '[]'::jsonb),
      'demand', coalesce((
        select jsonb_agg(jsonb_build_object(
          'shapeKey', demand.shape_key, 'people', demand.people, 'reports', demand.reports,
          'lastAt', demand.last_at) order by demand.people desc, demand.reports desc,
          demand.shape_key)
        from (select shape_key, count(distinct actor_id) as people, count(*) as reports,
                     max(hour) as last_at
                from private.restitch_tail_copy_demand
               where hour > clock_timestamp() - interval '30 days'
               group by shape_key) as demand), '[]'::jsonb),
      'ceilingBytes', c_ceiling,
      'demandBytes', (select coalesce(sum(size_bytes), 0) from private.restitch_tail_copies
                       where kind = 'demand' and state <> 'retired'));
  end if;
  raise exception 'INVALID_INPUT' using errcode = '22023';
end $$;
revoke all on function public.admin_restitch_tail_copies(text, jsonb)
  from public, anon, authenticated;
grant execute on function public.admin_restitch_tail_copies(text, jsonb) to service_role;

-- 6. The page's door: `copies`, and a retired video takes its copies with it ----------------------------------
create or replace function public.admin_tail_pool(p_action text, p_payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_result jsonb;
begin
  if not private.catalog_global_operator(auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if jsonb_typeof(coalesce(p_payload, '{}'::jsonb)) is distinct from 'object' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if p_action = 'authorize' then
    return jsonb_build_object('ok', true);
  elsif p_action = 'list' then
    return jsonb_build_object('videos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', video.id, 'name', video.name, 'poster', video.poster,
        'durationSeconds', video.duration_seconds, 'width', video.width, 'height', video.height,
        'sizeBytes', video.size_bytes, 'issuedCount', video.issued_count,
        'addedAt', video.added_at
      ) order by video.added_at desc, video.id)
      from private.restitch_global_videos as video
      where video.state = 'ready'), '[]'::jsonb));
  elsif p_action = 'copies' then
    return public.admin_restitch_tail_copies('list', '{}'::jsonb);
  elsif p_action = 'retire' then
    begin
      v_id := (p_payload ->> 'id')::uuid;
    exception when invalid_text_representation then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end;
    -- As the script's `retire`: the row stays (its tickets and counts with it), it is only
    -- never drawn again. The object stays in R2 for agents that hold a ticket to it. Its copies
    -- are retired with it; their bytes go with the next copy an administrator's agent uploads.
    v_result := public.admin_restitch_global_videos('retire', jsonb_build_object('id', v_id));
    update private.restitch_tail_copies
       set state = 'retired', retired_at = clock_timestamp(), retire_reason = 'video_retired'
     where video_id = v_id and state <> 'retired';
    return v_result;
  end if;
  raise exception 'INVALID_INPUT' using errcode = '22023';
end $$;
revoke all on function public.admin_tail_pool(text, jsonb) from public, anon;
grant execute on function public.admin_tail_pool(text, jsonb) to authenticated;

commit;
