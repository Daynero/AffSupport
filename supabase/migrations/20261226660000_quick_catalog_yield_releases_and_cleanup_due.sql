-- 079, beta round 2 (2026-12-02):
-- * A quick row that stopped because its videos' R2 copies were not ready kept the creation's
--   lease for its full 3 minutes, so the passes the ready copies woke found it held
--   (GROUP_RECONCILING) and a new-video row took ~4 minutes. The step that yields for copies
--   now gives the lease back, as a Launch does (service_yield_launch_generation).
-- * A canceled row's catalog waited for a cleanup that nothing dispatched: the cleanup runs in
--   the recovery pass, and "recovery due" never counted it.

drop function public.service_settle_quick_catalog_row(uuid, integer, uuid, text, boolean, boolean);

-- p_release_intent: only the pass that itself held the creation and stopped for copies may give
-- the lease back; a pass refused because another one holds it (GROUP_RECONCILING) must not.
create function public.service_settle_quick_catalog_row(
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
    update private.quick_catalog_rows
    set state = 'pending', claims = greatest(0, claims - 1),
        next_attempt_at = clock_timestamp() + interval '15 seconds',
        lease_owner = null, lease_until = null, updated_at = clock_timestamp()
    where attempt_id = p_attempt and ordinal = p_ordinal;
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

-- What the cleanup can act on: a canceled attempt's or row's catalog that is still active in
-- an R2 space. The same shape as service_clean_canceled_quick_r2_catalogs, asked for one row.
create function private.quick_catalog_cleanup_due()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from private.quick_catalog_attempts a
    join private.quick_catalog_rows r on r.attempt_id = a.id and r.team_id = a.team_id
    join private.catalog_generation_intents i on i.team_id = a.team_id and i.actor_id = a.actor_id
      and i.request_key = 'product-catalog:' || r.child_key and i.state = 'registered'
    join public.team_product_catalogs c on c.team_id = i.team_id
      and c.material_id = case
        when i.result#>>'{catalog,materialId}' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (i.result#>>'{catalog,materialId}')::uuid
      end
    join public.team_materials m on m.id = c.material_id and m.team_id = c.team_id
    join public.teams t on t.id = m.team_id and t.storage_backend = 'r2'
    where (a.canceled_at is not null or r.canceled_at is not null)
      and m.connection_id is null and m.lifecycle = 'active'
  )
$$;

revoke all on function private.quick_catalog_cleanup_due() from public, anon, authenticated, service_role;

create or replace function private.launch_catalog_recovery_due()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.launch_catalog_recovery_due_before_quick_wake()
    or exists (
      select 1 from private.quick_catalog_rows r
       where r.state in ('pending', 'running')
         and r.next_attempt_at <= clock_timestamp()
         and (r.lease_until is null or r.lease_until <= clock_timestamp())
    )
    or private.quick_catalog_cleanup_due()
$$;

-- Canceled rows' indexed path for the checks above.
create index if not exists quick_catalog_rows_canceled
  on private.quick_catalog_rows(attempt_id) where canceled_at is not null;
create index if not exists quick_catalog_attempts_canceled
  on private.quick_catalog_attempts(id) where canceled_at is not null;
