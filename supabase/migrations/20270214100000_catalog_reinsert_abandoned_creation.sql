-- 088, the owner's notes of 2026-12-22 (I and L).
--
-- I. «Replace inserts» and «Swap video» wait while a catalog is being created from the video. Any
-- creation that had not ended counted, and one that was given up never ends: on the beta fifteen
-- creations had stood `interrupted`, `reserved` or `planning` for up to six weeks, and each kept
-- its video at «Being created» for good. A creation nobody has touched for a day — no lease, no
-- step, no try, no set of its videos still waiting for a computer (that may take a week,
-- 20261230670000) — no longer counts: every try moves `updated_at`. The day is the one after which a
-- swap itself lapses.
--
-- L. The table was written, and the row went on saying «Video: being replaced» until the settle's
-- next minute (2026-12-21: the round ended at 22:32:37, the swap was closed at 22:33:00). While a
-- swap or a replacement is under way its settle now runs every ten seconds; with none under way it
-- does its other work once a minute, as before. One job each, so two runs never meet.
--
-- Redefines `private.catalog_reinsert_targets` of 20270125100000 (the first condition only) and
-- the schedule of two jobs. Can be applied twice. Reverse steps in ROLLBACK.md.
set local lock_timeout = '1950ms';

create or replace function private.catalog_reinsert_targets(p_team uuid, p_video uuid)
returns table(catalog_material_id uuid, lane text, blocker text)
language plpgsql stable security definer set search_path = '' as $$
declare r record;
begin
  if exists (select 1 from private.catalog_generation_intents intent
             where intent.team_id = p_team and intent.video_material_id = p_video
               and intent.state not in ('registered', 'canceled', 'cleanup_pending')
               and (intent.lease_expires_at > clock_timestamp()
                    or intent.updated_at > clock_timestamp() - interval '24 hours'
                    or exists (select 1 from private.space_catalog_variant_sets own
                               where own.catalog_intent_id = intent.id and own.state = 'preparing'))) then
    catalog_material_id := null; lane := null; blocker := 'creating'; return next;
  end if;
  if exists (select 1 from private.space_catalog_variant_sets variant_set
             where variant_set.team_id = p_team and variant_set.source_material_id = p_video
               and variant_set.state = 'preparing') then
    catalog_material_id := null; lane := null; blocker := 'restitch'; return next;
  end if;
  for r in
    select distinct shown.id from (
      select catalog.material_id as id from public.team_product_catalogs catalog
       where catalog.team_id = p_team and catalog.video_material_id = p_video
      union
      select use.catalog_material_id from private.catalog_video_r2_uses use
       where use.team_id = p_team and use.source_material_id = p_video
         and not exists (
           select 1 from private.catalog_video_swaps swap
             join public.team_product_catalogs moved on moved.material_id = swap.catalog_material_id
            where swap.catalog_material_id = use.catalog_material_id and swap.from_material_id = p_video
              and swap.state <> 'accepted' and moved.video_material_id is distinct from p_video
              and not exists (select 1 from private.catalog_video_swaps going
                               where going.catalog_material_id = swap.catalog_material_id
                                 and going.from_material_id = p_video and going.state = 'accepted'))
      union
      select policy.catalog_material_id from private.catalog_video_publication_policies policy
        join private.catalog_publication_targets target on target.id = policy.target_id
       where policy.team_id = p_team and target.source_material_id = p_video
      union
      select policy.catalog_material_id from private.catalog_video_publication_policies policy
        join private.catalog_publication_target_segments segment on segment.target_id = policy.target_id
       where policy.team_id = p_team and segment.source_material_id = p_video
      union
      select catalog.material_id from public.team_product_catalogs catalog
       where catalog.team_id = p_team and jsonb_typeof(catalog.settings_snapshot -> '_catalogCreatives') = 'array'
         and catalog.settings_snapshot -> '_catalogCreatives' @> jsonb_build_array(jsonb_build_object('materialId', p_video::text))
    ) shown
    join public.team_materials record on record.id = shown.id and record.team_id = p_team
    where record.lifecycle = 'active' and record.connection_id is null
    order by shown.id
  loop
    catalog_material_id := r.id;
    lane := case when exists (select 1 from private.catalog_video_publication_policies policy
                              where policy.catalog_material_id = r.id) then 'publication' else 'round' end;
    blocker := private.catalog_reinsert_catalog_blocker(p_team, r.id, p_video);
    return next;
  end loop;
end;
$$;

select cron.schedule('soty-catalog-video-swap-settle', '10 seconds',
  $cron$select public.service_settle_catalog_video_swaps(50)
    where extract(second from clock_timestamp()) < 10
       or exists (select 1 from private.catalog_video_swaps where state = 'accepted')$cron$);
select cron.schedule('soty-catalog-reinsert-settle', '10 seconds',
  $cron$select public.service_settle_catalog_reinserts(50)
    where extract(second from clock_timestamp()) < 10
       or exists (select 1 from private.catalog_reinsert_candidates where state = 'accepted')$cron$);
