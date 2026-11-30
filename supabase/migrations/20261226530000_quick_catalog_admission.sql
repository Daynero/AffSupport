create table private.quick_catalog_attempts (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  actor_id uuid not null references auth.users(id),
  attempt_key uuid not null,
  command_digest text,
  created_at timestamptz not null default clock_timestamp(),
  canceled_at timestamptz,
  unique (team_id, actor_id, attempt_key),
  unique (id, team_id)
);

create table private.quick_catalog_rows (
  attempt_id uuid not null,
  team_id uuid not null,
  ordinal integer not null check (ordinal between 1 and 100),
  child_key uuid not null default gen_random_uuid(),
  request jsonb not null check (jsonb_typeof(request) = 'object'),
  state text not null default 'pending' check (state in ('pending','running','ready','failed','canceled')),
  catalog_id uuid,
  error_code text,
  lease_owner uuid,
  lease_until timestamptz,
  next_attempt_at timestamptz not null default clock_timestamp(),
  claims integer not null default 0,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (attempt_id, ordinal),
  unique (child_key),
  foreign key (attempt_id, team_id) references private.quick_catalog_attempts(id, team_id) on delete cascade
);

alter table private.quick_catalog_attempts enable row level security;
alter table private.quick_catalog_attempts force row level security;
alter table private.quick_catalog_rows enable row level security;
alter table private.quick_catalog_rows force row level security;
revoke all on private.quick_catalog_attempts, private.quick_catalog_rows
  from public, anon, authenticated, service_role;
create trigger task_cleanup_reference_fence before insert or update on private.quick_catalog_rows
  for each row execute function private.guard_task_cleanup_reference();

create index quick_catalog_rows_due on private.quick_catalog_rows(next_attempt_at)
  where state in ('pending', 'running');

create function private.quick_catalog_receipt(p_attempt uuid)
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
          'name', m.name, 'url', case when m.id is not null then c.sheet_url end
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

create function public.service_admit_quick_catalogs(
  p_team uuid, p_actor uuid, p_attempt_key uuid, p_requests jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  attempt private.quick_catalog_attempts%rowtype;
  digest text;
begin
  if p_actor is null or not private.can(p_team, 'view', p_actor)
     or not private.can(p_team, 'upload', p_actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_attempt_key is null or jsonb_typeof(p_requests) is distinct from 'array'
     or octet_length(p_requests::text) > 1048576 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if jsonb_array_length(p_requests) not between 1 and 100 or exists (
    select 1 from jsonb_array_elements(p_requests) as request
    where jsonb_typeof(request) is distinct from 'object'
       or octet_length(request::text) > 16384
       or request->>'teamId' is distinct from p_team::text
       or request ?| array['idempotencyKey', 'replacesMaterialId', 'restitchOperationId']
  ) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  digest := encode(extensions.digest(p_requests::text, 'sha256'), 'hex');
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_team::text || p_actor::text || p_attempt_key::text || 'quick-catalog', 0)
  );
  select * into attempt from private.quick_catalog_attempts
    where team_id = p_team and actor_id = p_actor and attempt_key = p_attempt_key;
  if found then
    if attempt.command_digest is not null and attempt.command_digest <> digest then
      raise exception 'REQUEST_REUSE_CONFLICT' using errcode = '40001';
    end if;
    return private.quick_catalog_receipt(attempt.id);
  end if;

  insert into private.quick_catalog_attempts(team_id, actor_id, attempt_key, command_digest)
    values (p_team, p_actor, p_attempt_key, digest)
    returning * into attempt;
  insert into private.quick_catalog_rows(attempt_id, team_id, ordinal, request)
    select attempt.id, p_team, ordinal::integer, request
    from jsonb_array_elements(p_requests) with ordinality as rows(request, ordinal);
  return private.quick_catalog_receipt(attempt.id);
end;
$$;

