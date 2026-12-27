-- Vady 2026-12-13 (b83e5bc4, Ksander Alee R2): a creation that waits for its re-stitched video is
-- checkpointed `interrupted` with no code and resumed every 30 s (catalog-durable.ts). The check
-- counted it at once, so a pass that met a creation in its first two minutes told the owner it
-- «breaks off without a reason» (intent 205e6bfd registered 100 s later). A code-less interruption
-- is now a failure only once the creation is over an hour old; a coded one is, as before, at once.
-- The function is 20261231996970's with that one condition. Forward-only; see ROLLBACK.md.
create or replace function private.vady_check_catalog_creation_failed()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with failed as (
    select 'quick_row_failed:' || private.vady_key(q.error_code) as cause, q.team_id,
           q.attempt_id::text || '#' || q.ordinal as id, q.updated_at as at
      from public.analytics_quick_catalog_rows as q
      where q.state = 'failed' and q.updated_at > pg_catalog.clock_timestamp() - interval '24 hours'
        and not (coalesce(q.error_code, '') = any (private.vady_user_failure_codes()))
    union all
    select 'generation_interrupted:' || private.vady_key(g.safe_error_code), g.team_id, g.intent_id::text, g.updated_at
      from public.analytics_catalog_generations as g
      where g.state = 'interrupted' and g.updated_at > pg_catalog.clock_timestamp() - interval '24 hours'
        -- No code: paused and due again (waiting for its re-stitched video), until it has stood an hour.
        and not (g.safe_error_code is null and g.created_at > pg_catalog.clock_timestamp() - interval '1 hour')
        and not (coalesce(g.safe_error_code, '') = any (private.vady_user_failure_codes()))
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
