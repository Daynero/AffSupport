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
-- Every other key is compared as before, and the digest is still computed over the settings sent, so
-- the sets and digests of Launches made before this are untouched.
--
-- Order: this migration first, drive-ops after it. A drive-ops built before the fix still sends the
-- space's video end for a Launch that says nothing; that is accepted as it was until it is replaced.
-- Function bodies only: no table, column or row changes. Applying it twice changes nothing.
-- ROLLBACK.md names the reverse steps.
begin;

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
  seam constant text :=
    $s$(settings-'updatedAt'-'updatedBy'-'builtin') is distinct from (base-'updatedAt'-'updatedBy'-'builtin')$s$;
begin
  if strpos(d, 'launch_video_end_allowed') = 0 then
    if strpos(d, seam) = 0
       or strpos(substr(d, strpos(d, seam) + length(seam)), seam) > 0 then
      raise exception 'LAUNCH_VIDEO_END_SEAM_MISSING';
    end if;
    execute replace(d, seam,
      $r$(settings-'updatedAt'-'updatedBy'-'builtin'-'endKind') is distinct from (base-'updatedAt'-'updatedBy'-'builtin'-'endKind') or not private.launch_video_end_allowed(p_team,settings->'endKind',base->'endKind',p_config#>'{catalog,restitchTail}')$r$);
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
    -- Only 'video' is ever stored; no key is the picture.
    execute replace(d, seam,
      $r$'videoPublication','restitchTail')) or (c ? 'restitchTail' and c->'restitchTail' is distinct from '"video"'::jsonb) or not private.launch_profile_catalog_video_valid(c)$r$);
  end if;
end
$defaults$;

commit;
