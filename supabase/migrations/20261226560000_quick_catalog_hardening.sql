-- 079 review of 20261226530000: quick catalogs that are canceled, yield or keep failing
-- must all reach a final state, and their lookups must use the catalogs' keys.

-- A trashed folder confirms its bulk-trash items by material; without this every trashed
-- row scanned the whole table.
create index if not exists team_bulk_trash_items_material
  on private.team_bulk_trash_items(material_id);

-- Only unopened work is refused after a cancel. A creation that already started (it may
-- hold a sheet or copies) is let through to its end, so recovery finishes it and the
-- cleanup below removes what it made; refusing it left the intent deferred forever.
create or replace function private.guard_quick_catalog_intent()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  canceled timestamptz;
begin
  if new.request_key !~ '^product-catalog:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return new;
  end if;
  if tg_op = 'UPDATE' and (
    new.fence is not distinct from old.fence
    or new.state = 'canceled'
    or old.state not in ('reserved', 'planning', 'planned')
  ) then
    return new;
  end if;
  select a.canceled_at into canceled
    from private.quick_catalog_attempts a
    join private.quick_catalog_rows r on r.attempt_id = a.id and r.team_id = a.team_id
    where a.team_id = new.team_id and a.actor_id = new.actor_id
      and r.child_key = substring(new.request_key from 17)::uuid
    for share of a;
  if canceled is not null then
    raise exception 'PROCESS_CANCELED' using errcode = '55000';
  end if;
  return new;
end;
$$;

create or replace function public.cancel_quick_catalog_attempt(p_team uuid, p_attempt_key uuid, p_expected_actor uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  attempt private.quick_catalog_attempts%rowtype;
begin
  perform private.launch_access(p_team, 'upload');
  if actor is distinct from p_expected_actor then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_attempt_key is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_team::text || actor::text || p_attempt_key::text || 'quick-catalog', 0)
  );
  insert into private.quick_catalog_attempts(team_id, actor_id, attempt_key, canceled_at)
    values (p_team, actor, p_attempt_key, clock_timestamp())
    on conflict (team_id, actor_id, attempt_key) do update
      set canceled_at = coalesce(quick_catalog_attempts.canceled_at, excluded.canceled_at)
    returning * into attempt;

  update private.quick_catalog_rows
    set state = 'canceled', updated_at = clock_timestamp()
    where attempt_id = attempt.id and state = 'pending';
  -- Unopened creations end here; recovery would otherwise list them and defer forever.
  update private.catalog_generation_intents i
    set state = 'canceled'
    from private.quick_catalog_rows r
    where r.attempt_id = attempt.id
      and i.team_id = attempt.team_id and i.actor_id = attempt.actor_id
      and i.request_key = 'product-catalog:' || r.child_key
      and i.state in ('reserved', 'planning', 'planned');
  return private.quick_catalog_receipt(attempt.id);
end;
$$;

create or replace function public.service_claim_quick_catalog_rows(p_owner uuid, p_limit integer, p_attempt uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  receipt jsonb;
begin
  if p_owner is null or p_limit is null or p_limit not between 1 and 4 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- A worker that dies before settling never reaches the settle cap: its rows end here.
  update private.quick_catalog_rows r
    set state = 'failed', error_code = coalesce(r.error_code, 'LAUNCH_RESULT_UNCERTAIN'),
        lease_owner = null, lease_until = null, updated_at = clock_timestamp()
    where r.state in ('pending', 'running') and r.claims >= 24
      and (r.lease_until is null or r.lease_until <= clock_timestamp());
  -- A canceled attempt's rows whose worker vanished leave the due index too.
  update private.quick_catalog_rows r
    set state = 'canceled', lease_owner = null, lease_until = null, updated_at = clock_timestamp()
    from private.quick_catalog_attempts a
    where a.id = r.attempt_id and a.canceled_at is not null
      and r.state in ('pending', 'running')
      and (r.lease_until is null or r.lease_until <= clock_timestamp());
  with due as (
      select r.attempt_id, r.ordinal
      from private.quick_catalog_rows r
      join private.quick_catalog_attempts a on a.id = r.attempt_id
      where a.canceled_at is null and (p_attempt is null or a.id = p_attempt)
        and r.state in ('pending', 'running')
        and r.next_attempt_at <= clock_timestamp()
        and (r.lease_until is null or r.lease_until <= clock_timestamp())
      order by r.next_attempt_at, r.attempt_id, r.ordinal
      for update of r skip locked limit p_limit
    ), claimed as (
      update private.quick_catalog_rows r
      set state = 'running', claims = claims + 1, updated_at = clock_timestamp(),
          lease_owner = p_owner, lease_until = clock_timestamp() + interval '180 seconds'
      from due
      where r.attempt_id = due.attempt_id and r.ordinal = due.ordinal
      returning r.*
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'attemptId', c.attempt_id, 'ordinal', c.ordinal, 'actorId', a.actor_id,
      'request', c.request || jsonb_build_object('idempotencyKey', 'product-catalog:' || c.child_key)
    )), '[]'::jsonb) into receipt
    from claimed c join private.quick_catalog_attempts a on a.id = c.attempt_id;
  return receipt;
