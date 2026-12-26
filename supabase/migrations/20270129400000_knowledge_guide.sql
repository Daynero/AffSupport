-- Feature 094 «Video hints and the Knowledge Hive»: one short video per place in the product, and
-- what each person has opened or finished.
--
-- * knowledge_places: the closed list of places (spec/PLACES.md, 24 ids). A reference table rather
--   than a check, so a new place is one insert in one migration; both tables below hold a foreign key.
-- * knowledge_videos: one row per place; youtube_id null = the place has no video yet. Changing the
--   id raises `version`, which resets everyone's marks for that place. People read only rows with a
--   video; nobody writes directly, the admin RPC does.
-- * knowledge_guide_progress: a person's own rows; written only through knowledge_guide_mark().
-- * profiles.knowledge_guides_enabled: the person switched the hints off or on.
-- * RPC: knowledge_guide_state() (one read per session), knowledge_guide_mark(), set_knowledge_guides_enabled(),
--   admin_set_knowledge_video(), admin_list_knowledge_videos().
-- No rows are seeded except the places: videos are added through the admin card.

begin;
set local lock_timeout = '950ms';

create table public.knowledge_places (
  place text primary key check (place ~ '^[a-z][a-z0-9-]{1,47}$')
);
alter table public.knowledge_places enable row level security;
revoke all on table public.knowledge_places from public, anon, authenticated;

insert into public.knowledge_places (place) values
  ('space'), ('space-find'), ('explorer'), ('explorer-actions'), ('explorer-trash'), ('tasks'),
  ('launches'), ('launch-editor'), ('launch-names'), ('quick-launch'), ('catalogs'), ('catalog-sheet'),
  ('catalog-images'), ('catalog-swap'), ('studio'), ('studio-inserts'), ('studio-reinsert'),
  ('studio-export'), ('accounts'), ('members'), ('settings'), ('transcription'), ('compressor'),
  ('stitcher');

create table public.knowledge_videos (
  place text primary key references public.knowledge_places(place),
  youtube_id text check (youtube_id ~ '^[A-Za-z0-9_-]{11}$'),
  duration_seconds integer check (duration_seconds between 1 and 900),
  version integer not null default 1 check (version >= 1),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  check ((youtube_id is null) = (duration_seconds is null))
);
alter table public.knowledge_videos enable row level security;
revoke all on table public.knowledge_videos from public, anon, authenticated;
grant select on table public.knowledge_videos to authenticated;
create policy knowledge_videos_read on public.knowledge_videos
  for select to authenticated using (youtube_id is not null);

create table public.knowledge_guide_progress (
  user_id uuid not null references auth.users(id) on delete cascade,
  place text not null references public.knowledge_places(place),
  video_version integer not null check (video_version >= 1),
  opened_at timestamptz,
  completed_at timestamptz,
  primary key (user_id, place)
);
alter table public.knowledge_guide_progress enable row level security;
revoke all on table public.knowledge_guide_progress from public, anon, authenticated;
grant select on table public.knowledge_guide_progress to authenticated;
create policy knowledge_guide_progress_own on public.knowledge_guide_progress
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.profiles add column knowledge_guides_enabled boolean not null default true;

-- { enabled, videos: [{place, youtube_id, duration_seconds, version}],
--   progress: [{place, video_version, opened, completed}] }
create function public.knowledge_guide_state()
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
        'duration_seconds', v.duration_seconds, 'version', v.version) order by v.place)
      from public.knowledge_videos v where v.youtube_id is not null), '[]'::jsonb),
    'progress', coalesce((select jsonb_agg(jsonb_build_object('place', g.place, 'video_version', g.video_version,
        'opened', g.opened_at is not null, 'completed', g.completed_at is not null) order by g.place)
      from public.knowledge_guide_progress g where g.user_id = v_user), '[]'::jsonb));
end;
$$;
revoke all on function public.knowledge_guide_state() from public, anon;
grant execute on function public.knowledge_guide_state() to authenticated;

