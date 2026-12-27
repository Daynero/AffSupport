-- 094: чарунки for a video of the atlas watched from start to end, once per video and person.
--
-- * private.knowledge_video_views: what a person has played of one YouTube clip, one bit a second.
--   Playing twice, two tabs and a repeated request set the same bits, days add up, and a jump
--   forward leaves zeros. It is kept by clip, so the same one in two places is watched once and a
--   new file starts empty.
-- * private.knowledge_video_rewards: who was paid for which video. One row a video and one a clip:
--   neither a new file in the same video nor the same clip elsewhere pays again. The row outlives
--   the video.
-- * The bonus goes to the wallet that is already there, private.ai_credit_bonuses: it does not end
--   with the day and is spent after the day's grant.
-- * Only a person who is shown чарунки (a paid space, or a space of an administrator) is promised
--   and paid; to anyone else the answers have no word of it. What they watched stays, and is paid
--   when they open the atlas with a tariff.
-- * The size and the switch are private.ai_settings.knowledge_reward_cells / _enabled.

set local lock_timeout = '950ms';

alter table private.ai_settings
  add column if not exists knowledge_reward_enabled boolean not null default true,
  add column if not exists knowledge_reward_cells integer not null default 20
    check (knowledge_reward_cells between 1 and 1000);

create table if not exists private.knowledge_video_views (
  user_id uuid not null references auth.users (id) on delete cascade,
  youtube_id text not null,
  started_at timestamptz not null default now(),
  -- As long as the longest video the atlas takes.
  seen bit(900) not null default repeat('0', 900)::bit(900),
  reached_end boolean not null default false,
  finished_at timestamptz,
  primary key (user_id, youtube_id)
);
alter table private.knowledge_video_views enable row level security;
alter table private.knowledge_video_views force row level security;
revoke all on table private.knowledge_video_views from public, anon, authenticated;

create table if not exists private.knowledge_video_rewards (
  user_id uuid not null references auth.users (id) on delete cascade,
  -- No foreign key: a removed video was still paid for.
  video_id integer not null,
  youtube_id text not null,
  cells integer not null check (cells > 0),
  created_at timestamptz not null default now(),
  primary key (user_id, video_id),
  unique (user_id, youtube_id)
);
alter table private.knowledge_video_rewards enable row level security;
alter table private.knowledge_video_rewards force row level security;
revoke all on table private.knowledge_video_rewards from public, anon, authenticated;

-- What a finished video pays this person now; null when there is nothing to promise. The people
-- are those the web shows чарунки to (hasPurchasedSpace): the two must agree.
create or replace function private.knowledge_reward_cells(p_user uuid)
returns integer language sql stable security definer set search_path = '' as $$
  select s.knowledge_reward_cells from private.ai_settings s
  where s.id and s.knowledge_reward_enabled and (
    exists (select 1 from public.admin_users a where a.user_id = p_user)
    or exists (select 1 from public.space_tariffs t
      where t.owner_id = p_user and t.team_id is null and t.revoked_at is null
        and t.ends_on >= private.kyiv_today())
    or exists (select 1
      from public.team_members m
      join public.teams team on team.id = m.team_id and team.status = 'active'
      where m.user_id = p_user and m.status = 'active' and (
        exists (select 1 from public.admin_users a where a.user_id = team.owner_id)
        or exists (select 1 from private.team_current_tariff(team.id, private.tariff_now()) t
          where (t.revoked_at is null or t.revoked_at > private.tariff_now())
            and private.tariff_now() < private.kyiv_day_end(t.ends_on + 3)))));
$$;
revoke all on function private.knowledge_reward_cells(uuid) from public, anon, authenticated;

