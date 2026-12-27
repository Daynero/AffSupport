-- Feature 094, wave 2: a place holds an ordered list of short videos, «one action, one video».
--
-- * knowledge_videos: many rows per place now (own id, position, a title in two languages). Rows
--   that were here stay, first in their place; without a title the web shows the place's name.
--   `version` is the video's own: another YouTube id raises it.
-- * knowledge_places.version: what a person's pin marks are counted against, in place of the
--   single video's version. A new YouTube id anywhere in the place raises it; an order, a title,
--   a length or a removal does not. It starts at the old video's version, so nobody's marks move.
-- * knowledge_video_progress: which videos a person watched to the end.
-- * knowledge_guide_progress.dismissed_by_person: «Більше не показувати» ticked by the person holds
--   through new videos. The tick that watching to the end sets by itself ends with the next one.
-- * The web already released keeps working on this database: knowledge_guide_state(),
--   knowledge_guide_mark(), admin_set_knowledge_video() and admin_list_knowledge_videos() keep
--   their names, arguments and fields. To them a place still has one video: the first the person
--   has not watched, or the first one when all are watched.
-- * New RPC: knowledge_guide_list(), knowledge_video_watched(), admin_list_knowledge_place_videos(),
--   admin_save_knowledge_place_video(), admin_remove_knowledge_place_video(),
--   admin_order_knowledge_place_videos().
-- * 13 places for subjects that had no article.

begin;
set local lock_timeout = '300ms';

insert into public.knowledge_places (place) values
  ('start'), ('install'), ('finder'), ('space-storage'), ('space-history'), ('tariff'),
  ('landing-optimizer'), ('landing-preview'), ('landing-editor'), ('two-factor'), ('power'),
  ('trouble'), ('support')
on conflict (place) do nothing;

alter table public.knowledge_guide_progress
  add column dismissed_by_person boolean not null default false;
-- Until now watching to the end set both marks in one statement, at one instant. A dismissal at any
-- other time counts as the person's: where it cannot be told, their choice wins.
update public.knowledge_guide_progress set dismissed_by_person = true
where dismissed_at is not null and dismissed_at is distinct from completed_at;

alter table public.knowledge_places add column version integer not null default 0 check (version >= 0);
update public.knowledge_places k set version = v.version
from public.knowledge_videos v where v.place = k.place;

alter table public.knowledge_videos
  add column id integer generated always as identity,
  add column position integer not null default 1 check (position >= 1),
  add column title_uk text check (char_length(title_uk) between 1 and 120),
  add column title_en text check (char_length(title_en) between 1 and 120);
alter table public.knowledge_videos drop constraint knowledge_videos_pkey;
alter table public.knowledge_videos add primary key (id);
create index knowledge_videos_place_position_idx on public.knowledge_videos (place, position, id);
create unique index knowledge_videos_place_youtube_key on public.knowledge_videos (place, youtube_id)
  where youtube_id is not null;

create table public.knowledge_video_progress (
  user_id uuid not null references auth.users(id) on delete cascade,
  video_id integer not null references public.knowledge_videos(id) on delete cascade,
  video_version integer not null check (video_version >= 1),
  completed_at timestamptz not null default now(),
  primary key (user_id, video_id)
);
create index knowledge_video_progress_video_idx on public.knowledge_video_progress (video_id);
alter table public.knowledge_video_progress enable row level security;
revoke all on table public.knowledge_video_progress from public, anon, authenticated;
grant select on table public.knowledge_video_progress to authenticated;
create policy knowledge_video_progress_own on public.knowledge_video_progress
  for select to authenticated using (user_id = (select auth.uid()));

-- Whoever watched a place's one video has watched it.
insert into public.knowledge_video_progress (user_id, video_id, video_version, completed_at)
select g.user_id, v.id, v.version, g.completed_at
from public.knowledge_guide_progress g
join public.knowledge_videos v on v.place = g.place and v.version = g.video_version
where g.completed_at is not null and v.youtube_id is not null;

