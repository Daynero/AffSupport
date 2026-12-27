-- A new catalog reads its own creation intent, not every intent of its space.
--
-- The trigger catalog_profile_initial_variant_count (20261207172000) runs once for every catalog
-- created and looks for the intent that made it. It compared
-- coalesce(checkpoint->>'materialId', result#>>'{catalog,materialId}'), which neither of the two
-- indexes on those values can answer, so it opened the checkpoint of every intent of the space: a
-- checkpoint holds the catalog's rows, up to megabytes. In a space of 664 intents that was 7.6 s of
-- the 8 s a call may take, service_link_space_catalog_feed was cut off, and every Launch with a
-- catalog stopped with INVALID_RESPONSE at the catalog. It grows with every catalog made.
--
-- The same condition, spelled so that both indexes answer it (catalog_generation_intents_checkpoint_material_idx,
-- catalog_generation_intents_result_material_idx): the checkpoint's id, or the result's where the
-- checkpoint has none. The same row is found in every case.
--
-- One function body: no table, column, index or row changes. Applying it twice changes nothing.
-- ROLLBACK.md names the reverse step.
create or replace function private.seed_new_catalog_profile_variant_count()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  accepted integer;
  v_material text := new.catalog_material_id::text;
begin
  if new.video_variant_count = 1 then
    select (i.request_payload ->> 'videoVariationCount')::integer into accepted
      from private.catalog_generation_intents i
      join public.team_product_catalogs c on c.material_id = new.catalog_material_id and c.team_id = new.team_id
     where i.team_id = new.team_id
       and i.state = 'registered'
       and i.request_payload ->> 'catalogVideoProtocolVersion' = '1'
       and (i.checkpoint ->> 'materialId' = v_material
            or (i.checkpoint ->> 'materialId' is null and i.result #>> '{catalog,materialId}' = v_material))
       and (i.request_payload ->> 'videoVariationCount')::integer between 1 and c.product_count
     order by i.updated_at desc
     limit 1;
    if accepted is not null then new.video_variant_count := accepted; end if;
  end if;
  return new;
end;
$$;
revoke all on function private.seed_new_catalog_profile_variant_count()
  from public, anon, authenticated, service_role;
