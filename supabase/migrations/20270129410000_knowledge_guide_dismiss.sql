-- Feature 094, follow-up: "Don't show again" on one sign. A person hides exactly this sign for
-- themselves; the sign comes back through the 'restored' event (e.g. from the Knowledge Hive).
--
-- * knowledge_guide_progress.dismissed_at: when the person hid the sign for the current video version.
-- * knowledge_guide_mark(): also accepts 'dismissed' (needs no 'opened') and 'restored' (clears
--   dismissed_at). 'completed' sets opened, completed and dismissed. A newer video version resets all.
-- * knowledge_guide_state().progress[] and mark's return: {place, video_version, opened, completed, dismissed}.
-- create or replace keeps the existing grants; they are repeated below anyway.

begin;
set local lock_timeout = '1950ms';

alter table public.knowledge_guide_progress add column dismissed_at timestamptz;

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
        'duration_seconds', v.duration_seconds, 'version', v.version) order by v.place)
      from public.knowledge_videos v where v.youtube_id is not null), '[]'::jsonb),
    'progress', coalesce((select jsonb_agg(jsonb_build_object('place', g.place, 'video_version', g.video_version,
        'opened', g.opened_at is not null, 'completed', g.completed_at is not null,
        'dismissed', g.dismissed_at is not null) order by g.place)
      from public.knowledge_guide_progress g where g.user_id = v_user), '[]'::jsonb));
end;
$$;
revoke all on function public.knowledge_guide_state() from public, anon;
grant execute on function public.knowledge_guide_state() to authenticated;

create or replace function public.knowledge_guide_mark(p_place text, p_version integer, p_event text)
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
     or p_event not in ('opened', 'completed', 'dismissed', 'restored') then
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
    completed_at = case when p_version > v_row.video_version then null else g.completed_at end,
    dismissed_at = case when p_version > v_row.video_version then null else g.dismissed_at end
  where g.user_id = v_user and g.place = p_place;
  update public.knowledge_guide_progress g set
    opened_at = case when p_event in ('opened', 'completed') then coalesce(g.opened_at, now()) else g.opened_at end,
    completed_at = case when p_event = 'completed' then coalesce(g.completed_at, now()) else g.completed_at end,
    dismissed_at = case
      when p_event in ('dismissed', 'completed') then coalesce(g.dismissed_at, now())
      when p_event = 'restored' then null
      else g.dismissed_at end
  where g.user_id = v_user and g.place = p_place
  returning * into v_row;
  return jsonb_build_object('place', v_row.place, 'video_version', v_row.video_version,
    'opened', v_row.opened_at is not null, 'completed', v_row.completed_at is not null,
    'dismissed', v_row.dismissed_at is not null);
end;
$$;
revoke all on function public.knowledge_guide_mark(text, integer, text) from public, anon;
grant execute on function public.knowledge_guide_mark(text, integer, text) to authenticated;

commit;
