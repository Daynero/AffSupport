-- 086: the end of a re-stitched video may be a video, not a picture.
--
-- A space (owner) or a member with settings of their own picks what closes the video: the default
-- `image` (a picture held to the end, as before) or `video` (a clip from the space's end pool or
-- Soty's shared pool, cut to the exact frame count the plan needs). This migration is the data
-- half of that choice:
--
-- 1. `end_kind text not null default 'image' check (in ('image', 'video'))` on
--    `team_restitch_defaults` and `team_member_restitch_preferences`. Every existing row reads
--    `image`; nothing changes for a space until a person picks the video.
-- 2. `set_restitch_defaults` / `set_member_restitch_defaults` read `endKind` (absent -> `image`,
--    anything but `image`/`video` -> RESTITCH_INVALID) and store it. Anchored replacements of the
--    bodies as they are, failing loudly when an anchor moved.
-- 3. `private.effective_restitch_defaults_json` adds `'endKind', 'video'` to the settings ONLY when
--    the row says `video` and the space is R2 (a Drive space has no video pool). For `image` the
--    key is absent, so the frozen settings and `settings_digest` of every existing set stay byte
--    for byte what they were.
-- 4. `private.replace_restitch_sources` accepts a video file as a source of the `end` slot of an
--    R2 space (folders already take any content); the `start` slot and Drive stay pictures only.
--
-- `get_restitch_defaults` returns the table's row, so the new column reaches the web by itself.
-- Additive: two columns, four anchored replacements. Applying it twice changes nothing.
-- Forward-only; ROLLBACK.md names the reverse steps.
begin;

-- 1. The column ----------------------------------------------------------------------------------
alter table public.team_restitch_defaults
  add column if not exists end_kind text not null default 'image';
alter table public.team_member_restitch_preferences
  add column if not exists end_kind text not null default 'image';
do $check$
begin
  if not exists (select 1 from pg_catalog.pg_constraint
                 where conname = 'team_restitch_defaults_end_kind_check') then
    alter table public.team_restitch_defaults
      add constraint team_restitch_defaults_end_kind_check check (end_kind in ('image', 'video'));
  end if;
  if not exists (select 1 from pg_catalog.pg_constraint
                 where conname = 'team_member_restitch_preferences_end_kind_check') then
    alter table public.team_member_restitch_preferences
      add constraint team_member_restitch_preferences_end_kind_check
      check (end_kind in ('image', 'video'));
  end if;
end $check$;

-- 2. The setters ---------------------------------------------------------------------------------
-- Each replacement must find its anchor exactly once; a body that moved is a loud failure.
create or replace function private.restitch_patch_once(p_body text, p_anchor text, p_with text)
returns text language plpgsql immutable set search_path = '' as $$
begin
  if strpos(p_body, p_anchor) = 0
     or strpos(substr(p_body, strpos(p_body, p_anchor) + 1), p_anchor) > 0 then
    raise exception 'RESTITCH_END_KIND_PATCH_MISSING';
  end if;
  return replace(p_body, p_anchor, p_with);
end $$;
revoke all on function private.restitch_patch_once(text, text, text) from public, anon, authenticated;

do $setters$
declare
  d text;
begin
  select pg_get_functiondef('public.set_restitch_defaults(uuid,jsonb)'::regprocedure) into d;
  if strpos(d, 'v_end_kind') = 0 then
    d := private.restitch_patch_once(d,
      $a$  v_source_mode text := coalesce(p_defaults ->> 'sourceMode', 'legacy');$a$,
      $a$  v_source_mode text := coalesce(p_defaults ->> 'sourceMode', 'legacy');
  v_end_kind text := coalesce(p_defaults ->> 'endKind', 'image');$a$);
    d := private.restitch_patch_once(d,
      $a$     or v_source_mode not in ('legacy', 'drive') then$a$,
      $a$     or v_source_mode not in ('legacy', 'drive')
     or v_end_kind not in ('image', 'video') then$a$);
    d := private.restitch_patch_once(d,
      $a$    source_mode, configured, updated_by, updated_at$a$,
      $a$    source_mode, end_kind, configured, updated_by, updated_at$a$);
    d := private.restitch_patch_once(d,
      $a$v_range, v_source_mode, true, auth.uid(), clock_timestamp()$a$,
      $a$v_range, v_source_mode, v_end_kind, true, auth.uid(), clock_timestamp()$a$);
    d := private.restitch_patch_once(d,
      $a$    source_mode = excluded.source_mode,$a$,
      $a$    source_mode = excluded.source_mode, end_kind = excluded.end_kind,$a$);
    execute d;
  end if;

  select pg_get_functiondef('public.set_member_restitch_defaults(uuid,jsonb)'::regprocedure) into d;
  if strpos(d, 'v_end_kind') = 0 then
    d := private.restitch_patch_once(d,
      $a$  v_source_mode text := coalesce(p_defaults ->> 'sourceMode', 'legacy');$a$,
      $a$  v_source_mode text := coalesce(p_defaults ->> 'sourceMode', 'legacy');
  v_end_kind text := coalesce(p_defaults ->> 'endKind', 'image');$a$);
    d := private.restitch_patch_once(d,
      $a$     or v_source_mode not in ('legacy', 'drive') then$a$,
      $a$     or v_source_mode not in ('legacy', 'drive')
     or v_end_kind not in ('image', 'video') then$a$);
    d := private.restitch_patch_once(d,
      $a$    source_mode, configured, updated_at$a$,
      $a$    source_mode, end_kind, configured, updated_at$a$);
    d := private.restitch_patch_once(d,
      $a$v_mode, v_custom, v_range, v_source_mode, true, clock_timestamp()$a$,
      $a$v_mode, v_custom, v_range, v_source_mode, v_end_kind, true, clock_timestamp()$a$);
    d := private.restitch_patch_once(d,
      $a$    source_mode = excluded.source_mode,$a$,
      $a$    source_mode = excluded.source_mode, end_kind = excluded.end_kind,$a$);
    execute d;
  end if;
end $setters$;

-- 3. The effective settings ----------------------------------------------------------------------
do $effective$
declare
  d text;
begin
  select pg_get_functiondef('private.effective_restitch_defaults_json(uuid,uuid)'::regprocedure)
    into d;
  if strpos(d, 'end_kind_086') = 0 then
    d := private.restitch_patch_once(d,
      $a$      'updatedBy', preference.user_id
    );$a$,
      $a$      'updatedBy', preference.user_id
    );
    -- end_kind_086: the key exists only for a video end in an R2 space; `image` leaves the
    -- settings, and so their digest, exactly as they were.
    if preference.end_kind = 'video' and private.space_is_r2(p_team) then
      base := base || jsonb_build_object('endKind', 'video');
    end if;$a$);
    d := private.restitch_patch_once(d,
      $a$        'updatedBy', defaults.updated_by
      );$a$,
      $a$        'updatedBy', defaults.updated_by
      );
      if defaults.end_kind = 'video' and private.space_is_r2(p_team) then
        base := base || jsonb_build_object('endKind', 'video');
      end if;$a$);
    execute d;
  end if;
end $effective$;

-- 4. A video as a source of the end slot -----------------------------------------------------------
do $sources$
declare
  d text;
begin
  select pg_get_functiondef('private.replace_restitch_sources(uuid,uuid,text,jsonb)'::regprocedure)
    into d;
  if strpos(d, 'end_video_086') = 0 then
    d := private.restitch_patch_once(d,
      $a$or (v_material.kind = 'file' and v_material.category is distinct from 'image') then$a$,
      $a$or (v_material.kind = 'file' and v_material.category is distinct from 'image'
             /* end_video_086: a video file is a source of the end slot of an R2 space */
             and not (p_slot = 'end' and v_material.category = 'video'
                      and v_material.connection_id is null
                      and private.space_is_r2(p_team))) then$a$);
    execute d;
  end if;
end $sources$;

commit;
