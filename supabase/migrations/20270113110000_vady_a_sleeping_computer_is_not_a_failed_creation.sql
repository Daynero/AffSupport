-- Vady: a creation that waited for a computer that was away is not a failed creation.
--
-- Production 2026-12-17 (46e44087, b83e5bc4, RARA R2): a batch of quick catalogs was started at
-- 16:00 UTC, the member's Mac slept from 16:02 to 18:04 (the agent's journal is silent), and both
-- remaining catalogs were made within three minutes of its waking. In between the server had
-- closed their creations (`no_computer`, AGENT_REQUIRED), and the check reported them twice: as
-- `quick_row_failed:agent_required` and as `generation_interrupted:none`. The owner's rule of
-- 2026-12-12: a switched-off or sleeping computer is not a finding.
--
-- `private.vady_check_catalog_creation_failed` (20270102110000) leaves out:
--   * a quick row ended AGENT_REQUIRED;
--   * a generation the server itself closed for `no_computer`;
--   * a code-less interruption while the space's computer is offline and videos are still being
--     made for it (the condition of catalog.creation_stuck, 20261231996970).
-- A computer that was working all along when the server gave up on it stays reported, by
-- catalog.creation_closed_while_agent_working.
--
-- Forward-only; see ROLLBACK.md.
begin;

-- plpgsql: the check must still run where the closures table is not there (the suite drops it).
create or replace function private.vady_closed_for_no_computer(p_intent uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  if pg_catalog.to_regclass('private.creation_closures') is null then return false; end if;
  return exists (select 1 from private.creation_closures as closure
                 where closure.intent_id = p_intent and closure.reason = 'no_computer'
                   and pg_catalog.to_jsonb(closure) ->> 'reopened_at' is null);
end
$$;

revoke all on function private.vady_closed_for_no_computer(uuid) from public, anon, authenticated, service_role;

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
