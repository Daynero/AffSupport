-- A catalog of an R2 space keeps its video while the copy of the video's new content is made
-- (owner, 2026-12-08).
--
-- What was wrong. A catalog of an R2 space links a public copy of its video's content (050,
-- `source_version` = content id). When that content changes, the catalog's next round finds no
-- ready copy of the new content: it plans one and, having no Drive link to fall back to, wrote
-- the catalog's first link and confirmed «drive» — which released the copy the feed still links,
-- deleted six hours later. The new copy, ready within minutes, had no user either, so it was
-- retired six hours after it became ready. A catalog updated daily or weekly never caught it: each
-- round planned a copy that was gone before the next one, and its feed linked a deleted file.
--
-- Now:
-- * the round (catalog-updater/worker.ts) keeps the video cells the feed has and confirms nothing
--   while the new copy is not ready, so the copy those cells link stays in use;
-- * the new copy waits for the round that will link it: a ready copy of a live space file's
--   current content, whose file a live catalog links through another copy, is not an orphan
--   (private.catalog_video_r2_awaits_round). The round that finds it ready links it and releases
--   the old one, as for any replaced copy.
--
-- A Drive space takes every path it took before: its copies are judged as they were, and its
-- round still falls back to the Drive link. The one shared function is changed by exact
-- replacement of one anchored fragment. No new table and no new column: no cleanup fence.

create function private.catalog_video_r2_awaits_round(p_copy uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from private.catalog_video_r2_copies copy
    join public.team_materials source
      on source.id = copy.source_material_id and source.team_id = copy.team_id
    join public.space_objects object
      on object.id = source.space_object_id and object.team_id = source.team_id
    where copy.id = p_copy
      and source.connection_id is null and source.lifecycle = 'active'
      and object.kind = 'original' and object.state = 'committed'
      and object.content_id = copy.source_version
      and exists (
        select 1 from private.catalog_video_r2_uses use
        join public.team_materials catalog on catalog.id = use.catalog_material_id
        where use.team_id = copy.team_id and use.source_material_id = copy.source_material_id
          and use.copy_id <> copy.id and catalog.lifecycle = 'active'));
$$;

revoke all on function private.catalog_video_r2_awaits_round(uuid) from public, anon, authenticated, service_role;

do $retire$
declare
  d text;
  n integer;
  needle text := $n$for c in select * from private.catalog_video_r2_copies where state='ready' and ready_at<clock_timestamp()-cfg.grace_interval and not exists(select 1 from private.catalog_video_r2_uses u where u.copy_id=catalog_video_r2_copies.id)$n$;
begin
  d := pg_catalog.pg_get_functiondef('public.service_catalog_video_r2_retire_orphans()'::regprocedure);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, needle, ''))) / pg_catalog.length(needle);
  if n <> 1 then raise exception 'CATALOG_COPY_WAITS_PATCH_ANCHOR (% found, 1 expected)', n; end if;
  execute pg_catalog.replace(d, needle, needle || $r$
   -- 20261231500000: the copy of a catalog video's new content waits for the round that links it.
   and not private.catalog_video_r2_awaits_round(catalog_video_r2_copies.id)$r$);
end
$retire$;
