-- Which stretch of a video its sprite covers (Studio, 087).
--
-- The browser lays the ten hover frames over the moving part of a clip only: a creative that ends
-- on a held still (3:55 of video, 3:55 of the last picture) has them all in its first half. The
-- Studio drew those ten frames over the whole 7:50 and the filmstrip stretched the video. The
-- stretch was not kept anywhere; now it is, in milliseconds from the start of the file.
--
-- Null means «the whole length»: every file made before this, and an agent's sprite (the agent
-- records the full length when it makes one, which also replaces a shorter span left by the
-- browser). Old files are not remade.
--
-- Additive. The four functions that carry the facts are changed by anchored text replacement of
-- their live definitions (as 20261228600000 did), so any edit made to them since stays; an anchor
-- that is not found exactly once stops the migration. `space_clip_facts` gains a column, which
-- `create or replace` cannot do: it is dropped and made again with the same grants.
-- Reverse step in ROLLBACK.md.

set local lock_timeout = '900ms';

alter table public.space_objects
  add column sprite_span_ms bigint check (sprite_span_ms is null or sprite_span_ms between 0 and 604800000);
alter table public.space_uploads
  add column media_sprite_span_ms bigint check (media_sprite_span_ms is null or media_sprite_span_ms between 0 and 604800000);

create function private.patch_function_0129s(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_0129S_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- The facts of an original: the span is one of them, within the column's bounds.
select private.patch_function_0129s(
  'private.space_put_media_facts(uuid,jsonb,boolean)'::regprocedure,
  $f$  v_fps numeric;
begin$f$,
  $f$  v_fps numeric;
  v_span bigint;
begin$f$);
select private.patch_function_0129s(
  'private.space_put_media_facts(uuid,jsonb,boolean)'::regprocedure,
  $f$    v_fps := (p_media ->> 'fps')::numeric;
$f$,
  $f$    v_fps := (p_media ->> 'fps')::numeric;
    v_span := (p_media ->> 'spriteSpanMs')::bigint;
$f$);
select private.patch_function_0129s(
  'private.space_put_media_facts(uuid,jsonb,boolean)'::regprocedure,
  $f$     or (v_fps is not null and (v_fps <= 0 or v_fps > 1000)) then$f$,
  $f$     or (v_fps is not null and (v_fps <= 0 or v_fps > 1000))
     or (v_span is not null and v_span not between 0 and 604800000) then$f$);
select private.patch_function_0129s(
  'private.space_put_media_facts(uuid,jsonb,boolean)'::regprocedure,
  $f$    fps = coalesce(round(v_fps, 3), fps)
$f$,
  $f$    fps = coalesce(round(v_fps, 3), fps),
    sprite_span_ms = case when p_override then coalesce(v_span, sprite_span_ms)
                          else coalesce(sprite_span_ms, v_span) end
$f$);

-- The browser's declaration: the span waits on the upload until it completes.
select private.patch_function_0129s(
  'public.service_declare_space_upload_derivatives(uuid,uuid,uuid,jsonb)'::regprocedure,
  $f$  v_height integer;
begin
  perform private.require_space_actor(p_team, p_actor, 'upload');$f$,
  $f$  v_height integer;
  v_span bigint;
begin
  perform private.require_space_actor(p_team, p_actor, 'upload');$f$);
select private.patch_function_0129s(
  'public.service_declare_space_upload_derivatives(uuid,uuid,uuid,jsonb)'::regprocedure,
  $f$      v_height := (v_media ->> 'height')::integer;
$f$,
  $f$      v_height := (v_media ->> 'height')::integer;
      v_span := (v_media ->> 'spriteSpanMs')::bigint;
$f$);
select private.patch_function_0129s(
  'public.service_declare_space_upload_derivatives(uuid,uuid,uuid,jsonb)'::regprocedure,
  $f$       or (v_height is not null and v_height not between 1 and 65535) then$f$,
  $f$       or (v_height is not null and v_height not between 1 and 65535)
       or (v_span is not null and v_span not between 0 and 604800000) then$f$);
select private.patch_function_0129s(
  'public.service_declare_space_upload_derivatives(uuid,uuid,uuid,jsonb)'::regprocedure,
  $f$    media_height = v_height,
$f$,
  $f$    media_height = v_height,
    media_sprite_span_ms = v_span,
$f$);

-- Complete: the span goes on to the object with the other facts.
select private.patch_function_0129s(
  'public.service_complete_space_upload(uuid,uuid,uuid,jsonb)'::regprocedure,
  $f$'durationMs', u.media_duration_ms, 'width', u.media_width, 'height', u.media_height), false);$f$,
  $f$'durationMs', u.media_duration_ms, 'width', u.media_width, 'height', u.media_height,
    'spriteSpanMs', u.media_sprite_span_ms), false);$f$);

-- The frames made again by the page: the new sprite's span replaces the old one (none sent: the
-- span is forgotten, and the sprite reads as covering the whole length).
select private.patch_function_0129s(
  'public.service_finish_space_sprite_rebuild(uuid,uuid,uuid,text,jsonb)'::regprocedure,
  $f$    perform private.space_derivative_changed(p_team, p_object);
    return jsonb_build_object('state', 'ready', 'contentId', o.content_id);$f$,
  $f$    update public.space_objects set sprite_span_ms = case
      when jsonb_typeof(p_input -> 'spriteSpanMs') = 'number'
        and (p_input ->> 'spriteSpanMs')::numeric between 0 and 604800000
        and (p_input ->> 'spriteSpanMs')::numeric = pg_catalog.trunc((p_input ->> 'spriteSpanMs')::numeric)
      then (p_input ->> 'spriteSpanMs')::bigint end
     where id = p_object;
    perform private.space_derivative_changed(p_team, p_object);
    return jsonb_build_object('state', 'ready', 'contentId', o.content_id);$f$);

drop function private.patch_function_0129s(regprocedure, text, text);

-- What the Studio reads: the span comes with the length and the frame size.
drop function public.space_clip_facts(uuid, uuid[]);
create function public.space_clip_facts(p_team uuid, p_materials uuid[])
returns table (
  id uuid,
  content_id text,
  name text,
  duration_ms bigint,
  width integer,
  height integer,
  note text,
  sprite_span_ms bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_materials is null or pg_catalog.cardinality(p_materials) > 500 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  return query
  select material.id,
         object.content_id,
         material.name,
         object.duration_ms,
         object.width,
         object.height,
         material.note,
         object.sprite_span_ms
  from public.team_materials as material
  left join public.space_objects as object
    on object.id = material.space_object_id
   and object.team_id = material.team_id
  where material.team_id = p_team
    and material.id = any (p_materials)
    and material.kind <> 'folder'
    and material.lifecycle = 'active';
end;
$$;

revoke all on function public.space_clip_facts(uuid, uuid[])
from public, anon, authenticated, service_role;
grant execute on function public.space_clip_facts(uuid, uuid[]) to authenticated;