-- Pays for every published video the person has finished and was not paid for; returns the cells
-- given. Whoever spends or gives this person's чарунки takes the same lock.
create or replace function private.knowledge_reward_settle(p_user uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_cells integer := private.knowledge_reward_cells(p_user);
  v_video record;
  v_given integer := 0;
begin
  if v_cells is null then
    return 0;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ai_credits:' || p_user::text, 0));
  for v_video in
    select v.id, v.youtube_id
    from private.knowledge_video_views w
    join public.knowledge_videos v on v.youtube_id = w.youtube_id
    where w.user_id = p_user and w.finished_at is not null
    order by v.id
  loop
    insert into private.knowledge_video_rewards (user_id, video_id, youtube_id, cells)
    values (p_user, v_video.id, v_video.youtube_id, v_cells)
    on conflict do nothing;
    if found then
      insert into private.ai_credit_bonuses (user_id, amount, note)
      values (p_user, v_cells, 'atlas video ' || v_video.id);
      v_given := v_given + v_cells;
    end if;
  end loop;
  return v_given;
end;
$$;
revoke all on function private.knowledge_reward_settle(uuid) from public, anon, authenticated;

-- The part of an answer that speaks of чарунки: null for a person who is promised none.
create or replace function private.knowledge_reward_json(p_user uuid, p_given integer)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'cells', c.cells,
    'given', p_given,
    'paid', coalesce((select jsonb_agg(v.id order by v.id)
      from public.knowledge_videos v
      where v.youtube_id is not null and exists (select 1 from private.knowledge_video_rewards r
        where r.user_id = p_user and (r.video_id = v.id or r.youtube_id = v.youtube_id))), '[]'::jsonb),
    'credits', case when p_given > 0 then private.ai_credits_snapshot(p_user) end)
  from (select private.knowledge_reward_cells(p_user) as cells) c
  where c.cells is not null;
$$;
revoke all on function private.knowledge_reward_json(uuid, integer) from public, anon, authenticated;

-- Nine tenths of a video, in seconds: what has to be played of it.
create or replace function private.knowledge_video_needs(p_duration integer)
returns integer language sql immutable set search_path = '' as $$
  select ceil(p_duration * 0.9)::integer;
$$;
revoke all on function private.knowledge_video_needs(integer) from public, anon, authenticated;

-- Opening the atlas: its videos, how much of each is left to play, which are counted as played
-- from start to end, and the чарунки. What was watched before the tariff is paid here, and what
-- was played in full before its time was up is finished here: the time has come since.
create or replace function public.knowledge_atlas_open()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_video record;
  v_given integer;
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  -- The same lock as below: a piece that is being written now must not undo «finished».
  perform pg_advisory_xact_lock(hashtextextended('ai_credits:' || v_user::text, 0));
  for v_video in
    select v.id, v.version, v.youtube_id
    from private.knowledge_video_views w
    join public.knowledge_videos v on v.youtube_id = w.youtube_id
    where w.user_id = v_user and w.finished_at is null and w.reached_end
      and bit_count(w.seen) >= private.knowledge_video_needs(v.duration_seconds)
      and clock_timestamp() - w.started_at >= make_interval(secs => v.duration_seconds / 2.0)
    order by v.id
  loop
    update private.knowledge_video_views w set finished_at = now()
    where w.user_id = v_user and w.youtube_id = v_video.youtube_id;
    perform private.knowledge_watch(v_user, v_video.id, v_video.version);
  end loop;
  v_given := private.knowledge_reward_settle(v_user);
  return jsonb_build_object(
    'videos', public.knowledge_guide_list(),
    'left', coalesce((select jsonb_object_agg(v.id,
        greatest(0, private.knowledge_video_needs(v.duration_seconds) - bit_count(w.seen)))
      from private.knowledge_video_views w
      join public.knowledge_videos v on v.youtube_id = w.youtube_id
      where w.user_id = v_user and w.finished_at is null), '{}'::jsonb),
    'counted', coalesce((select jsonb_agg(v.id order by v.id)
      from private.knowledge_video_views w
      join public.knowledge_videos v on v.youtube_id = w.youtube_id
      where w.user_id = v_user and w.finished_at is not null), '[]'::jsonb),
    'reward', private.knowledge_reward_json(v_user, v_given));