create function public.get_quick_catalog_attempt(p_team uuid, p_attempt_key uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.launch_access(p_team, 'view');
  return private.quick_catalog_receipt((
    select a.id from private.quick_catalog_attempts a
    where a.team_id = p_team and a.actor_id = auth.uid() and a.attempt_key = p_attempt_key
  ));
end;
$$;

revoke all on function private.quick_catalog_receipt(uuid) from public, anon, authenticated, service_role;
revoke all on function public.service_admit_quick_catalogs(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.service_admit_quick_catalogs(uuid, uuid, uuid, jsonb) to service_role;
revoke all on function public.get_quick_catalog_attempt(uuid, uuid) from public, anon;
grant execute on function public.get_quick_catalog_attempt(uuid, uuid) to authenticated;

create function public.service_claim_quick_catalog_rows(p_owner uuid, p_limit integer, p_attempt uuid default null)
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

create function public.service_settle_quick_catalog_row(
  p_attempt uuid, p_ordinal integer, p_owner uuid, p_code text, p_retry boolean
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

  select (i.result#>>'{catalog,materialId}')::uuid into catalog
    from private.catalog_generation_intents i
    join public.team_product_catalogs c on c.team_id = i.team_id
      and c.material_id::text = i.result#>>'{catalog,materialId}'
    where i.team_id = attempt.team_id and i.actor_id = attempt.actor_id
      and i.request_key = 'product-catalog:' || row_record.child_key and i.state = 'registered';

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

revoke all on function public.service_claim_quick_catalog_rows(uuid, integer, uuid),
  public.service_settle_quick_catalog_row(uuid, integer, uuid, text, boolean)
  from public, anon, authenticated;
grant execute on function public.service_claim_quick_catalog_rows(uuid, integer, uuid),
  public.service_settle_quick_catalog_row(uuid, integer, uuid, text, boolean) to service_role;

create view public.analytics_quick_catalog_rows with (security_barrier = true) as
select a.id as attempt_id, a.team_id, a.actor_id, a.attempt_key, a.created_at, a.canceled_at,
  r.ordinal, r.child_key, r.state, r.catalog_id, r.error_code, r.claims, r.next_attempt_at, r.updated_at
from private.quick_catalog_attempts a
left join private.quick_catalog_rows r on r.attempt_id = a.id and r.team_id = a.team_id;

revoke all on public.analytics_quick_catalog_rows from public, anon, authenticated, service_role;
do $$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_quick_catalog_rows to wishly_analytics_ro;
  end if;
end;
$$;

create function public.cancel_quick_catalog_attempt(p_team uuid, p_attempt_key uuid, p_expected_actor uuid)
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
  return private.quick_catalog_receipt(attempt.id);
end;
$$;

revoke all on function public.cancel_quick_catalog_attempt(uuid, uuid, uuid) from public, anon;
grant execute on function public.cancel_quick_catalog_attempt(uuid, uuid, uuid) to authenticated;

-- Reject an unopened or newly leased child after cancellation. Work that was
-- already dispatched may still persist its outcome for reconciliation.
create function private.guard_quick_catalog_intent()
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
  if tg_op = 'UPDATE' and (new.fence is not distinct from old.fence or new.state = 'canceled') then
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

revoke all on function private.guard_quick_catalog_intent() from public, anon, authenticated, service_role;
create trigger guard_quick_catalog_intent
  before insert or update on private.catalog_generation_intents
  for each row execute function private.guard_quick_catalog_intent();

create function public.service_clean_canceled_quick_r2_catalogs(p_limit integer default 20)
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
      and c.material_id::text = i.result#>>'{catalog,materialId}'
    join public.team_materials m on m.id = c.material_id and m.team_id = c.team_id
    join public.teams t on t.id = m.team_id and t.storage_backend = 'r2'
    where a.canceled_at is not null and m.connection_id is null
    order by a.canceled_at, m.id
    for update of m skip locked limit p_limit
  loop
    update public.team_materials
    set lifecycle = 'trashed', trashed_at = clock_timestamp(), placement_state = 'ready'
    where team_id = target.team_id and id = target.id and lifecycle = 'active';

    -- Use the storage sweeper's reference checks and feed deletion journal. The
    -- creative material is never a target of this operation.
    removed := removed + private.space_trash_delete(
      target.team_id, array[target.id], 'trash_emptied'
    );
  end loop;
  return removed;
end;
$$;

revoke all on function public.service_clean_canceled_quick_r2_catalogs(integer)
  from public, anon, authenticated;
grant execute on function public.service_clean_canceled_quick_r2_catalogs(integer) to service_role;
