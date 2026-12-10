-- Production 2026-12-10 (R2 space, read only): a catalog round's re-stitch pool was a folder that
-- held an unpacked zip, `EMBED_VIDEO/__MACOSX/EMBED_VIDEO/._<name>.png|jpg` — 30 macOS AppleDouble
-- files of 120–641 bytes, uploaded with an image mime type and given an md5. They are not pictures,
-- but `private.restitch_image_ok` judged them by mime, size, extension and checksum only, so they
-- joined the pool; a variation that drew one failed with RESTITCH_SCREEN_FETCH_FAILED (about five
-- runs in eight that day).
--
-- A name whose last path part starts with a dot is never a picture the agent stitches: macOS
-- AppleDouble (`._*`), `.DS_Store` and other hidden files. Every file under a `__MACOSX` folder is
-- AppleDouble and starts with `._`, so no folder rule is needed. The one judge is used by every
-- pool (R2: `restitch_pool_images_r2`, `restitch_pool_json_r2`; Drive: `restitch_pool_images_drive`,
-- the panel's JSON and `restitch_selection_pool_snapshot`), so all of them skip such files from the
-- next call on. Such a file chosen alone as a source shows as `unsupported` in the panel.
--
-- The function keeps its signature, `immutable`, its search_path and its grants (none). No index,
-- generated column or constraint uses it (only the pool functions above call it), so nothing stored
-- has to be rebuilt. Forward-only; ROLLBACK.md names the reverse step.
begin;

create or replace function private.restitch_image_ok(
  p_mime text, p_size bigint, p_name text, p_checksum text
)
returns boolean language sql immutable set search_path = '' as $$
  select p_mime in ('image/png', 'image/jpeg', 'image/webp')
     and p_size is not null and p_size between 1 and 52428800
     and lower(p_name) ~ '\.(png|jpe?g|webp)$'
     -- 20261231870000: a hidden file (`._*` AppleDouble, `.DS_Store`) is never a picture.
     and p_name !~ '(^|/)\.[^/]*$'
     and p_checksum is not null and p_checksum <> '';
$$;
revoke all on function private.restitch_image_ok(text, bigint, text, text)
  from public, anon, authenticated, service_role;

commit;
