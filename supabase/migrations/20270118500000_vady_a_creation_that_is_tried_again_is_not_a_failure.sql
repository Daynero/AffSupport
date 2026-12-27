-- Vady: a creation that broke off with a code, and that its row is still trying again, is not a failure.
--
-- Production 2026-12-18 (253bb008, Ksander Alee R2): one quick catalog broke off at 19:19 with
-- INVALID_RESPONSE and the detector reported it at 19:20:01. The row had been settled for a retry
-- (`service_settle_quick_catalog_row`: `p_retry`, `pending` again, up to 24 claims, each a little
-- later); the second claim made the catalog, the creation was `registered` at 19:20:25 and the
-- person had it. The finding was a moment between two attempts.
--
-- `private.vady_check_catalog_creation_failed` (20270118200000) now leaves out an `interrupted`
-- generation with a code while its quick row is `pending` or `running` with claims left. Nothing
-- is hidden for good: when the retries are used up the row is `failed` and the first branch of the
-- check reports it as `quick_row_failed:<code>`; a row nobody serves is closed by the idle limit
-- (20261231938000). A generation without a code keeps its own rules (a pause, an hour).
--
-- Forward-only; see ROLLBACK.md.
begin;

create or replace function private.vady_quick_row_retrying(p_intent uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from private.catalog_generation_intents as intent
    join private.quick_catalog_rows as row_
      on row_.team_id = intent.team_id and 'product-catalog:' || row_.child_key::text = intent.request_key
    where intent.id = p_intent and row_.state in ('pending', 'running') and row_.claims < 24)
$$;

revoke all on function private.vady_quick_row_retrying(uuid) from public, anon, authenticated, service_role;

create or replace function private.vady_check_catalog_creation_failed()
returns table(cause_key text, subject_key text, team_id uuid, evidence jsonb, since timestamptz)
language sql stable security definer set search_path = '' as $$
  with failed as (
    select 'quick_row_failed:' || private.vady_key(q.error_code) as cause, q.team_id,
           q.attempt_id::text || '#' || q.ordinal as id, q.updated_at as at
      from public.analytics_quick_catalog_rows as q
      where q.state = 'failed' and q.updated_at > pg_catalog.clock_timestamp() - interval '24 hours'
        and not (coalesce(q.error_code, '') = any (private.vady_user_failure_codes()))
        and coalesce(q.error_code, '') <> 'AGENT_REQUIRED'
    union all
    select 'generation_interrupted:' || private.vady_key(g.safe_error_code), g.team_id, g.intent_id::text, g.updated_at
      from public.analytics_catalog_generations as g
      where g.state = 'interrupted' and g.updated_at > pg_catalog.clock_timestamp() - interval '24 hours'
        -- No code: paused and due again (waiting for its re-stitched video), until it has stood an hour.
        and not (g.safe_error_code is null and g.created_at > pg_catalog.clock_timestamp() - interval '1 hour')
        and not (coalesce(g.safe_error_code, '') = any (private.vady_user_failure_codes()))
        and not private.vady_closed_for_no_computer(g.intent_id)
        and not private.vady_canceled_by_person(g.intent_id)
        and not (g.safe_error_code is not null and private.vady_quick_row_retrying(g.intent_id))
        and not (g.safe_error_code is null and not private.vady_agent_online(g.team_id)
                 and (exists (select 1 from private.space_catalog_variant_sets as vs
                              where vs.team_id = g.team_id and vs.state = 'preparing')
                      or exists (select 1 from private.catalog_video_sets as ds
                                 where ds.team_id = g.team_id and ds.state not in ('ready', 'canceled'))))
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
