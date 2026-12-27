-- A video its catalog gave up is not an address.
--
-- 20270221100000 refuses to erase a file a catalog of an R2 space links. The updater's own videos
-- are linked too, and a spare it retired before any sheet carried it (its public copy failed, the
-- settings changed) kept that link, so `service_retire_space_restitch_copies` could not remove it
-- and the space went on paying for it. Retired by its own catalog, and in no address the catalog
-- has now: such a video holds nothing. Everything else is held as before, and so is a retired video
-- while a round of its catalog is open or not confirmed: the feed may carry it already, and
-- `private.catalog_image_complete_update_v1` brings such a video back. One whose public copy failed
-- was never an address, round or not.
--
-- Its public copy goes with it (foreign key): the guard of copies does not decide again about a file
-- the first guard has just let go. A copy that serves another file with the same content stays.
--
-- Additive; two bodies replaced. Reverse steps in ROLLBACK.md.

set lock_timeout = '1950ms';

create or replace function private.space_catalog_file_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- A space that is being erased takes everything with it.
  if not exists (select 1 from public.teams team where team.id = old.team_id) then return old; end if;
  -- A catalog in the trash counts too: it is erased first, and then lets its files go.
  if exists (
      select 1 from public.team_materials companion
       where companion.companion_of = old.id and companion.companion_kind = 'product_catalog')
    or exists (
      select 1 from public.team_product_catalogs catalog where catalog.video_material_id = old.id)
    or exists (
      select 1 from private.catalog_video_r2_uses link
      join public.team_materials record on record.id = link.catalog_material_id
       where link.source_material_id = old.id and record.lifecycle in ('active', 'trashed')
         and not exists (
           select 1 from public.team_catalog_restitch_copies given_up
           join private.catalog_video_r2_copies copy on copy.id = link.copy_id
           join public.team_product_catalogs catalog on catalog.material_id = link.catalog_material_id
            where given_up.material_id = old.id and given_up.role = 'retired'
              and given_up.catalog_material_id = link.catalog_material_id
              and strpos(coalesce(catalog.current_video_link, ''), copy.object_key) = 0
              and strpos(coalesce(catalog.video_link, ''), copy.object_key) = 0
              and strpos(coalesce(catalog.settings_snapshot::text, ''), copy.object_key) = 0
              and (copy.state = 'failed' or not (
                exists (
                  select 1 from public.team_catalog_updater_items item
                   where item.catalog_material_id = catalog.material_id
                     and (item.reconciliation_required or item.lease_expires_at > pg_catalog.clock_timestamp()))
                or exists (
                  select 1 from private.catalog_update_reconciliations pending
                   where pending.catalog_material_id = catalog.material_id)))))
  then
    raise exception 'IN_USE' using errcode = '23503',
      detail = 'A catalog stands on this file.';
  end if;
  return old;
end;
$$;
revoke all on function private.space_catalog_file_guard() from public, anon, authenticated, service_role;

create or replace function private.space_catalog_copy_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not private.space_is_r2(old.team_id) then return old; end if;
  if exists (
    select 1 from private.catalog_video_r2_uses link
    join public.team_materials record on record.id = link.catalog_material_id
     where link.copy_id = old.id and record.lifecycle in ('active', 'trashed')
       and not (link.source_material_id = old.source_material_id and not exists (
         select 1 from public.team_materials file where file.id = old.source_material_id)))
  then
    raise exception 'IN_USE' using errcode = '23503',
      detail = 'A catalog links this public video.';
  end if;
  return old;
end;
$$;
revoke all on function private.space_catalog_copy_guard() from public, anon, authenticated, service_role;

reset lock_timeout;