end;
$$;
revoke all on function public.knowledge_atlas_open() from public, anon;
grant execute on function public.knowledge_atlas_open() to authenticated;

-- A piece of a video was played: p_spans is from, to, from, to… in whole seconds. The first call
-- starts the clock. The one that makes the video watched marks it and pays in this transaction.
-- Null: this is not the video the atlas has now.
create or replace function public.knowledge_video_played(p_video integer, p_version integer, p_spans integer[], p_ended boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_video public.knowledge_videos%rowtype;
  v_view private.knowledge_video_views%rowtype;
  v_from integer;
  v_to integer;
  v_left integer;
  v_wait integer;
  v_given integer;
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_video is null or p_version is null or p_spans is null or p_ended is null
     or cardinality(p_spans) % 2 <> 0 or cardinality(p_spans) > 400
     or array_position(p_spans, null) is not null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select * into v_video from public.knowledge_videos v
  where v.id = p_video and v.version = p_version and v.youtube_id is not null;
  if v_video.id is null then
    return null;
  end if;
  -- One at a time for a person: two tabs that finish together pay once.
  perform pg_advisory_xact_lock(hashtextextended('ai_credits:' || v_user::text, 0));
  insert into private.knowledge_video_views (user_id, youtube_id) values (v_user, v_video.youtube_id)
  on conflict do nothing;
  select * into v_view from private.knowledge_video_views w
  where w.user_id = v_user and w.youtube_id = v_video.youtube_id;
  for i in 1 .. cardinality(p_spans) / 2 loop
    v_from := greatest(p_spans[array_lower(p_spans, 1) + 2 * i - 2], 0);
    v_to := least(p_spans[array_lower(p_spans, 1) + 2 * i - 1], v_video.duration_seconds);
    if v_to > v_from then
      v_view.seen := overlay(v_view.seen placing repeat('1', v_to - v_from)::varbit from v_from + 1);
    end if;
  end loop;
  v_view.reached_end := v_view.reached_end or p_ended;
  v_left := greatest(0, private.knowledge_video_needs(v_video.duration_seconds) - bit_count(v_view.seen));
  -- Twice the speed is the fastest a video is played.
  v_wait := greatest(0, ceil(v_video.duration_seconds / 2.0
    - extract(epoch from clock_timestamp() - v_view.started_at)))::integer;
  if v_view.finished_at is null and v_view.reached_end and v_left = 0 and v_wait = 0 then
    v_view.finished_at := now();
  end if;
  update private.knowledge_video_views w
  set seen = v_view.seen, reached_end = v_view.reached_end, finished_at = v_view.finished_at
  where w.user_id = v_user and w.youtube_id = v_video.youtube_id;
  -- The same clip finished in another place is marked here when it is played to its end here.
  if v_view.finished_at is not null and (p_ended or v_view.finished_at = now()) then
    perform private.knowledge_watch(v_user, p_video, p_version);
  end if;
  -- A statement of its own: the balance below is read as it is after the payment.
  v_given := private.knowledge_reward_settle(v_user);
  return jsonb_build_object(
    'left', case when v_view.finished_at is null then v_left else 0 end,
    -- The wait is said only when it is the one thing missing.
    'wait', case when v_view.finished_at is null and v_view.reached_end and v_left = 0 then v_wait else 0 end,
    'watched', exists (select 1 from public.knowledge_video_progress g
      where g.user_id = v_user and g.video_id = p_video and g.video_version >= p_version),
    'counted', v_view.finished_at is not null,
    'reward', private.knowledge_reward_json(v_user, v_given),
    'state', case when v_view.finished_at is not null then public.knowledge_guide_state() end);
end;
$$;
revoke all on function public.knowledge_video_played(integer, integer, integer[], boolean) from public, anon;
grant execute on function public.knowledge_video_played(integer, integer, integer[], boolean) to authenticated;
