-- Quick catalogs wait less for an R2 copy of a video (owner, 2026-12-05: «дуже довго створення …
-- без зашивки то взагалі майже миттєво має бути»).
--
-- A row that reached its video links before the space's public copy of the video was ready
-- yields and comes back later. It came back 15 s later, and only when something claimed it —
-- the minute cron, in practice, so a batch of rows whose links all existed took minutes. The
-- request that admits a batch now keeps making its rows (drive-ops drainQuickCatalogs) and asks
-- again every two seconds while one waits; this puts a copy wait 3 s out so that asking finds
-- it. Waits for re-stitched variations and for another pass holding the group keep 15 s.
--
-- The function body is 20261226710000's with that one case added; same signature, same grants.
-- Forward-only; the reverse step is in ROLLBACK.md.

create or replace function public.service_settle_quick_catalog_row(
  p_attempt uuid, p_ordinal integer, p_owner uuid, p_code text, p_retry boolean,
  p_yield boolean default false, p_release_intent boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  attempt private.quick_catalog_attempts%rowtype;
  row_record private.quick_catalog_rows%rowtype;
  catalog uuid;
  canceled boolean;
  copy_turned_ready boolean;
begin
  select * into attempt from private.quick_catalog_attempts where id = p_attempt for update;
  select * into row_record from private.quick_catalog_rows
    where attempt_id = p_attempt and ordinal = p_ordinal for update;
  if row_record.state is distinct from 'running' or row_record.lease_owner is distinct from p_owner then
    return false;
  end if;
  if p_code is not null and not exists(select 1 from public.team_error_codes where code = p_code) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  canceled := attempt.canceled_at is not null or row_record.canceled_at is not null;

  if coalesce(p_yield, false) and coalesce(p_release_intent, false) then
    update private.catalog_generation_intents
      set lease_expires_at = clock_timestamp(), updated_at = clock_timestamp()
      where team_id = attempt.team_id and actor_id = attempt.actor_id
        and request_key = 'product-catalog:' || row_record.child_key
        and lease_expires_at > clock_timestamp();
  end if;

  select c.material_id into catalog
    from private.catalog_generation_intents i
    join public.team_product_catalogs c on c.team_id = i.team_id
      and c.material_id = case
        when i.result#>>'{catalog,materialId}' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (i.result#>>'{catalog,materialId}')::uuid
      end
    where i.team_id = attempt.team_id and i.actor_id = attempt.actor_id
      and i.request_key = 'product-catalog:' || row_record.child_key and i.state = 'registered';

  if catalog is null and not canceled and coalesce(p_yield, false) then
    -- The claim stamped updated_at; a copy ready since then is the wake this row missed
    -- while it held its lease.
    copy_turned_ready := exists (
      select 1 from private.catalog_video_r2_copies c
       where c.team_id = attempt.team_id and c.state = 'ready'
         and c.ready_at >= row_record.updated_at
    );
    update private.quick_catalog_rows
    set state = 'pending', claims = greatest(0, claims - 1),
        -- A row that stopped for an R2 copy of its video is due again in 3 s, not 15: the copy is
        -- a server-side copy that takes seconds, and the request that admitted the batch keeps
        -- asking (drive-ops drainQuickCatalogs). Waits for re-stitched variations stay at 15 s.
        next_attempt_at = case when copy_turned_ready then clock_timestamp()
                               when coalesce(p_release_intent, false)
                                 then clock_timestamp() + interval '3 seconds'
                               else clock_timestamp() + interval '15 seconds' end,
        lease_owner = null, lease_until = null, updated_at = clock_timestamp()
    where attempt_id = p_attempt and ordinal = p_ordinal;
    if copy_turned_ready then
      -- Never let a wake fail the settle that asked for it.
      begin
        perform private.invoke_catalog_updater_worker();
      exception when others then null;
      end;
    end if;
    return true;
  end if;

  update private.quick_catalog_rows
  set state = case
        when canceled then 'canceled'
        when catalog is not null then 'ready'
        when coalesce(p_retry, false) and row_record.claims < 24 then 'pending'
        else 'failed'
      end,
      catalog_id = catalog,
      error_code = case
        when catalog is not null or canceled then null
        else coalesce(p_code, 'LAUNCH_RESULT_UNCERTAIN')
      end,
      next_attempt_at = clock_timestamp() + make_interval(secs => least(900, 12 * row_record.claims)),
      lease_owner = null, lease_until = null, updated_at = clock_timestamp()
  where attempt_id = p_attempt and ordinal = p_ordinal;
  return true;
end;
$$;
revoke all on function public.service_settle_quick_catalog_row(uuid, integer, uuid, text, boolean, boolean, boolean)
  from public, anon, authenticated;
grant execute on function public.service_settle_quick_catalog_row(uuid, integer, uuid, text, boolean, boolean, boolean)
  to service_role;