-- The videos people can open, with whether this person watched each to the end.
create function private.knowledge_videos_for(p_user uuid)
returns table(id integer, place text, youtube_id text, duration_seconds integer, version integer,
  title_uk text, title_en text, sort integer, watched boolean)
language sql stable security definer set search_path = '' as $$
  select v.id, v.place, v.youtube_id, v.duration_seconds, v.version, v.title_uk, v.title_en, v.position,
    exists (select 1 from public.knowledge_video_progress w
      where w.user_id = p_user and w.video_id = v.id and w.video_version = v.version)
  from public.knowledge_videos v
  where v.youtube_id is not null
$$;
revoke all on function private.knowledge_videos_for(uuid) from public, anon, authenticated;

-- One video per place: the first unwatched, or the first. `version` is the place's, as before;
-- the fields after it are new, and the released web does not read them.
create or replace function public.knowledge_guide_state()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'enabled', coalesce((select p.knowledge_guides_enabled from public.profiles p where p.id = v_user), true),
    'videos', coalesce((select jsonb_agg(jsonb_build_object('place', v.place, 'youtube_id', v.youtube_id,
        'duration_seconds', v.duration_seconds, 'version', k.version, 'id', v.id, 'video_version', v.version,
        'title_uk', v.title_uk, 'title_en', v.title_en, 'total', v.total) order by v.place)
      from (select distinct on (f.place) f.*, count(*) over (partition by f.place) as total
        from private.knowledge_videos_for(v_user) f
        order by f.place, f.watched, f.sort, f.id) v
      join public.knowledge_places k on k.place = v.place), '[]'::jsonb),
    -- A row the place has moved past says nothing, except a person's own «don't show»: that is read
    -- at the current version, with nothing opened yet.
    'progress', coalesce((select jsonb_agg(jsonb_build_object('place', g.place,
        'video_version', case when d.kept then k.version else g.video_version end,
        'opened', g.opened_at is not null and not d.kept,
        'completed', g.completed_at is not null and not d.kept,
        'dismissed', g.dismissed_at is not null) order by g.place)
      from public.knowledge_guide_progress g
      join public.knowledge_places k on k.place = g.place
      cross join lateral (select g.dismissed_by_person and g.video_version < k.version as kept) d
      where g.user_id = v_user), '[]'::jsonb));
end;
$$;
revoke all on function public.knowledge_guide_state() from public, anon;
grant execute on function public.knowledge_guide_state() to authenticated;

-- Every video in the order of its place: what the atlas draws. Asked for when the atlas opens.
create function public.knowledge_guide_list()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'place', v.place, 'youtube_id', v.youtube_id,
      'duration_seconds', v.duration_seconds, 'version', v.version, 'title_uk', v.title_uk,
      'title_en', v.title_en, 'watched', v.watched) order by v.place, v.sort, v.id)
    from private.knowledge_videos_for(v_user) v), '[]'::jsonb);
end;
$$;
revoke all on function public.knowledge_guide_list() from public, anon;
grant execute on function public.knowledge_guide_list() to authenticated;

