-- 1.8.6: the person sees the background picture work as «Previews · N of M». M needs to know
-- how many jobs the space still has, so the claim answers it beside the job it leases. Only the
-- function body changes; older callers read `jobs` and ignore the rest.

create or replace function public.service_claim_space_derivative_jobs(
  p_team uuid, p_actor uuid, p_lease_hash text, p_device uuid default null, p_limit integer default 1
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  j record;
  v_out jsonb := '[]'::jsonb;
  v_claim uuid;
  v_material record;
  v_remaining integer;
begin
  if p_lease_hash is null or p_lease_hash !~ '^[0-9a-f]{64}$' or p_limit is null or p_limit not between 1 and 10 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  perform private.require_space_actor(p_team, p_actor, 'download');

  -- Leases that ran out three times are over; the files say why.
  for j in
    update public.space_derivative_jobs set state = 'failed', claim_id = null, lease_hash = null,
           lease_until = null, error_code = coalesce(error_code, 'LEASE_EXPIRED'), updated_at = now()
     where team_id = p_team and state = 'claimed' and lease_until < now() and attempts >= 3
    returning object_id
  loop
    perform private.space_object_preview_sync(j.object_id);
    perform private.space_derivative_changed(p_team, j.object_id);
  end loop;

  for j in
    select job.object_id, job.recipe_version, job.reason, job.attempts
      from public.space_derivative_jobs job
      join public.space_objects object on object.id = job.object_id and object.state = 'committed'
     where job.team_id = p_team
       and (job.state = 'pending_agent' or (job.state = 'claimed' and job.lease_until < now()))
       and job.attempts < 3
       and exists (select 1 from public.team_materials material
                    where material.space_object_id = job.object_id and material.connection_id is null
                      and material.lifecycle = 'active')
     order by case job.reason when 'browser_unsupported' then 0 when 'client_skipped' then 1 else 2 end,
              job.created_at, job.object_id
     limit p_limit
     for update of job skip locked
  loop
    v_claim := gen_random_uuid();
    update public.space_derivative_jobs set state = 'claimed', claim_id = v_claim, lease_hash = p_lease_hash,
           lease_until = now() + interval '600 seconds', attempts = attempts + 1, claimed_by = p_actor,
           claimed_by_device = p_device, updated_at = now()
     where object_id = j.object_id and recipe_version = j.recipe_version;
    select material.id, material.name, material.category, object.content_id, object.content_type,
           object.byte_size, object.codec, object.fps,
           array(select d.variant from public.space_objects d
                  where d.derivative_of = object.id and d.recipe_version = 1 and d.state = 'committed'
                  order by d.variant) as made
      into v_material
      from public.team_materials material
      join public.space_objects object on object.id = material.space_object_id
     where material.space_object_id = j.object_id and material.connection_id is null and material.lifecycle = 'active'
     order by material.created_at limit 1;
    v_out := v_out || jsonb_build_object(
      'objectId', j.object_id,
      'recipeVersion', j.recipe_version,
      'claimId', v_claim,
      'reason', j.reason,
      'attempt', j.attempts + 1,
      'materialId', v_material.id,
      'name', v_material.name,
      'category', v_material.category,
      'contentId', v_material.content_id,
      'contentType', v_material.content_type,
      'bytes', v_material.byte_size::text,
      'made', to_jsonb(v_material.made),
      'needsMediaFacts', v_material.category = 'video' and (v_material.codec is null or v_material.fps is null),
      'leaseUntil', now() + interval '600 seconds');
  end loop;
  -- What this computer could still be handed after this claim: the same jobs the claim above
  -- takes from, so «N of M» counts down to what is really left.
  select count(*) into v_remaining
    from public.space_derivative_jobs job
    join public.space_objects object on object.id = job.object_id and object.state = 'committed'
   where job.team_id = p_team
     and (job.state = 'pending_agent' or (job.state = 'claimed' and job.lease_until < now()))
     and job.attempts < 3
     and exists (select 1 from public.team_materials material
                  where material.space_object_id = job.object_id and material.connection_id is null
                    and material.lifecycle = 'active');
  return jsonb_build_object('jobs', v_out, 'remaining', v_remaining);
end;
$$;
