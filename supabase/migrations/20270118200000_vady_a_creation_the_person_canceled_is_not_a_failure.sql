-- Vady: a creation the person canceled while it waited for its videos is not a failed creation.
--
-- Production 2026-12-18 (b83e5bc4, DreamTeam R2): a quick catalog of 156 products waited for its
-- three video variations; at 13:43 the person pressed «Cancel» (the attempt's `canceled_at`, the
-- row `canceled`) and started it again. Cancelling ends only the creations nobody has opened
-- (`cancel_quick_catalog_attempt`: reserved, planning, planned); one that already waits for its
-- videos stays `interrupted` without a code, nothing takes it up, and an hour later
-- `catalog.creation_failed` reported it as «broke off without a reason».
--
-- `private.vady_check_catalog_creation_failed` (20270113110000) now leaves out a generation whose
-- quick attempt the person canceled. The intent itself is left as it is: ending it would have to
-- release its variation set, which is not a thing to do from a detector.
--
-- Forward-only; see ROLLBACK.md.
begin;

create function private.vady_canceled_by_person(p_intent uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from private.catalog_generation_intents as intent
    join private.quick_catalog_rows as row_
      on row_.team_id = intent.team_id and 'product-catalog:' || row_.child_key::text = intent.request_key
    join private.quick_catalog_attempts as attempt
      on attempt.id = row_.attempt_id and attempt.team_id = row_.team_id
    where intent.id = p_intent and attempt.canceled_at is not null)
$$;

revoke all on function private.vady_canceled_by_person(uuid) from public, anon, authenticated, service_role;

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