end;
$$;

drop function public.service_settle_quick_catalog_row(uuid, integer, uuid, text, boolean);

-- p_yield: the step stopped to wait (video copies, another pass holding the creation). It
-- comes back in 15 s and does not spend one of the 24 claims.
create function public.service_settle_quick_catalog_row(
  p_attempt uuid, p_ordinal integer, p_owner uuid, p_code text, p_retry boolean,
  p_yield boolean default false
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

  select c.material_id into catalog
    from private.catalog_generation_intents i
    join public.team_product_catalogs c on c.team_id = i.team_id
      and c.material_id = case
        when i.result#>>'{catalog,materialId}' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (i.result#>>'{catalog,materialId}')::uuid
      end
    where i.team_id = attempt.team_id and i.actor_id = attempt.actor_id
      and i.request_key = 'product-catalog:' || row_record.child_key and i.state = 'registered';

  if catalog is null and attempt.canceled_at is null and coalesce(p_yield, false) then
    update private.quick_catalog_rows
    set state = 'pending', claims = greatest(0, claims - 1),
        next_attempt_at = clock_timestamp() + interval '15 seconds',
        lease_owner = null, lease_until = null, updated_at = clock_timestamp()
    where attempt_id = p_attempt and ordinal = p_ordinal;
    return true;
  end if;

  update private.quick_catalog_rows
  set state = case
        when attempt.canceled_at is not null then 'canceled'
        when catalog is not null then 'ready'
        when coalesce(p_retry, false) and row_record.claims < 24 then 'pending'
        else 'failed'
      end,
      catalog_id = catalog,
      error_code = case when catalog is not null then null else coalesce(p_code, 'LAUNCH_RESULT_UNCERTAIN') end,
      next_attempt_at = clock_timestamp() + make_interval(secs => least(900, 12 * row_record.claims)),
      lease_owner = null, lease_until = null, updated_at = clock_timestamp()
  where attempt_id = p_attempt and ordinal = p_ordinal;
  return true;
end;
$$;

revoke all on function public.service_settle_quick_catalog_row(uuid, integer, uuid, text, boolean, boolean)
  from public, anon, authenticated;
grant execute on function public.service_settle_quick_catalog_row(uuid, integer, uuid, text, boolean, boolean)
  to service_role;

-- Only catalogs still active are cleaned: one that space_trash_delete must keep (a task
-- still references it) stays in the trash and no longer holds a place in every pass.
create or replace function public.service_clean_canceled_quick_r2_catalogs(p_limit integer default 20)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  target record;
  removed integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 20 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  for target in
    select m.id, m.team_id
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
    where a.canceled_at is not null and m.connection_id is null and m.lifecycle = 'active'
    order by a.canceled_at, m.id
    for update of m skip locked limit p_limit
  loop
    update public.team_materials
    set lifecycle = 'trashed', trashed_at = clock_timestamp(), placement_state = 'ready'
    where team_id = target.team_id and id = target.id and lifecycle = 'active';

    removed := removed + private.space_trash_delete(
      target.team_id, array[target.id], 'trash_emptied'
    );
    -- Listings and usage of the space follow the change even when the row had to stay.
    perform private.space_content_changed(target.team_id, null);
  end loop;
  return removed;
end;
$$;
