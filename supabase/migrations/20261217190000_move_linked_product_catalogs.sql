-- Freeze linked Drive catalogs and legacy transcripts in the same move as their video.
create or replace function public.service_create_material_lifecycle_intent(
  p_team uuid,
  p_actor uuid,
  p_operation uuid,
  p_material uuid,
  p_action text,
  p_destination_parent_id text default null
)
returns table (
  intent_id uuid,
  team_id uuid,
  operation_id uuid,
  source_material_id uuid,
  action text,
  members jsonb,
  applied_member_ids uuid[]
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  source public.team_materials%rowtype;
  existing private.team_material_group_intents%rowtype;
  snapshot jsonb;
  created_id uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('material-group-members:'||p_team::text,0));
  if p_action not in ('move','trash','restore')
     or not exists (
       select 1 from public.team_operations as operation
       where operation.id = p_operation and operation.team_id = p_team
         and operation.actor_id = p_actor and operation.kind = p_action
         and operation.source_material_id = p_material
         and operation.state in ('pending','running')
     )
     or (p_action = 'move' and (p_destination_parent_id is null
       or char_length(p_destination_parent_id) not between 1 and 1024))
     or (p_destination_parent_id is not null
       and char_length(p_destination_parent_id) not between 1 and 1024) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if not private.can(p_team, case when p_action = 'move' then 'edit' else 'delete' end, p_actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;

  select * into existing
  from private.team_material_group_intents as intent
  where intent.operation_id = p_operation for update;
  if existing.id is not null then
    return query select existing.id, existing.team_id, existing.operation_id,
      existing.source_material_id, existing.action, existing.member_snapshot,
      existing.applied_member_ids;
    return;
  end if;

  select * into source from public.team_materials as material
  where material.id = p_material and material.team_id = p_team for update;
  if source.id is null or source.kind <> 'file'
     or (p_action = 'restore' and source.lifecycle <> 'trashed')
     or (p_action <> 'restore' and source.lifecycle <> 'active') then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  select jsonb_agg(jsonb_build_object(
    'material_id', member.id,
    'drive_file_id', member.drive_file_id,
    'resource_key', member.resource_key,
    'parent_folder_id', member.parent_folder_id,
    'role', member.role
  ) order by case
               when p_action = 'move' and member.role = 'source' then 3
               when member.role = 'source' then 0
               when member.role = 'transcript' then 1
               else 2 end,
             member.id)
  into snapshot
  from (
    select material.id, material.drive_file_id, material.resource_key,
           material.parent_folder_id, 'source'::text as role
    from public.team_materials as material
    where material.id = p_material and material.team_id = p_team
    union
    select sidecar.id, sidecar.drive_file_id, sidecar.resource_key,
           sidecar.parent_folder_id,
           case when result.kind = 'transcription' then 'transcript' else 'translation' end
    from public.team_library_results as result
    join public.team_materials as sidecar
      on sidecar.id = result.material_id and sidecar.team_id = result.team_id
    where result.team_id = p_team and result.source_material_id = p_material
      and result.state = 'current'
      and sidecar.lifecycle = case when p_action = 'restore' then 'trashed' else 'active' end
    union
    select companion.id, companion.drive_file_id, companion.resource_key,
           companion.parent_folder_id, companion.companion_kind
    from public.team_materials as companion
    where p_action = 'move'
      and companion.team_id = p_team
      and companion.companion_of = p_material
      and companion.companion_kind in ('transcript', 'product_catalog')
      and companion.lifecycle = 'active'
      and companion.kind = 'file'
  ) as member;

  -- The Edge worker's receipt parser accepts at most 100 members per group.
  if p_action = 'move' and jsonb_array_length(snapshot) > 100 then
    raise exception 'TOO_LARGE' using errcode = '22023';
  end if;

  insert into private.team_material_group_intents (
    team_id, source_material_id, operation_id, action, destination_parent_id,
    member_snapshot, state
  ) values (
    p_team, p_material, p_operation, p_action, p_destination_parent_id, snapshot, 'running'
  ) returning id into created_id;
  update public.team_materials as material set placement_state = 'moving'
  where material.team_id = p_team and material.id in (
    select (entry ->> 'material_id')::uuid from jsonb_array_elements(snapshot) as entry
  );
  return query
  select intent.id, intent.team_id, intent.operation_id, intent.source_material_id,
         intent.action, intent.member_snapshot, intent.applied_member_ids
  from private.team_material_group_intents as intent where intent.id = created_id;
end;
$$;
