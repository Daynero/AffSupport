-- Freeze naming with the accepted rows. Replays still compare the original command.
create or replace function public.service_admit_quick_catalogs(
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
       or request ?| array['idempotencyKey', 'replacesMaterialId', 'restitchOperationId', 'nameSnapshot']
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
    select attempt.id, p_team, ordinal::integer,
      request || jsonb_build_object('nameSnapshot', jsonb_build_object(
        'catalog', t.catalog, 'date', to_char(attempt.created_at at time zone 'UTC', 'YYYY-MM-DD')
      ))
    from jsonb_array_elements(p_requests) with ordinality as rows(request, ordinal)
    left join private.launch_name_templates t on t.team_id = p_team;
  return private.quick_catalog_receipt(attempt.id);
end;
$$;
