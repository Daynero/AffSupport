-- Quick catalogs hand their re-stitch to the member's open Soty (owner, 2026-12-05: «з
-- перезашивкою … теж саме дуже і дуже швидко»).
--
-- In an R2 space a quick catalog's variations were made only by the background worker, one
-- claim at a time with half a minute between claims, while the page that sent the batch stood
-- open and idle. A Launch's page hands its sets to this computer's Soty in the foreground
-- (20261226340000, `spaceSets`); the batch's receipt now names each row's sets still being made
-- (`videoSets`), so the quick catalogs page does the same. Rows that are settled carry none.
--
-- The body is 20261226680000's with that one field added. Forward-only; the reverse step is in
-- ROLLBACK.md.

create or replace function private.quick_catalog_receipt(p_attempt uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', a.id, 'attemptKey', a.attempt_key, 'canceled', a.canceled_at is not null,
    'rows', case when a.canceled_at is not null then '[]'::jsonb else coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'ordinal', r.ordinal, 'state', r.state, 'catalogId', r.catalog_id, 'errorCode', r.error_code,
          'name', m.name, 'url', case when m.id is not null and r.state = 'ready' then c.sheet_url end,
          'videoProgress', case when r.state in ('pending', 'running') and r.video_total is not null
            then jsonb_build_object('done', r.video_done, 'total', r.video_total) end,
          -- The row's re-stitch sets still being made in an R2 space, for the page that hands
          -- them to the member's open Soty (as a Launch's `spaceSets` are, T119).
          'videoSets', case when r.state in ('pending', 'running') then (
            select jsonb_agg(jsonb_build_object(
                'setId', s.id,
                'requestedCount', (private.space_catalog_variant_progress(s.id) ->> 'requestedCount')::integer,
                'registeredCount', (private.space_catalog_variant_progress(s.id) ->> 'registeredCount')::integer
              ) order by s.created_at)
            from private.catalog_generation_intents i
            join private.space_catalog_variant_sets s on s.catalog_intent_id = i.id
            where i.team_id = r.team_id and i.actor_id = a.actor_id
              and i.request_key = 'product-catalog:' || r.child_key
              and s.state = 'preparing') end
        ) order by r.ordinal
      ) from private.quick_catalog_rows r
      left join public.team_product_catalogs c on c.team_id = r.team_id and c.material_id = r.catalog_id
      left join public.team_materials m on m.team_id = r.team_id and m.id = c.material_id
        and m.lifecycle = 'active'
      where r.attempt_id = a.id
    ), '[]'::jsonb) end
  )
  from private.quick_catalog_attempts a where a.id = p_attempt;
$$;
