-- A Launch's own choice of what closes its video («Зашити зображенням» / «Зашити відео») is accepted.
--
-- 086 let a Launch pick the end of its re-stitched videos (`catalog.restitchTail`), and drive-ops
-- freezes it into the settings its variations are made with (`endKind: 'video'`). Three places in
-- the database still knew only the space's own end:
--
-- 1. service_accept_launch_catalog_video_generation compares the settings drive-ops sends with the
--    member's effective ones and refuses any difference as SOURCE_CHANGED. A Launch that picked the
--    video in a space whose end is a picture (every space, until its owner changes it) differs in
--    exactly that key, so it never started: the page said «Джерела оновлено» on every press, and a
--    row of a batch failed at once.
-- 2. The same comparison would refuse the opposite choice — a picture in a space whose end is a
--    video — as soon as drive-ops stops passing the space's end off as the Launch's.
-- 3. validate_launch_defaults_row does not know `restitchTail`, so «Зберегти для офера» and «Як
--    загальні» refused every Launch with a video end as INVALID_INPUT.
--
-- Now `endKind` is compared with the Launch, not with the space: private.launch_video_end_allowed.
-- The digest is still computed over the settings sent, so the sets and digests of Launches made
-- before this are untouched.
--
-- 4. The end decides more than its own key: which pool counts as the end's own, and so whether
--    Soty's standard picture stands in (`builtin`, `automaticEndFrame`, `endEnabled`). Counted for
--    the space's video and then stripped of `endKind`, a picture end was left with neither: videos
--    without their end, silently. private.effective_restitch_defaults_json takes the end to count
--    for; the two-argument one asks for the member's own. drive-ops reads the settings for the
--    end chosen (service_restitch_settings_for_end), and the acceptance compares with the same.
-- 5. A variation's pictures were drawn by the space owner's settings, not by those its set froze:
--    service_draw_restitch_screens_for_settings. On an open page they were drawn by the member's own
--    end instead of the set's: draw_restitch_screens_for_end.
--
-- Order: this migration first, drive-ops and space-storage after it. A drive-ops built before the
-- fix still sends the space's video end for a Launch that says nothing; that is accepted as it was
-- until it is replaced.
-- Function bodies only: no table, column or row changes. Applying it twice changes nothing.
-- ROLLBACK.md names the reverse steps.
begin;

do $effective$
declare
  d text := pg_get_functiondef('private.effective_restitch_defaults_json(uuid,uuid)'::regprocedure);
begin
  if to_regprocedure('private.effective_restitch_defaults_json(uuid,uuid,text)') is null then
    d := private.restitch_patch_once(d,
      'effective_restitch_defaults_json(p_team uuid, p_actor uuid)',
      'effective_restitch_defaults_json(p_team uuid, p_actor uuid, p_end text)');
    d := private.restitch_patch_once(d,
      $a$  if base->>'operation' = 'unstitch' then$a$,
      $a$  -- The end chosen for this video, over the member's own; null keeps theirs.
  if p_end = 'image' then
    base := base - 'endKind';
  elsif p_end = 'video' and private.space_is_r2(p_team) then
    base := base || jsonb_build_object('endKind', 'video');
  end if;
  if base->>'operation' = 'unstitch' then$a$);
    execute d;
  end if;
end
$effective$;
revoke all on function private.effective_restitch_defaults_json(uuid, uuid, text)
  from public, anon, authenticated, service_role;

