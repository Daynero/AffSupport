-- 057 beta acceptance 2026-11-28: the text of a video of an R2 space.
--
-- list_video_text_variants reads a video's version as its Drive version or checksum. A file of an
-- R2 space has neither (its bytes are named by its content id), so the read answered NOT_FOUND —
-- HTTP 500 on every preview of an R2 video — and the pane offered «Transcribe» again over the
-- transcript companion the agent had already written.
--
-- The version now falls back to the content id of the video's space object (the agent's
-- `sourceVersion` for an R2 source is the same). A Drive video keeps its Drive version first, then
-- its checksum, exactly as before; only the read of the version changes.

do $patch$
declare
  d text;
  needle text := $n$select coalesce(nullif(video.drive_version,''), nullif(video.checksum,''))$n$;
begin
  select pg_get_functiondef('public.list_video_text_variants(uuid,uuid)'::regprocedure) into d;
  if strpos(d, 'space_objects') = 0 then
    if strpos(d, needle) = 0 or strpos(substr(d, strpos(d, needle) + 1), needle) > 0 then
      raise exception 'SPACE_TEXT_VARIANTS_PATCH_MISSING';
    end if;
    d := replace(d, needle, $r$select coalesce(nullif(video.drive_version,''), nullif(video.checksum,''),
    (select object.content_id from public.space_objects as object
      where object.id = video.space_object_id and object.team_id = video.team_id))$r$);
    execute d;
  end if;
end $patch$;
