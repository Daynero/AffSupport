-- A catalog update completes without sending its settings snapshot a second time
-- (perf/catalog-big, 2026-12-07).
--
-- An update round sends the catalog's new settings snapshot (its rows and product ids, 2.1 MB at
-- 2 500 products) to `service_begin_catalog_update_write`, which keeps it in
-- `private.catalog_update_reconciliations` under the round's marker, and then sends the same
-- 2.1 MB again to `service_complete_catalog_update`.
--
-- `service_complete_catalog_update_v2` takes the marker instead: it reads the product count and
-- the snapshot the round's begin stored and hands the unchanged v1 the same arguments it was
-- given before. A marker that is not this catalog's pending write answers false, as a lost lease
-- does. Only a regular write uses it; the non-video writer keeps v1 (its begin stores a snapshot
-- of its own).
--
-- Additive: v1 is unchanged and an older Edge Function keeps calling it.

begin;

create function public.service_complete_catalog_update_v2(
  p_item uuid, p_worker text, p_update_count integer, p_swapped_copy uuid, p_marker uuid
) returns boolean
language plpgsql security definer set search_path to '' as $$
declare
  v_count integer;
  v_snapshot jsonb;
begin
  if p_item is null or p_marker is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  select pending.product_count, pending.settings_snapshot into v_count, v_snapshot
    from private.catalog_update_reconciliations as pending
   where pending.catalog_material_id = p_item and pending.marker = p_marker
     and pending.expected_count = p_update_count;
  if not found then return false; end if;
  return public.service_complete_catalog_update(
    p_item, p_worker, p_update_count, p_swapped_copy, v_count, v_snapshot);
end $$;
revoke all on function public.service_complete_catalog_update_v2(uuid, text, integer, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.service_complete_catalog_update_v2(uuid, text, integer, uuid, uuid)
  to service_role;

commit;
