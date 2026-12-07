-- Large parts of finished catalog creations are pruned in small batches (perf/catalog-big,
-- 2026-12-07).
--
-- Since 20261228900000 a creation keeps its four large checkpoint keys (sheetRows, rowRecipe,
-- images, texts — up to ~4 MB at 2 500 products) in private.catalog_generation_intent_parts, and
-- nothing ever removed them: on prod the table reached 85 MB within two days of a restart and
-- grows with every creation. This stops that growth. It does NOT give the disk back: a deleted
-- row's space is reused by later rows, and only a VACUUM FULL (an exclusive lock, never run
-- here) would shrink the files. Keys stored inline in the checkpoint by creations made before
-- 20261228900000 are left as they are: they no longer grow, and rewriting them would fire six
-- triggers on every old intent.
--
-- Who reads a part once its intent is finished (inventory of live functions, 2026-12-07):
-- * rowRecipe, images, texts — only a running pass (Edge: catalog-durable; SQL:
--   service_plan_catalog_resources, service_link_space_catalog_feed_v2) and the launch
--   permission cleanup of an intent that is not registered. A registered intent's pass returns
--   its stored result and reads no parts.
-- * sheetRows — three readers after registration, each with its own condition:
--   service_catalog_update_kept_ids (only while the catalog was never updated: update_count=0),
--   private.catalog_baseline_video_rows and service_begin_initial_catalog_publication (only an
--   intent with an initialVideoPlan). So sheetRows goes only when the catalog is gone, or when
--   the intent has no initialVideoPlan and its catalog has been updated at least once.
-- A canceled intent whose permission cleanup is not finished keeps its parts. Every intent keeps
-- its parts for 7 days after it last changed. The cron takes at most 200 parts a tick, every
-- 10 minutes, skipping rows another transaction holds.

begin;

create or replace function private.prune_catalog_intent_parts(p_limit integer default 200)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare n integer;
begin
  with doomed as (
    select p.intent_id, p.part
      from private.catalog_generation_intent_parts p
      join private.catalog_generation_intents i on i.id = p.intent_id
      left join public.team_product_catalogs c
        on c.material_id::text = coalesce(i.result #>> '{catalog,materialId}', i.checkpoint ->> 'materialId')
     where i.state in ('registered', 'canceled')
       and i.updated_at < clock_timestamp() - interval '7 days'
       and not exists (select 1 from private.catalog_generation_sharing s
                        where s.intent_id = i.id and s.state <> 'cleaned')
       and (p.part <> 'sheetRows'
            or c.material_id is null
            or (not (i.checkpoint ? 'initialVideoPlan') and c.update_count > 0))
     order by i.updated_at
     limit greatest(1, least(coalesce(p_limit, 200), 1000))
       for update of p skip locked
  )
  delete from private.catalog_generation_intent_parts p
   using doomed d
   where p.intent_id = d.intent_id and p.part = d.part;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function private.prune_catalog_intent_parts(integer) from public, anon, authenticated;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('soty-catalog-intent-parts-retention', '*/10 * * * *',
      $cron$select private.prune_catalog_intent_parts(200)$cron$);
  end if;
end $$;

commit;
