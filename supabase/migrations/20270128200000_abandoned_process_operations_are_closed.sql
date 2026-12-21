-- A tool run (kind = 'process') whose page went away before the computer took it, or whose computer
-- went away mid-upload, stayed `running` for ever: nothing closed it. On production that was 73
-- rows (26 before the agent took the run, 47 during the upload; the oldest from 16.09), and each
-- one
--   * kept a catalog's video from being replaced (`catalog_video_replacement_blocker` answers
--     'restitch' while a catalog re-stitch operation is pending/running: 33 catalogs on production),
--   * was carried into every tariff pause of its space (`capture_workspace_pause`) and made
--     `apply_tariff_pauses` treat the space as busy,
--   * showed as work in progress to the person who started it.
-- The output name it held is not the problem: the reservation is released lazily 30 minutes after
-- it was taken, and was released for all 73.
--
-- The sweep closes such a run when nothing can still be working on it
-- (`private.process_operation_abandonment` answers that, and is asked twice: when the row is
-- listed and again under the row's lock):
--   * before the agent took it (stage empty / 'awaiting_agent'): 12 hours without a change. The
--     agent's tickets live 6 hours, so after that no agent can pick the run up even if it wanted to;
--   * during the upload (stage 'uploading'): 3 days without a change;
--   * and for both: no live transfer grant, no open R2 upload session for its output
--     (`process_output_<operation>`), no `process_upload_ownership`, no recovery execution fence,
--     no provider result recorded on its intent — each of those is a run that may still be
--     writing, and has its own settling — and not a catalog variant's run or a launch's
--     (`catalog_video_variants`, `space_catalog_variants`, `catalog_generation_intents`,
--     `launch_restitch_preparations`, `team_launch_generation_steps`, or a `catalog-variant:` /
--     `space-variant:` key), whose retries have their own rules.
-- How it is closed follows what the catalog re-stitch already does for a run its browser lost
-- (`service_claim_restitch_job`): a re-stitch run (`catalog_restitch_operations`) is closed as
-- failed, LEASE_EXPIRED, retryable — the state the recovery after a tariff pause understands — and
-- a lease its job still holds is given back to the queue, because `catalog_video_replacement_blocker`
-- reads a leased job as work whatever its expiry. Any other run is closed as canceled, with
-- ABANDONED_BEFORE_AGENT or ABANDONED_DURING_UPLOAD so that analytics tells the two apart. The
-- audit note carries the ABANDONED code in both cases.
-- Nothing is deleted: the row stays, closed, with its reservation released and its grants revoked.
--
-- Rollback: drop the cron job and the functions (supabase/migrations/ROLLBACK.md). Closed rows
-- stay closed; that is the point.

begin;
set local lock_timeout = '5s';

create or replace function private.process_operation_abandonment(p_operation uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case when o.stage = 'uploading' then 'ABANDONED_DURING_UPLOAD'
              else 'ABANDONED_BEFORE_AGENT' end
  from public.team_operations as o
  where o.id = p_operation
    and o.kind = 'process'
    and o.state in ('pending', 'running')
    and o.result_material_id is null
    and (
      (o.stage is null or o.stage = 'awaiting_agent')
        and o.updated_at < pg_catalog.clock_timestamp() - interval '12 hours'
      or o.stage = 'uploading'
        and o.updated_at < pg_catalog.clock_timestamp() - interval '3 days'
    )
    and o.idempotency_key !~ '^(catalog-variant|space-variant):'
    and not exists (
      select 1 from private.team_transfer_grants as g
      where g.operation_id = o.id and g.revoked_at is null
        and g.expires_at > pg_catalog.clock_timestamp()
    )
    and not exists (select 1 from private.process_upload_ownership as w where w.operation_id = o.id)
    and not exists (select 1 from private.team_recovery_execution_fences as f where f.operation_id = o.id)
    and not exists (
      select 1 from private.team_operation_intents as i
      where i.operation_id = o.id and i.provider_result_id is not null
    )
    and not exists (
      select 1 from public.space_uploads as u
      where u.team_id = o.team_id
        and u.idempotency_key = 'process_output_' || o.id::text
        and u.state in ('open', 'completing')
    )
    and not exists (select 1 from private.catalog_video_variants as v where v.operation_id = o.id)
    and not exists (select 1 from private.catalog_video_variant_attempts as a where a.operation_id = o.id)
    and not exists (select 1 from private.space_catalog_variants as s where s.operation_id = o.id)
    and not exists (select 1 from private.catalog_generation_intents as c where c.operation_id = o.id)
    and not exists (select 1 from private.launch_restitch_preparations as l where l.operation_id = o.id)
    and not exists (select 1 from public.team_launch_generation_steps as t where t.team_operation_id = o.id)
$$;

create or replace function private.settle_abandoned_process_operations(p_limit integer default 100)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  v_code text;
  v_restitch boolean;
  v_closed integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  for r in
    select o.id, o.team_id, o.actor_id
    from public.team_operations as o
    where o.kind = 'process'
      and o.state in ('pending', 'running')
      and o.updated_at < pg_catalog.clock_timestamp() - interval '12 hours'
      and private.process_operation_abandonment(o.id) is not null
      and not private.settle_row_deferred('abandoned_process_operation', o.id)
    order by o.updated_at
    limit p_limit
  loop
    begin
      -- Under the row's lock the answer is asked again: a grant, an upload session or a variant
      -- link written since the list was drawn holds a share lock on this row (its foreign key),
      -- so a row any of them is touching is skipped here, and one they finished is seen.
      perform 1 from public.team_operations as o where o.id = r.id for update skip locked;
      if not found then
        continue;
      end if;
      v_code := private.process_operation_abandonment(r.id);
      if v_code is null then
        continue;
      end if;
      v_restitch := exists (
        select 1 from private.catalog_restitch_operations as h where h.operation_id = r.id
      );
      update public.team_operations as o
      set state = case when v_restitch then 'failed' else 'canceled' end,
          stage = case when v_restitch then 'failed' else 'canceled' end,
          reservation_released_at = coalesce(o.reservation_released_at, pg_catalog.clock_timestamp()),
          finished_at = pg_catalog.clock_timestamp(),
          error_code = case when v_restitch then 'LEASE_EXPIRED' else v_code end,
          retryable = v_restitch,
          updated_at = pg_catalog.clock_timestamp()
      where o.id = r.id;
      update private.team_transfer_grants as g
      set revoked_at = pg_catalog.clock_timestamp()
      where g.operation_id = r.id and g.revoked_at is null;
      if v_restitch then
        -- The job still pointing at this run holds a lease nobody renews; the blocker reads a
        -- leased job as work whatever its expiry.
        update private.catalog_restitch_jobs as j
        set state = 'queued',
            lease_owner = null,
            operation_id = null,
            lease_token_hash = null,
            lease_expires_at = null,
            last_error_code = 'LEASE_EXPIRED'
        where j.operation_id = r.id
          and j.state = 'leased'
          and j.lease_expires_at <= pg_catalog.clock_timestamp();
      end if;
      perform private.record_team_audit(
        r.team_id, r.actor_id,
        case when v_restitch then 'operation.failed' else 'operation.canceled' end,
        pg_catalog.jsonb_build_object(
          'operation_id', r.id,
          'state', case when v_restitch then 'failed' else 'canceled' end,
          'note', v_code
        ),
        case when v_restitch then 'failed' else 'canceled' end,
        case when v_restitch then 'LEASE_EXPIRED' else v_code end
      );
      perform private.clear_settle_row_failure('abandoned_process_operation', r.id);
      v_closed := v_closed + 1;
    exception when others then
      perform private.note_settle_row_failure('abandoned_process_operation', r.id, sqlstate, sqlerrm);
    end;
  end loop;
  return v_closed;
end;
$$;

revoke all on function private.process_operation_abandonment(uuid)
  from public, anon, authenticated, service_role;
revoke all on function private.settle_abandoned_process_operations(integer)
  from public, anon, authenticated, service_role;

select cron.schedule(
  'soty-abandoned-process-operations', '*/10 * * * *',
  $cron$select private.settle_abandoned_process_operations()$cron$
);

-- What production already holds.
select private.settle_abandoned_process_operations(500);

commit;
