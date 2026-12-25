-- 086 follow-up: Soty's shared pool of tail videos, operated from the admin page.
--
-- Until now only `scripts/restitch-global-videos.mjs` added and retired the pool's videos, with
-- the service role. The admin page («Відео зашивки») does the same for a platform administrator:
--
-- 1. `private.restitch_global_videos` keeps a display name and a small JPEG poster (a data URL the
--    page made from the prepared video), both optional: the script's rows have neither.
-- 2. `public.admin_restitch_global_videos('add', …)` stores them when given; `list` returns them.
--    Everything else of the operator's door is as 20270108110000 left it.
-- 3. `public.admin_tail_pool(action, payload)`: the page's door, for `authenticated`, checked with
--    `private.catalog_global_operator` as the image pool's: `authorize` (the upload route of
--    `space-storage` asks it before it touches the bucket), `list` (the ready videos, newest first)
--    and `retire`. Adding stays with the service role: only `space-storage` registers a video,
--    after it has read the stored file and found an H.264 video in it.
--
-- Additive and idempotent; applying it twice changes nothing. Reverse steps in ROLLBACK.md.
begin;

alter table private.restitch_global_videos add column if not exists name text;
alter table private.restitch_global_videos add column if not exists poster text;
do $checks$
begin
  if not exists (select 1 from pg_constraint where conname = 'restitch_global_videos_name_check') then
    alter table private.restitch_global_videos add constraint restitch_global_videos_name_check
      check (name is null or char_length(name) between 1 and 200);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'restitch_global_videos_poster_check') then
    alter table private.restitch_global_videos add constraint restitch_global_videos_poster_check
      check (poster is null or (char_length(poster) <= 98304
                                and poster ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$'));
  end if;
end $checks$;

create or replace function public.admin_restitch_global_videos(p_action text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_row private.restitch_global_videos;
begin
  if p_action = 'add' then
    v_id := coalesce((p_payload ->> 'id')::uuid, gen_random_uuid());
    insert into private.restitch_global_videos
      (id, object_key, duration_seconds, width, height, frame_rate, size_bytes, checksum, name, poster)
    values (v_id, 'tail/v1/' || v_id::text, (p_payload ->> 'durationSeconds')::numeric,
            (p_payload ->> 'width')::integer, (p_payload ->> 'height')::integer,
            (p_payload ->> 'frameRate')::numeric, (p_payload ->> 'sizeBytes')::bigint,
            p_payload ->> 'checksum', nullif(p_payload ->> 'name', ''),
            nullif(p_payload ->> 'poster', ''))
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
        'name', video.name,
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

create or replace function public.admin_tail_pool(p_action text, p_payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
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
  elsif p_action = 'retire' then
    begin
      v_id := (p_payload ->> 'id')::uuid;
    exception when invalid_text_representation then
      raise exception 'INVALID_INPUT' using errcode = '22023';
    end;
    -- As the script's `retire`: the row stays (its tickets and counts with it), it is only
    -- never drawn again. The object stays in R2 for agents that hold a ticket to it.
    return public.admin_restitch_global_videos('retire', jsonb_build_object('id', v_id));
  end if;
  raise exception 'INVALID_INPUT' using errcode = '22023';
end $$;
revoke all on function public.admin_tail_pool(text, jsonb) from public, anon;
grant execute on function public.admin_tail_pool(text, jsonb) to authenticated;

commit;
