-- Vady: a generation whose source video the person put in the trash is not a failure.
--
-- Production, 2026-12-12 (fleur/catalog-flow/vady-findings-2026-12-12.md #9): two catalog
-- generations of one space ended `interrupted` with `NOT_FOUND` and `next_attempt_at = infinity`
-- because the person trashed the source video a minute or two after asking for the catalog. The
-- error is true and the outcome is what they chose; catalog.creation_failed told the owner about it.
--
-- A generation `interrupted` with safe_error_code NOT_FOUND whose source video
-- (`private.catalog_generation_intents.video_material_id`) is in the library's trash
-- (`public.team_materials.lifecycle = 'trashed'`) is left out of
-- `catalog.creation_failed`. NOT_FOUND with the video in place, any other code, and the failed
-- rows of quick catalogs are reported as before. Everything else in the body is the last
-- definition (20261231925000) unchanged.
--
-- Additive: one `create or replace function` with the same signature. Rollback: ROLLBACK.md.
begin;

create or replace function private.vady_check_catalog_creation_failed()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with failed as (
    select 'quick_row_failed:' || private.vady_key(q.error_code) as cause, q.team_id,
           q.attempt_id::text || '#' || q.ordinal as id, q.updated_at as at
      from public.analytics_quick_catalog_rows as q
      where q.state = 'failed' and q.updated_at > pg_catalog.clock_timestamp() - interval '24 hours'
    union all
    select 'generation_interrupted:' || private.vady_key(g.safe_error_code), g.team_id, g.intent_id::text, g.updated_at
      from public.analytics_catalog_generations as g
      where g.state = 'interrupted' and g.updated_at > pg_catalog.clock_timestamp() - interval '24 hours'
        and not (g.safe_error_code = 'NOT_FOUND'
                 and exists (select 1 from private.catalog_generation_intents as intent
                             join public.team_materials as source
                               on source.id = intent.video_material_id and source.team_id = intent.team_id
                             where intent.id = g.intent_id and source.lifecycle = 'trashed'))
  )
  select f.cause, 'space:' || f.team_id::text, f.team_id,
         jsonb_build_object('ids', (pg_catalog.array_agg(f.id order by f.id))[1:10]),
         min(f.at)
  from failed as f
  group by f.cause, f.team_id
$$;

commit;
