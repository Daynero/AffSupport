-- A catalog made of pictures is a live catalog (bulk catalogs audit, З19/F1).
--
-- «Live» was written out in five places as «its creative is an active video», so a picture catalog
-- could not be scheduled or run, and a schedule it had was put on hold as source_unavailable. The
-- worker, the update settings and the page already know a picture catalog (_catalogCreativeKind).
-- The rule now has one home, this view; a hold it wrongly made is lifted by the next pass of
-- private.settle_catalog_schedule_holds.

create or replace view private.live_catalog_sources as
  select sheet.id as catalog_material_id, sheet.team_id, creative.id as video_material_id
  from public.team_materials sheet
  join public.team_materials creative on creative.id = sheet.companion_of
  left join public.team_product_catalogs record on record.material_id = sheet.id
  where sheet.lifecycle = 'active' and sheet.companion_kind = 'product_catalog'
    and creative.lifecycle = 'active'
    and (creative.category = 'video'
      or (creative.category = 'image' and record.settings_snapshot ->> '_catalogCreativeKind' = 'image'));
revoke all on private.live_catalog_sources from public, anon, authenticated;

do $patch$
declare p record; src text; hits integer; k integer;
begin
  -- One function at a time, all its pieces at once: half of a pair does not compile.
  for p in
    select v.proc, array_agg(v.old order by v.n) as olds, array_agg(v.new order by v.n) as news
    from (values
      (1, 'private.live_product_catalogs(uuid)',
$old$  select sheet.id, video.id
  from public.team_product_catalogs as record
  join public.team_materials as sheet on sheet.id = record.material_id
  join public.team_materials as video on video.id = sheet.companion_of
  where record.team_id = p_team
    and sheet.team_id = p_team
    and sheet.lifecycle = 'active'
    and sheet.companion_kind = 'product_catalog'
    and video.lifecycle = 'active'
    and video.category = 'video';$old$,
$new$  select live.catalog_material_id, live.video_material_id
  from public.team_product_catalogs as record
  join private.live_catalog_sources as live on live.catalog_material_id = record.material_id
  where record.team_id = p_team and live.team_id = p_team;$new$),
      (2, 'private.settle_catalog_schedule_holds(integer)',
$old$    join public.team_materials as sheet on sheet.id = item.catalog_material_id
    left join public.team_materials as video on video.id = sheet.companion_of
    where item.update_interval is not null and item.tariff_pause_id is null
      and not item.reconciliation_required
      and (item.lease_expires_at is null or item.lease_expires_at <= clock_timestamp())
      and (sheet.lifecycle = 'active' and sheet.companion_kind = 'product_catalog'
           and video.lifecycle = 'active' and video.category = 'video') is not true$old$,
$new$    where item.update_interval is not null and item.tariff_pause_id is null
      and not item.reconciliation_required
      and (item.lease_expires_at is null or item.lease_expires_at <= clock_timestamp())
      and not exists (select 1 from private.live_catalog_sources as live
                       where live.catalog_material_id = item.catalog_material_id)$new$),
      (3, 'private.settle_catalog_schedule_holds(integer)',
$old$    join public.team_materials as sheet on sheet.id = hold.catalog_material_id
    join public.team_materials as video on video.id = sheet.companion_of
    where sheet.lifecycle = 'active' and sheet.companion_kind = 'product_catalog'
      and video.lifecycle = 'active' and video.category = 'video'
      and not$old$,
$new$    join private.live_catalog_sources as live on live.catalog_material_id = hold.catalog_material_id
    where not$new$),
      (4, 'private.catalog_schedule_hold_reason(uuid)',
$old$when sheet.companion_kind = 'product_catalog' and video.category = 'video' then null$old$,
$new$when exists (select 1 from private.live_catalog_sources as live
                            where live.catalog_material_id = sheet.id) then null$new$),
      (5, 'private.vady_catalog_live(uuid,uuid)',
$old$    select 1 from public.team_materials as sheet
    join public.team_materials as video on video.id = sheet.companion_of
    where sheet.id = p_catalog and sheet.team_id = p_team and sheet.lifecycle = 'active'
      and sheet.companion_kind = 'product_catalog'
      and video.lifecycle = 'active' and video.category = 'video')$old$,
$new$    select 1 from private.live_catalog_sources as live
    where live.catalog_material_id = p_catalog and live.team_id = p_team)$new$),
      (6, 'private.catalog_settings_observation(uuid)',
$old$      'isActive',coalesce(sheet.team_id = profile.team_id and sheet.lifecycle = 'active'
        and sheet.companion_kind = 'product_catalog' and video.lifecycle = 'active'
        and video.category = 'video',false))$old$,
$new$      'isActive',exists(select 1 from private.live_catalog_sources as live
        where live.catalog_material_id = profile.catalog_material_id and live.team_id = profile.team_id))$new$),
      (7, 'private.catalog_settings_observation(uuid)',
$old$
  left join public.team_materials as sheet on sheet.id = profile.catalog_material_id
  left join public.team_materials as video on video.id = sheet.companion_of$old$,
$new$$new$)
    ) as v(n, proc, old, new) group by v.proc order by min(v.n)
  loop
    src := pg_get_functiondef(p.proc::regprocedure);
    for k in 1 .. cardinality(p.olds) loop
      -- A pure removal is done when its text is gone.
      if (p.news[k] <> '' and strpos(src, p.news[k]) > 0)
         or (p.news[k] = '' and strpos(src, p.olds[k]) = 0) then continue; end if;
      hits := (length(src) - length(replace(src, p.olds[k], ''))) / length(p.olds[k]);
      if hits <> 1 then
        raise exception 'PATCH_ANCHOR_CHANGED' using detail = p.proc || ' #' || k || ': ' || hits;
      end if;
      src := replace(src, p.olds[k], p.news[k]);
    end loop;
    execute src;
  end loop;
end $patch$;