create or replace function private.effective_restitch_defaults_json(p_team uuid, p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  -- end_kind_086 and end_pool_videos_086 are in the three-argument function.
  return private.effective_restitch_defaults_json(p_team, p_actor, null);
end
$$;

create or replace function public.service_restitch_settings_for_end(p_team uuid, p_actor uuid, p_end text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if p_end is null or p_end not in ('image', 'video') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.require_space_actor(p_team, p_actor, 'process');
  return private.effective_restitch_defaults_json(p_team, p_actor, p_end);
end
$$;
revoke all on function public.service_restitch_settings_for_end(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.service_restitch_settings_for_end(uuid, uuid, text) to service_role;

-- Whose pool a member's re-stitching draws from: their own when they keep one, else null, the
-- space's — as effective_restitch_defaults_json counts it and draw_restitch_screens takes it.
create or replace function private.restitch_pool_user(p_team uuid, p_actor uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select preference.user_id
    from public.team_member_restitch_preferences as preference
    join public.teams as team on team.id = preference.team_id
   where preference.team_id = p_team and preference.user_id = p_actor
     and not preference.use_owner and team.owner_id <> p_actor
$$;
revoke all on function private.restitch_pool_user(uuid, uuid)
  from public, anon, authenticated, service_role;

-- What is drawn is what the variation's own set froze, from the pool those settings were counted
-- for: the space's pool may hold none of the pictures the member's own settings ask for.
create or replace function public.service_draw_restitch_screens_for_settings(
  p_team uuid, p_actor uuid, p_settings jsonb, p_exclude uuid[] default '{}'
)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.teams where id = p_team) then
    raise exception 'RESTITCH_INVALID' using errcode = '22023';
  end if;
  return private.draw_restitch_screens_for(
    p_team, private.restitch_pool_user(p_team, p_actor), p_settings, p_exclude);
end
$$;
revoke all on function public.service_draw_restitch_screens_for_settings(uuid, uuid, jsonb, uuid[])
  from public, anon, authenticated;
grant execute on function public.service_draw_restitch_screens_for_settings(uuid, uuid, jsonb, uuid[])
  to service_role;

-- The same for the page: draw_restitch_screens goes by the member's own end, so a set frozen with
-- a video end found no picture to draw where the member ends on one.
create or replace function public.draw_restitch_screens_for_end(
  p_team uuid, p_end text, p_exclude uuid[] default '{}'
)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'RESTITCH_FORBIDDEN' using errcode = '42501';
  end if;
  if p_end is null or p_end not in ('image', 'video') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  return private.draw_restitch_screens_for(p_team, private.restitch_pool_user(p_team, auth.uid()),
    private.effective_restitch_defaults_json(p_team, auth.uid(), p_end), p_exclude);
end
$$;
revoke all on function public.draw_restitch_screens_for_end(uuid, text, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.draw_restitch_screens_for_end(uuid, text, uuid[]) to authenticated;

-- Whether the end a Launch's variations are frozen with is the one the Launch asked for.
--   p_sent  settings.endKind as drive-ops froze it (absent = a picture)
--   p_space the member's effective endKind
--   p_tail  config.catalog.restitchTail (absent = a picture)
create or replace function private.launch_video_end_allowed(p_team uuid, p_sent jsonb, p_space jsonb, p_tail jsonb)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(case
    -- A picture: what a Drive space always makes, and never an answer to a video asked for in R2.
    when p_sent is null then p_tail is distinct from '"video"'::jsonb or not private.space_is_r2(p_team)
    -- A video: R2 only, and either the Launch asked for it or (drive-ops before the fix) the space did.
    when p_sent = '"video"'::jsonb then private.space_is_r2(p_team)
      and (p_tail is not distinct from '"video"'::jsonb or p_space is not distinct from '"video"'::jsonb)
    else false
  end, false)
$$;
revoke all on function private.launch_video_end_allowed(uuid, jsonb, jsonb, jsonb)
  from public, anon, authenticated, service_role;

do $accept$
declare
  fn constant regprocedure :=
    'public.service_accept_launch_catalog_video_generation(uuid,uuid,uuid,text,text,text,jsonb,jsonb,jsonb,jsonb)'::regprocedure;
  d text := pg_get_functiondef(fn);
  counted constant text := $s$base:=private.effective_restitch_defaults_json(p_team,p_actor);$s$;
  seam constant text :=
    $s$(settings-'updatedAt'-'updatedBy'-'builtin') is distinct from (base-'updatedAt'-'updatedBy'-'builtin')$s$;
begin
  if strpos(d, 'launch_video_end_allowed') = 0 then
    if strpos(d, seam) = 0
       or strpos(substr(d, strpos(d, seam) + length(seam)), seam) > 0
       or length(d) - length(replace(d, counted, '')) <> length(counted) then
      raise exception 'LAUNCH_VIDEO_END_SEAM_MISSING';
    end if;
    -- Counted for the end that was sent; whether that end may be sent is the last condition.
    d := replace(d, counted,
      $r$base:=private.effective_restitch_defaults_json(p_team,p_actor,coalesce(settings->>'endKind','image'));$r$);
    execute replace(d, seam,
      $r$(settings-'updatedAt'-'updatedBy'-'builtin'-'endKind') is distinct from (base-'updatedAt'-'updatedBy'-'builtin'-'endKind') or not private.launch_video_end_allowed(p_team,settings->'endKind',private.effective_restitch_defaults_json(p_team,p_actor)->'endKind',p_config#>'{catalog,restitchTail}')$r$);
  end if;
end
$accept$;

do $defaults$
declare
  d text := pg_get_functiondef('private.validate_launch_defaults_row()'::regprocedure);
  seam constant text := $s$'videoPublication')) or not private.launch_profile_catalog_video_valid(c)$s$;
begin
  if strpos(d, 'restitchTail') = 0 then
    if strpos(d, seam) = 0
       or strpos(substr(d, strpos(d, seam) + length(seam)), seam) > 0 then
      raise exception 'LAUNCH_DEFAULTS_TAIL_SEAM_MISSING';
    end if;
    -- No key: the profile names no end.
    execute replace(d, seam,
      $r$'videoPublication','restitchTail')) or (c ? 'restitchTail' and c->'restitchTail' not in ('"image"'::jsonb,'"video"'::jsonb)) or not private.launch_profile_catalog_video_valid(c)$r$);
  end if;
end
$defaults$;

commit;
