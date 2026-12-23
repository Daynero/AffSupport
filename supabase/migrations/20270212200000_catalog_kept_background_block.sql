-- Keep the existing wire reason and add the native worker's reported block code when
-- the silent round identifies one active delegation. Older clients ignore the advisory field.
-- No new query against the media/provider and no change to the round's historical outcome.
-- Rollback: restore catalog_video_kept_note from 20270101100000.
create or replace function private.catalog_video_kept_note(p_team uuid, p_catalog uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case
    when a.result = 'partial' and a.actual_changes ->> '_videoKeptReason' = 'PUBLICATION_HELD' then
      jsonb_build_object('reason', 'PUBLICATION_HELD')
    when a.result = 'partial' and a.actual_changes ->> '_videoKeptReason' = 'COMPUTER_SILENT'
      and not (a.trigger_kind = 'schedule' and private.space_is_r2(p_team))
      -- Only while the computer stays silent.
      and not coalesce((
        select private.catalog_executor_last_seen(p_team, n.actor_id, null) > a.ended_at
        from private.catalog_variant_round_snapshots as n where n.attempt_id = a.attempt_id),
        (select private.catalog_executor_last_seen(p_team, private.catalog_r2_round_actor(p_catalog), null) > a.ended_at
          where private.space_is_r2(p_team)),
        false) then
      jsonb_strip_nulls(jsonb_build_object('reason', 'COMPUTER_SILENT',
        'computerSeenAt', a.actual_changes ->> '_computerSeenAt',
        -- An acknowledged native block is more precise than the absence of later contact.
        -- Attribute it only to the round's executor, or an unambiguous active delegation
        -- of its actor when the round had not yet been adopted.
        'blockCode', (select case when count(*) = 1 then min(d.agent_block_code) filter (
          where d.agent_block_at >= coalesce(d.last_claim_at, '-infinity'::timestamptz)) end
          from private.team_recovery_delegations d
          where d.team_id = p_team and d.actor_id = coalesce(
            (select n.actor_id from private.catalog_variant_round_snapshots n where n.attempt_id = a.attempt_id),
            (select private.catalog_r2_round_actor(p_catalog) where private.space_is_r2(p_team)))
          and d.revoked_at is null and d.expires_at > clock_timestamp()
          and (not exists (select 1 from private.catalog_updater_variant_requests r where r.attempt_id = a.attempt_id)
            or d.installation_id = (select r.executor_id from private.catalog_updater_variant_requests r where r.attempt_id = a.attempt_id)))))
  end
  from (select x.attempt_id, x.result, x.actual_changes, x.ended_at, x.trigger_kind
          from public.team_catalog_update_attempts as x
         where x.catalog_material_id = p_catalog and x.team_id = p_team
         order by x.started_at desc limit 1) as a
$$;
revoke all on function private.catalog_video_kept_note(uuid, uuid) from public, anon, authenticated, service_role;
