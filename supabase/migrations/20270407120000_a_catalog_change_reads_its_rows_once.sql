-- The journal of catalog settings asks whether a catalog is live from the rows it already holds.
--
-- `private.catalog_settings_observation` runs at the end of every change of a catalog. 20270305120000
-- made it ask `private.live_catalog_sources`, a second query over the sheet, its creative and the
-- record, all three read here anyway; each change of a catalog took 2-3 ms longer to commit.
--
-- The rule is the view's, written over this query's own rows; a test holds the two equal. The answer
-- does not change. Forward-only: one function, no rows. Reverse step in ROLLBACK.md.

set local lock_timeout = '1950ms';

create or replace function private.catalog_settings_observation(p_catalog uuid)
returns table(team_id uuid,creator_id uuid,profile_version bigint,state jsonb)
language sql stable security definer set search_path = '' as $$
  select profile.team_id, catalog.created_by, profile.version,
    jsonb_build_object(
      'updateInterval',coalesce(item.update_interval,item.paused_interval),'schedule',profile.schedule,
      'refreshImages',profile.refresh_images,'refreshTexts',profile.refresh_texts,
      'growProducts',profile.grow_products,'randomLinkVariation',profile.random_link_variation,
      'restitch',profile.restitch,'isDeleted',false,
      -- private.live_catalog_sources, over the rows below.
      'isActive',coalesce(sheet.team_id = profile.team_id and sheet.lifecycle = 'active'
        and sheet.companion_kind = 'product_catalog' and creative.lifecycle = 'active'
        and (creative.category = 'video' or (creative.category = 'image'
          and catalog.settings_snapshot ->> '_catalogCreativeKind' = 'image')),false))
  from public.team_catalog_update_profiles as profile
  join public.team_product_catalogs as catalog on catalog.material_id = profile.catalog_material_id
  left join public.team_catalog_updater_items as item on item.catalog_material_id = profile.catalog_material_id
  left join public.team_materials as sheet on sheet.id = profile.catalog_material_id
  left join public.team_materials as creative on creative.id = sheet.companion_of
  where profile.catalog_material_id = p_catalog;
$$;
