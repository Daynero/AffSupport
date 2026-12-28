-- The batch window «Transcribe» asks for the whole space's videos, and it counted the copies that
-- Soty's own re-stitching made: a space of 102 videos and 465 copies said 567, and the queue took them.
--
-- A re-stitched copy says what its original says, so the whole space no longer counts it, queues it,
-- hands it out or tries it again. A person who picks the copy itself still gets its transcript.
-- Where a file came from is read from the run that made it, never from its name.
begin;
set local lock_timeout = '1900ms';

create or replace function private.restitch_output(p_team uuid, p_material uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
      select 1 from public.team_operations made
        join private.team_operation_intents intent on intent.operation_id = made.id
       where made.result_material_id = p_material and made.team_id = p_team
         and made.kind = 'process' and made.state = 'succeeded' and intent.tool_id = 'restitch'
         -- A new version of the person's own file is the person's file.
         and intent.version_of_material_id is null and intent.replace_material_id is null)
    or exists (
      select 1 from private.space_catalog_variants variant
       where variant.output_material_id = p_material and variant.team_id = p_team)
    or exists (
      select 1 from public.team_catalog_restitch_copies copy
       where copy.material_id = p_material and copy.team_id = p_team);
$$;
revoke all on function private.restitch_output(uuid, uuid) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.scan_library_requirements(p_team uuid, p_interface_language text, p_sources uuid[] DEFAULT NULL::uuid[], p_commit boolean DEFAULT true, p_kinds text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid();
  scope uuid[] := nullif(p_sources, '{}');
  inserted_transcriptions integer := 0;
  inserted_landings integer := 0;
  missing_transcriptions integer := 0;
  missing_landings integer := 0;
  candidate_transcriptions integer := 0;
  candidate_landings integer := 0;
  ready_count integer := 0;
begin
  /*
   * `p_commit = false` answers the question without joining the queue.
   *
   * Opening the batch window used to write a requirement row for every
   * candidate in scope, while the window said processing starts only after
   * confirmation. True of the processing — but the rows are what other members'
   * devices claim from, so reading the counts enqueued the work for the space.
   * A dry read counts the candidates instead: each one is either a row that
   * exists or a row that would be created, so the number is the same.
   */
  if actor is null or not private.can(p_team, 'process', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if 'translation'=any(p_kinds) then raise exception 'FEATURE_RETIRED' using errcode='P0001';end if;

  if not exists (select 1 from public.language_options where code = p_interface_language) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  -- A batch is a person's selection, not a query language: a bound keeps a
  -- runaway list from turning one press into an unbounded scan.
  if scope is not null and cardinality(scope) > 500 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  update public.team_library_requirements as requirement
     set state = 'stale'
   where p_commit
     and requirement.team_id = p_team and requirement.kind <> 'translation'
     and requirement.state <> 'stale'
     and (scope is null or requirement.source_material_id = any(scope))
     and exists (
       select 1 from public.team_materials as material
       where material.id = requirement.source_material_id
         and material.team_id = requirement.team_id
         and coalesce(nullif(material.drive_version,''), nullif(material.checksum,''),
      (select object.content_id from public.space_objects as object
        where object.id = material.space_object_id and object.team_id = material.team_id))
             is distinct from requirement.source_version
     );

  update public.team_library_results as result
     set state = 'stale', stale_at = clock_timestamp()
   where p_commit
     and result.team_id = p_team
     and result.state = 'current'
     and exists (
       select 1 from public.team_library_requirements as requirement
       where requirement.id = result.requirement_id
         and requirement.state = 'stale'
         and (scope is null or requirement.source_material_id = any(scope))
     );

  with candidates as (
    select material.id,
           coalesce(nullif(material.drive_version,''), nullif(material.checksum,''),
      (select object.content_id from public.space_objects as object
        where object.id = material.space_object_id and object.team_id = material.team_id)) as source_version
    from public.team_materials as material
    where material.team_id = p_team
      and (scope is null or material.id = any(scope))
      and coalesce(material.library_stage, 'library') = 'library'
      and material.lifecycle = 'active'
      and material.category = 'video'
      -- The whole space: Soty's own re-stitched copies say what their original says.
      and (scope is not null or not private.restitch_output(material.team_id, material.id))
      and not exists (
        select 1 from public.team_materials as transcript
        where transcript.team_id = material.team_id
          and transcript.companion_of = material.id
          and transcript.companion_kind = 'transcript'
          and transcript.lifecycle = 'active'
          and transcript.transcript_text is not null
          and length(btrim(transcript.transcript_text)) > 0
      )
      and coalesce(nullif(material.drive_version,''), nullif(material.checksum,''),
      (select object.content_id from public.space_objects as object
        where object.id = material.space_object_id and object.team_id = material.team_id)) is not null
  ), inserted as (
    insert into public.team_library_requirements as queued (
      team_id, source_material_id, source_version, kind, variant
    )
    select p_team, candidate.id, candidate.source_version, 'transcription', 'original'
    from candidates as candidate
    where p_commit and (p_kinds is null or 'transcription' = any(p_kinds))
    -- A request that was put aside is asked again: this same version still has no transcript.
    on conflict (team_id, source_material_id, source_version, kind, variant) do update
      set state = 'pending', last_error_code = null where queued.state = 'stale'
    returning 1
  ) select count(*)::integer, (select count(*)::integer from candidates)
      into inserted_transcriptions, candidate_transcriptions
    from inserted;

  with candidates as (
    select material.id,
           coalesce(nullif(material.drive_version,''), nullif(material.checksum,''),
      (select object.content_id from public.space_objects as object
        where object.id = material.space_object_id and object.team_id = material.team_id)) as source_version
    from public.team_materials as material
    where material.team_id = p_team
      and (scope is null or material.id = any(scope))
      and coalesce(material.library_stage, 'library') = 'library'
      and material.lifecycle = 'active'
      and material.category = 'landing'
      and coalesce(nullif(material.drive_version,''), nullif(material.checksum,''),
      (select object.content_id from public.space_objects as object
        where object.id = material.space_object_id and object.team_id = material.team_id)) is not null
  ), inserted as (
    insert into public.team_library_requirements (
      team_id, source_material_id, source_version, kind, variant
    )
    -- A fixed variant, not the reader's language: optimising a landing page is
    -- the same job whoever opened the window. Not 'original' — the table's own
    -- check reserves that spelling for transcriptions.
    select p_team, candidate.id, candidate.source_version, 'landing_optimization', 'default'
    from candidates as candidate
    where p_commit and (p_kinds is null or 'landing_optimization' = any(p_kinds))
    on conflict (team_id, source_material_id, source_version, kind, variant) do nothing
    returning 1
  ) select count(*)::integer, (select count(*)::integer from candidates)
      into inserted_landings, candidate_landings
    from inserted;

  -- Work that is no longer work is retired, not counted.
  update public.team_library_requirements as requirement
     set state = 'stale'
   where p_commit
     and requirement.team_id = p_team and requirement.kind <> 'translation'
     and requirement.state = 'pending'
     and (scope is null or requirement.source_material_id = any(scope))
     and (
       (requirement.kind = 'transcription' and exists (
          select 1 from public.team_materials as transcript
          where transcript.team_id = requirement.team_id
            and transcript.companion_of = requirement.source_material_id
            and transcript.companion_kind = 'transcript'
            and transcript.lifecycle = 'active'
            and transcript.transcript_text is not null
            and length(btrim(transcript.transcript_text)) > 0
        ))

     );

  select count(*)::integer into ready_count
  from public.team_library_requirements as requirement
  where requirement.team_id = p_team and requirement.kind <> 'translation'
    and requirement.state = 'ready'
    and (scope is null or requirement.source_material_id = any(scope));

  if p_commit then
    select count(*) filter (where requirement.kind = 'transcription')::integer,
           count(*) filter (where requirement.kind = 'landing_optimization')::integer
      into missing_transcriptions, missing_landings
    from public.team_library_requirements as requirement
    where requirement.team_id = p_team and requirement.kind <> 'translation'
      and (scope is null or requirement.source_material_id = any(scope))
      and requirement.state in ('pending','leased','running','failed')
      and (scope is not null or requirement.kind <> 'transcription'
        or not private.restitch_output(requirement.team_id, requirement.source_material_id));
  else
    -- Every candidate is either a row that exists or one the commit would
    -- create, and the rows a commit would retire are not candidates. So the
    -- candidate count is the same number, arrived at without writing.
    missing_transcriptions := candidate_transcriptions;
    missing_landings := candidate_landings;
  end if;

  return jsonb_build_object(
    'created', jsonb_build_object(
      'transcription', inserted_transcriptions,
      'landingOptimization', inserted_landings
    ),
    'missing', jsonb_build_object(
      'transcription', missing_transcriptions,
      'landingOptimization', missing_landings
    ),
    'ready', ready_count,
    'started', false
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.claim_library_job(p_team uuid, p_agent_instance uuid, p_supported_kinds text[], p_interface_language text, p_sources uuid[] DEFAULT NULL::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid();
  scope uuid[] := nullif(p_sources, '{}');
  requirement public.team_library_requirements%rowtype;
  attempt_id uuid;
  lease_token text;
  lease_expires_at timestamptz;
begin
  if actor is null or not private.can(p_team, 'process', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if 'translation'=any(p_supported_kinds) then raise exception 'FEATURE_RETIRED' using errcode='P0001';end if;

  if p_agent_instance is null or p_supported_kinds is null or cardinality(p_supported_kinds) not between 1 and 2
     or exists (select 1 from unnest(p_supported_kinds) as kind where kind not in ('transcription','landing_optimization'))
     or cardinality(array(select distinct kind from unnest(p_supported_kinds) as kind)) <> cardinality(p_supported_kinds)
     or not exists (select 1 from public.language_options where code = p_interface_language) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if scope is not null and cardinality(scope) > 500 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;

  with expired as (
    update private.team_library_attempts as attempt
       set state = 'expired', finished_at = clock_timestamp()
     where attempt.team_id = p_team
       and attempt.state in ('leased','running')
       and attempt.lease_expires_at <= clock_timestamp()
     returning attempt.requirement_id
  )
  update public.team_library_requirements as candidate
     set state = 'pending'
   where candidate.id in (select requirement_id from expired)
     and candidate.state in ('leased','running') and candidate.kind<>'translation';

  select candidate.* into requirement
  from public.team_library_requirements as candidate
  join public.team_materials as material
    on material.id = candidate.source_material_id and material.team_id = candidate.team_id
  where candidate.team_id = p_team
    and candidate.state = 'pending' and candidate.kind<>'translation'
    and candidate.kind = any(p_supported_kinds)
    and (scope is null or candidate.source_material_id = any(scope))
    and (scope is not null or candidate.kind <> 'transcription'
      or not private.restitch_output(candidate.team_id, candidate.source_material_id))
    and material.lifecycle = 'active'
    and coalesce(material.library_stage, 'library') = 'library'
    and coalesce(nullif(material.drive_version,''), nullif(material.checksum,''),
      (select object.content_id from public.space_objects as object
        where object.id = material.space_object_id and object.team_id = material.team_id)) = candidate.source_version
  order by candidate.created_at, candidate.id
  for update of candidate skip locked
  limit 1;
  if requirement.id is null then
    raise exception 'NO_WORK' using errcode = 'P0002';
  end if;

  lease_token := encode(extensions.gen_random_bytes(32), 'hex');
  lease_expires_at := clock_timestamp() + interval '90 seconds';
  insert into private.team_library_attempts (
    requirement_id, team_id, actor_id, agent_instance_id,
    lease_token_hash, lease_expires_at
  ) values (
    requirement.id, p_team, actor, p_agent_instance,
    extensions.digest(lease_token, 'sha256'), lease_expires_at
  ) returning id into attempt_id;
  update public.team_library_requirements
     set state = 'leased', last_error_code = null
   where id = requirement.id;

  return jsonb_build_object(
    'teamId', p_team,
    'requirementId', requirement.id,
    'attemptId', attempt_id,
    'sourceMaterialId', requirement.source_material_id,
    'sourceVersion', requirement.source_version,
    'kind', requirement.kind,
    'variant', requirement.variant,
    'leaseToken', lease_token,
    'leaseExpiresAt', lease_expires_at
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.retry_failed_library_jobs(p_team uuid, p_sources uuid[] DEFAULT NULL::uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  scope uuid[] := nullif(p_sources, '{}');
  retried integer;
begin
  if auth.uid() is null or not private.can(p_team, 'process', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if scope is not null and cardinality(scope) > 500 then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update public.team_library_requirements as requirement
     set state = 'pending', last_error_code = null
   where requirement.team_id = p_team and requirement.state = 'failed' and requirement.kind <> 'translation'
     and (scope is null or requirement.source_material_id = any(scope))
     and (scope is not null or requirement.kind <> 'transcription'
       or not private.restitch_output(requirement.team_id, requirement.source_material_id));
  get diagnostics retried = row_count;
  return retried;
end;
$function$;

-- What already waits for such copies is put aside, not deleted: picking the copy asks for it again.
-- Work under way is left alone.
with waiting as (
  select requirement.id from public.team_library_requirements requirement
   where requirement.kind = 'transcription' and requirement.state in ('pending', 'failed')
     and private.restitch_output(requirement.team_id, requirement.source_material_id)
   for update skip locked
)
update public.team_library_requirements requirement set state = 'stale'
  from waiting where requirement.id = waiting.id;

commit;