-- A person's row for a place at its current version, made or started over when the version moved.
create function private.knowledge_place_row(p_user uuid, p_place text, p_version integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.knowledge_guide_progress as g (user_id, place, video_version)
  values (p_user, p_place, p_version)
  on conflict (user_id, place) do update set
    video_version = excluded.video_version, opened_at = null, completed_at = null,
    dismissed_at = case when g.dismissed_by_person then g.dismissed_at end
  where g.video_version < excluded.video_version;
end;
$$;
revoke all on function private.knowledge_place_row(uuid, text, integer) from public, anon, authenticated;

-- One video watched to the end. The place counts as watched, and its pin goes, with the last one.
create function private.knowledge_watch(p_user uuid, p_video integer, p_version integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_place text;
  v_place_version integer;
begin
  select v.place, k.version into v_place, v_place_version
  from public.knowledge_videos v join public.knowledge_places k on k.place = v.place
  where v.id = p_video and v.version = p_version and v.youtube_id is not null;
  if v_place is null then
    return false;
  end if;
  insert into public.knowledge_video_progress as w (user_id, video_id, video_version)
  values (p_user, p_video, p_version)
  on conflict (user_id, video_id) do update set video_version = excluded.video_version, completed_at = now()
  where w.video_version < excluded.video_version;
  perform private.knowledge_place_row(p_user, v_place, v_place_version);
  update public.knowledge_guide_progress g set
    opened_at = coalesce(g.opened_at, now()),
    completed_at = case when d.done then coalesce(g.completed_at, now()) else g.completed_at end,
    dismissed_at = case when d.done then coalesce(g.dismissed_at, now()) else g.dismissed_at end
  from (select bool_and(f.watched) as done from private.knowledge_videos_for(p_user) f where f.place = v_place) d
  where g.user_id = p_user and g.place = v_place and g.video_version = v_place_version;
  return true;
end;
$$;
revoke all on function private.knowledge_watch(uuid, integer, integer) from public, anon, authenticated;

create function private.knowledge_place_progress(p_user uuid, p_place text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('place', g.place, 'video_version', g.video_version,
    'opened', g.opened_at is not null, 'completed', g.completed_at is not null,
    'dismissed', g.dismissed_at is not null)
  from public.knowledge_guide_progress g where g.user_id = p_user and g.place = p_place
$$;
revoke all on function private.knowledge_place_progress(uuid, text) from public, anon, authenticated;

-- Marks on a place. 'completed' comes only from the web released before this list: the video it
-- showed is the one knowledge_guide_state() gave it, the first unwatched.
create or replace function public.knowledge_guide_mark(p_place text, p_version integer, p_event text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_current integer;
  v_video record;
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_place is null or p_version is null or p_version < 1 or p_event is null
     or p_event not in ('opened', 'completed', 'dismissed', 'restored') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select f.id, f.version into v_video from private.knowledge_videos_for(v_user) f
  where f.place = p_place order by f.watched, f.sort, f.id limit 1;
  select k.version into v_current from public.knowledge_places k where k.place = p_place;
  if v_video.id is null or p_version <> v_current then
    return null;
  end if;
  perform private.knowledge_place_row(v_user, p_place, p_version);
  if p_event = 'completed' then
    perform private.knowledge_watch(v_user, v_video.id, v_video.version);
  else
    update public.knowledge_guide_progress g set
      opened_at = case when p_event = 'opened' then coalesce(g.opened_at, now()) else g.opened_at end,
      dismissed_at = case
        when p_event = 'dismissed' then coalesce(g.dismissed_at, now())
        when p_event = 'restored' then null
        else g.dismissed_at end,
      dismissed_by_person = case
        when p_event = 'dismissed' then true
        when p_event = 'restored' then false
        else g.dismissed_by_person end
    where g.user_id = v_user and g.place = p_place;
  end if;
  return private.knowledge_place_progress(v_user, p_place);
end;
$$;
revoke all on function public.knowledge_guide_mark(text, integer, text) from public, anon;
grant execute on function public.knowledge_guide_mark(text, integer, text) to authenticated;

-- The person's fresh state (the place may offer its next video now), or null when the video is gone
-- or was replaced meanwhile.
create function public.knowledge_video_watched(p_video integer, p_version integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_video is null or p_version is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if not private.knowledge_watch(v_user, p_video, p_version) then
    return null;
  end if;
  return public.knowledge_guide_state();
end;
$$;
revoke all on function public.knowledge_video_watched(integer, integer) from public, anon;
grant execute on function public.knowledge_video_watched(integer, integer) to authenticated;

-- The administrator ------------------------------------------------------------------------------

-- A video left the place (removed, or its id taken away). Whoever has now watched everything that
-- remains has finished the place, as if they had watched the last one just now.
create function private.knowledge_place_settle(p_place text)
returns void language sql security definer set search_path = '' as $$
  update public.knowledge_guide_progress g set
    video_version = k.version,
    opened_at = coalesce(g.opened_at, now()),
    completed_at = now(),
    dismissed_at = coalesce(case when g.video_version = k.version or g.dismissed_by_person
      then g.dismissed_at end, now())
  from public.knowledge_places k
  where k.place = p_place and g.place = p_place
    and (g.video_version < k.version or g.completed_at is null)
    and exists (select 1 from private.knowledge_videos_for(g.user_id) f where f.place = p_place)
    and not exists (select 1 from private.knowledge_videos_for(g.user_id) f
      where f.place = p_place and not f.watched);
$$;
revoke all on function private.knowledge_place_settle(text) from public, anon, authenticated;

-- Adds a video to the end of its place (p_id null) or changes one. The place row is the lock, so
-- two saves cannot take the same position.
create function private.save_knowledge_video(p_id integer, p_place text, p_youtube_id text,
  p_duration_seconds integer, p_title_uk text, p_title_en text)
returns public.knowledge_videos language plpgsql security definer set search_path = '' as $$
declare
  v_old public.knowledge_videos%rowtype;
  v_row public.knowledge_videos%rowtype;
begin
  if (p_youtube_id is null) <> (p_duration_seconds is null)
     or p_youtube_id !~ '^[A-Za-z0-9_-]{11}$'
     or p_duration_seconds not between 1 and 900
     or char_length(p_title_uk) not between 1 and 120
     or char_length(p_title_en) not between 1 and 120 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform 1 from public.knowledge_places k where k.place = p_place for update;
  if not found then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if exists (select 1 from public.knowledge_videos v
    where v.place = p_place and v.youtube_id = p_youtube_id and v.id is distinct from p_id) then
    raise exception 'KNOWLEDGE_VIDEO_REPEATED' using errcode = '22023';
  end if;
  if p_id is null then
    if (select count(*) from public.knowledge_videos v where v.place = p_place) >= 60 then
      raise exception 'KNOWLEDGE_PLACE_FULL' using errcode = '22023';
    end if;
    insert into public.knowledge_videos (place, youtube_id, duration_seconds, title_uk, title_en, position, updated_by)
    values (p_place, p_youtube_id, p_duration_seconds, p_title_uk, p_title_en,
      (select coalesce(max(v.position), 0) + 1 from public.knowledge_videos v where v.place = p_place), auth.uid())
    returning * into v_row;
  else
    select * into v_old from public.knowledge_videos v where v.id = p_id and v.place = p_place for update;
    if not found then
      raise exception 'KNOWLEDGE_VIDEO_GONE' using errcode = '22023';
    end if;
    update public.knowledge_videos v set
      youtube_id = p_youtube_id, duration_seconds = p_duration_seconds, title_uk = p_title_uk, title_en = p_title_en,
      version = case when v.youtube_id is distinct from p_youtube_id then v.version + 1 else v.version end,
      updated_at = now(), updated_by = auth.uid()
    where v.id = p_id
    returning * into v_row;
  end if;
  if p_youtube_id is not null and p_youtube_id is distinct from v_old.youtube_id then
    update public.knowledge_places k set version = k.version + 1 where k.place = p_place;
  elsif p_youtube_id is null and v_old.youtube_id is not null then
    perform private.knowledge_place_settle(p_place);
  end if;
  return v_row;
end;
$$;
revoke all on function private.save_knowledge_video(integer, text, text, integer, text, text)
  from public, anon, authenticated;

-- The released admin page: one row per place, its first video.
create or replace function public.admin_set_knowledge_video(p_place text, p_youtube_id text, p_duration_seconds integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_first public.knowledge_videos%rowtype;
  v_row public.knowledge_videos%rowtype;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  select * into v_first from public.knowledge_videos v where v.place = p_place
  order by (v.youtube_id is null), v.position, v.id limit 1;
  v_row := private.save_knowledge_video(v_first.id, p_place, p_youtube_id, p_duration_seconds,
    v_first.title_uk, v_first.title_en);
  return jsonb_build_object('place', v_row.place, 'youtube_id', v_row.youtube_id,
    'duration_seconds', v_row.duration_seconds,
    'version', (select greatest(k.version, 1) from public.knowledge_places k where k.place = p_place));
end;
$$;
revoke all on function public.admin_set_knowledge_video(text, text, integer) from public, anon;
grant execute on function public.admin_set_knowledge_video(text, text, integer) to authenticated;

create or replace function public.admin_list_knowledge_videos()
returns table(place text, youtube_id text, duration_seconds integer, version integer,
  updated_at timestamptz, updated_by_email text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  return query
  select k.place, v.youtube_id, v.duration_seconds, greatest(k.version, 1), v.updated_at, u.email::text
  from public.knowledge_places k
  left join lateral (select f.* from public.knowledge_videos f where f.place = k.place
    order by (f.youtube_id is null), f.position, f.id limit 1) v on true
  left join auth.users u on u.id = v.updated_by
  order by k.place;
end;
$$;
revoke all on function public.admin_list_knowledge_videos() from public, anon;
grant execute on function public.admin_list_knowledge_videos() to authenticated;

create function public.admin_list_knowledge_place_videos()
returns table(id integer, place text, youtube_id text, duration_seconds integer, title_uk text, title_en text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  return query
  select v.id, v.place, v.youtube_id, v.duration_seconds, v.title_uk, v.title_en
  from public.knowledge_videos v
  order by v.place, v.position, v.id;
end;
$$;
revoke all on function public.admin_list_knowledge_place_videos() from public, anon;
grant execute on function public.admin_list_knowledge_place_videos() to authenticated;

-- An empty title is no title: people see the place's name.
create function public.admin_save_knowledge_place_video(p_id integer, p_place text, p_youtube_id text,
  p_duration_seconds integer, p_title_uk text, p_title_en text)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_row public.knowledge_videos%rowtype;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  v_row := private.save_knowledge_video(p_id, p_place, p_youtube_id, p_duration_seconds,
    nullif(btrim(p_title_uk), ''), nullif(btrim(p_title_en), ''));
  return v_row.id;
end;
$$;
revoke all on function public.admin_save_knowledge_place_video(integer, text, text, integer, text, text)
  from public, anon;
grant execute on function public.admin_save_knowledge_place_video(integer, text, text, integer, text, text)
  to authenticated;

-- People's marks on the video go with it; their marks on the place stay.
create function public.admin_remove_knowledge_place_video(p_id integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_place text;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  delete from public.knowledge_videos v where v.id = p_id returning v.place into v_place;
  if v_place is null then
    return false;
  end if;
  perform private.knowledge_place_settle(v_place);
  return true;
end;
$$;
revoke all on function public.admin_remove_knowledge_place_video(integer) from public, anon;
grant execute on function public.admin_remove_knowledge_place_video(integer) to authenticated;

-- The whole new order of a place. A list that is not exactly the place's videos (one was added or
-- removed meanwhile) is refused, and nothing moves.
create function public.admin_order_knowledge_place_videos(p_place text, p_ids integer[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  perform 1 from public.knowledge_places k where k.place = p_place for update;
  if p_ids is null or (select array_agg(v.id order by v.id) from public.knowledge_videos v where v.place = p_place)
     is distinct from (select array_agg(o.id order by o.id) from unnest(p_ids) as o(id)) then
    raise exception 'KNOWLEDGE_ORDER_STALE' using errcode = '22023';
  end if;
  update public.knowledge_videos v set position = o.ordinality
  from unnest(p_ids) with ordinality as o(id, ordinality)
  where v.id = o.id and v.position <> o.ordinality;
end;
$$;
revoke all on function public.admin_order_knowledge_place_videos(text, integer[]) from public, anon;
grant execute on function public.admin_order_knowledge_place_videos(text, integer[]) to authenticated;

commit;