-- A newer version than the stored one resets the marks first; an older one than the stored or the
-- current video version does nothing. 'completed' also sets 'opened'.
-- Returns the person's row for the place as {place, video_version, opened, completed}, or null.
create function public.knowledge_guide_mark(p_place text, p_version integer, p_event text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_current integer;
  v_row public.knowledge_guide_progress%rowtype;
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_place is null or p_version is null or p_version < 1 or p_event is null
     or p_event not in ('opened', 'completed') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select v.version into v_current from public.knowledge_videos v
  where v.place = p_place and v.youtube_id is not null;
  if v_current is null or p_version <> v_current then
    return null;
  end if;
  insert into public.knowledge_guide_progress as g (user_id, place, video_version)
  values (v_user, p_place, p_version)
  on conflict (user_id, place) do nothing;
  select * into v_row from public.knowledge_guide_progress g
  where g.user_id = v_user and g.place = p_place for update;
  if p_version < v_row.video_version then
    return null;
  end if;
  update public.knowledge_guide_progress g set
    video_version = p_version,
    opened_at = case when p_version > v_row.video_version then null else g.opened_at end,
    completed_at = case when p_version > v_row.video_version then null else g.completed_at end
  where g.user_id = v_user and g.place = p_place;
  update public.knowledge_guide_progress g set
    opened_at = coalesce(g.opened_at, now()),
    completed_at = case when p_event = 'completed' then coalesce(g.completed_at, now()) else g.completed_at end
  where g.user_id = v_user and g.place = p_place
  returning * into v_row;
  return jsonb_build_object('place', v_row.place, 'video_version', v_row.video_version,
    'opened', v_row.opened_at is not null, 'completed', v_row.completed_at is not null);
end;
$$;
revoke all on function public.knowledge_guide_mark(text, integer, text) from public, anon;
grant execute on function public.knowledge_guide_mark(text, integer, text) to authenticated;

create function public.set_knowledge_guides_enabled(p_enabled boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_enabled is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update public.profiles set knowledge_guides_enabled = p_enabled where id = auth.uid();
  return p_enabled;
end;
$$;
revoke all on function public.set_knowledge_guides_enabled(boolean) from public, anon;
grant execute on function public.set_knowledge_guides_enabled(boolean) to authenticated;

-- A different id raises the version; the same id with another duration keeps it; null id = no video.
create function public.admin_set_knowledge_video(p_place text, p_youtube_id text, p_duration_seconds integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_row public.knowledge_videos%rowtype;
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  if p_place is null or not exists (select 1 from public.knowledge_places k where k.place = p_place)
     or (p_youtube_id is null) <> (p_duration_seconds is null)
     or (p_youtube_id is not null and p_youtube_id !~ '^[A-Za-z0-9_-]{11}$')
     or (p_duration_seconds is not null and p_duration_seconds not between 1 and 900) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  insert into public.knowledge_videos as v (place, youtube_id, duration_seconds, updated_by)
  values (p_place, p_youtube_id, p_duration_seconds, auth.uid())
  on conflict (place) do update set
    youtube_id = excluded.youtube_id,
    duration_seconds = excluded.duration_seconds,
    version = case when v.youtube_id is distinct from excluded.youtube_id then v.version + 1 else v.version end,
    updated_at = now(),
    updated_by = excluded.updated_by
  returning * into v_row;
  return jsonb_build_object('place', v_row.place, 'youtube_id', v_row.youtube_id,
    'duration_seconds', v_row.duration_seconds, 'version', v_row.version);
end;
$$;
revoke all on function public.admin_set_knowledge_video(text, text, integer) from public, anon;
grant execute on function public.admin_set_knowledge_video(text, text, integer) to authenticated;

-- Every place, with or without a video.
create function public.admin_list_knowledge_videos()
returns table(place text, youtube_id text, duration_seconds integer, version integer,
  updated_at timestamptz, updated_by_email text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  return query
  select k.place, v.youtube_id, v.duration_seconds, coalesce(v.version, 1), v.updated_at, u.email::text
  from public.knowledge_places k
  left join public.knowledge_videos v on v.place = k.place
  left join auth.users u on u.id = v.updated_by
  order by k.place;
end;
$$;
revoke all on function public.admin_list_knowledge_videos() from public, anon;
grant execute on function public.admin_list_knowledge_videos() to authenticated;

commit;
