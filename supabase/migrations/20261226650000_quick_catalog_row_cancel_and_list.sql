-- 079 US2.6: one row of quick catalogs can be taken away on its own; what it made goes to
-- the cleanup queue like a canceled attempt's. US1.9: the person's quick-catalog batches are
-- listed as one entry each among the launches.

alter table private.quick_catalog_rows add column if not exists canceled_at timestamptz;

-- A link is handed out only for a row that is ready; a canceled row keeps its catalog id for
-- the cleanup but no longer offers the link.
create or replace function private.quick_catalog_receipt(p_attempt uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', a.id, 'attemptKey', a.attempt_key, 'canceled', a.canceled_at is not null,
    'rows', case when a.canceled_at is not null then '[]'::jsonb else coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'ordinal', r.ordinal, 'state', r.state, 'catalogId', r.catalog_id, 'errorCode', r.error_code,
          'name', m.name, 'url', case when m.id is not null and r.state = 'ready' then c.sheet_url end
        ) order by r.ordinal
      ) from private.quick_catalog_rows r
      left join public.team_product_catalogs c on c.team_id = r.team_id and c.material_id = r.catalog_id
      left join public.team_materials m on m.team_id = r.team_id and m.id = c.material_id
        and m.lifecycle = 'active'
      where r.attempt_id = a.id
    ), '[]'::jsonb) end
  )
  from private.quick_catalog_attempts a where a.id = p_attempt;
$$;

create function public.cancel_quick_catalog_row(
  p_team uuid, p_attempt_key uuid, p_ordinal integer, p_expected_actor uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  attempt private.quick_catalog_attempts%rowtype;
  target private.quick_catalog_rows%rowtype;
begin
  perform private.launch_access(p_team, 'upload');
  if actor is distinct from p_expected_actor then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_attempt_key is null or p_ordinal is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_team::text || actor::text || p_attempt_key::text || 'quick-catalog', 0)
  );
  select * into attempt from private.quick_catalog_attempts
    where team_id = p_team and actor_id = actor and attempt_key = p_attempt_key;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  select * into target from private.quick_catalog_rows
    where attempt_id = attempt.id and ordinal = p_ordinal for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  -- A running row finishes its step first; its settle (or the expired lease) ends it canceled.
  update private.quick_catalog_rows
    set canceled_at = coalesce(canceled_at, clock_timestamp()),
        state = case when state = 'running' then state else 'canceled' end,
        updated_at = clock_timestamp()
    where attempt_id = attempt.id and ordinal = p_ordinal;
  update private.catalog_generation_intents
    set state = 'canceled'
    where team_id = attempt.team_id and actor_id = attempt.actor_id
      and request_key = 'product-catalog:' || target.child_key
      and state in ('reserved', 'planning', 'planned');
  return private.quick_catalog_receipt(attempt.id);
end;
$$;

revoke all on function public.cancel_quick_catalog_row(uuid, uuid, integer, uuid) from public, anon;
grant execute on function public.cancel_quick_catalog_row(uuid, uuid, integer, uuid) to authenticated;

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
  select coalesce(a.canceled_at, r.canceled_at) into canceled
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
  update private.quick_catalog_rows r
    set state = 'failed', error_code = coalesce(r.error_code, 'LAUNCH_RESULT_UNCERTAIN'),
        lease_owner = null, lease_until = null, updated_at = clock_timestamp()
    where r.state in ('pending', 'running') and r.claims >= 24 and r.canceled_at is null
      and (r.lease_until is null or r.lease_until <= clock_timestamp());
  update private.quick_catalog_rows r
    set state = 'canceled', lease_owner = null, lease_until = null, updated_at = clock_timestamp()
    from private.quick_catalog_attempts a
    where a.id = r.attempt_id and (a.canceled_at is not null or r.canceled_at is not null)
      and r.state in ('pending', 'running')
      and (r.lease_until is null or r.lease_until <= clock_timestamp());
  with due as (
      select r.attempt_id, r.ordinal
      from private.quick_catalog_rows r
      join private.quick_catalog_attempts a on a.id = r.attempt_id
      where a.canceled_at is null and r.canceled_at is null
        and (p_attempt is null or a.id = p_attempt)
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

create or replace function public.service_settle_quick_catalog_row(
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
      error_code = case when catalog is not null then null else coalesce(p_code, 'LAUNCH_RESULT_UNCERTAIN') end,
      next_attempt_at = clock_timestamp() + make_interval(secs => least(900, 12 * row_record.claims)),
      lease_owner = null, lease_until = null, updated_at = clock_timestamp()
  where attempt_id = p_attempt and ordinal = p_ordinal;
  return true;
end;
$$;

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
    where (a.canceled_at is not null or r.canceled_at is not null)
      and m.connection_id is null and m.lifecycle = 'active'
    order by coalesce(a.canceled_at, r.canceled_at), m.id
    for update of m skip locked limit p_limit
  loop
    update public.team_materials
    set lifecycle = 'trashed', trashed_at = clock_timestamp(), placement_state = 'ready'
    where team_id = target.team_id and id = target.id and lifecycle = 'active';

    removed := removed + private.space_trash_delete(
      target.team_id, array[target.id], 'trash_emptied'
    );
    perform private.space_content_changed(target.team_id, null);
  end loop;
  return removed;
end;
$$;

create index if not exists quick_catalog_attempts_actor_recent
  on private.quick_catalog_attempts(team_id, actor_id, created_at desc, id desc);

-- One entry per batch the person made in this space, newest first, for the launches list.
create function public.list_quick_catalog_attempts(
  p_team uuid, p_limit integer default 10, p_before timestamptz default null, p_before_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  page jsonb;
  more boolean;
begin
  perform private.launch_access(p_team, 'view');
  if p_limit is null or p_limit not between 1 and 50
     or (p_before is null) <> (p_before_id is null) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  with listed as (
    select a.id, a.attempt_key, a.created_at,
      count(*) filter (where r.state <> 'canceled') as total,
      count(*) filter (where r.state = 'ready') as ready,
      count(*) filter (where r.state = 'failed') as failed,
      count(*) filter (where r.state in ('pending', 'running')) as active
    from private.quick_catalog_attempts a
    join private.quick_catalog_rows r on r.attempt_id = a.id and r.team_id = a.team_id
    where a.team_id = p_team and a.actor_id = actor and a.canceled_at is null
      and (p_before is null or (a.created_at, a.id) < (p_before, p_before_id))
    group by a.id
    having count(*) filter (where r.state <> 'canceled') > 0
    order by a.created_at desc, a.id desc
    limit p_limit + 1
  ), numbered as (
    select listed.*, row_number() over (order by created_at desc, id desc) as n from listed
  )
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'attemptKey', attempt_key, 'createdAt', created_at,
      'total', total, 'ready', ready, 'failed', failed, 'active', active
    ) order by n) filter (where n <= p_limit), '[]'::jsonb),
    count(*) > p_limit
  into page, more
  from numbered;
  if not more then
    return jsonb_build_object('items', page, 'next', null);
  end if;
  return jsonb_build_object('items', page, 'next', jsonb_build_object(
    'createdAt', page->(jsonb_array_length(page) - 1)->>'createdAt',
    'id', page->(jsonb_array_length(page) - 1)->>'id'));
end;
$$;

revoke all on function public.list_quick_catalog_attempts(uuid, integer, timestamptz, uuid) from public, anon;
grant execute on function public.list_quick_catalog_attempts(uuid, integer, timestamptz, uuid) to authenticated;
