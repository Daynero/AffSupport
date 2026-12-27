-- A file dropped on a task and then put in order by a person is theirs, not the task's.
--
-- In an R2 space a detached upload went to the trash wherever it lay: moved into an offer's
-- folder, it left that folder thirty seconds after the task let it go, and the space for good a
-- week later. Drive has always checked the folder (20261205127000).
--
-- * Moving or renaming an R2 file ends the task's ownership of it, so no later detach can take it.
--   A tag already does: its row is a reference.
-- * service_claim_task_cleanup keeps a file that is not in the folder it was uploaded into: the
--   files moved before this migration. The rest of the body is 20261226180000's, unchanged.

set local lock_timeout = '1950ms';

create function private.space_task_upload_kept() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.task_owned_uploads where material_id = new.id;
  if found then
    -- It counts among the materials now, not the attachments.
    perform private.space_material_ref_sync(new.id);
  end if;
  return null;
end;
$$;
revoke all on function private.space_task_upload_kept() from public, anon, authenticated;
create trigger space_task_upload_kept after update of parent_folder_id, name on public.team_materials
  for each row when (new.connection_id is null and new.kind = 'file'
    and (new.parent_folder_id is distinct from old.parent_folder_id or new.name is distinct from old.name))
  execute function private.space_task_upload_kept();

create or replace function public.service_claim_task_cleanup(p_limit integer default 3) returns jsonb
language plpgsql security definer set search_path='' as $$
declare r private.task_attachment_cleanup%rowtype; u private.task_owned_uploads%rowtype; c public.team_drive_connections%rowtype; op uuid; why text; plans jsonb:='[]';
begin
 if p_limit not between 1 and 3 then raise exception 'INVALID_INPUT'; end if;
 for r in select * from private.task_attachment_cleanup where state in ('waiting','claimed') and not_before<=clock_timestamp() and (lease_until is null or lease_until<=clock_timestamp()) order by not_before limit p_limit loop
  perform 1 from public.team_materials where id=r.material_id for update;
  select * into r from private.task_attachment_cleanup where id=r.id and state in ('waiting','claimed') and (lease_until is null or lease_until<=clock_timestamp()) for update skip locked;
  if not found then continue; end if;
  select * into u from private.task_owned_uploads where material_id=r.material_id;
  if r.state='waiting' then
   why:=case when u.material_id is null then 'cleanup_unverified' when not private.can(r.team_id,'delete',r.actor_id) then 'cleanup_forbidden' when not private.task_cleanup_coverage_verified() then 'cleanup_unverified' when private.task_cleanup_has_reference(r.material_id,u.drive_file_id) then 'cleanup_referenced'
    -- Moved out of the folder it was uploaded into: somebody keeps it there (R2; Drive checks it in service_authorize_task_cleanup).
    when exists(select 1 from public.team_materials m where m.id=r.material_id and m.connection_id is null and m.parent_folder_id is distinct from u.parent_folder_id) then 'cleanup_referenced'
    else null end;
   if why is not null then
    update private.task_attachment_cleanup set state='retained',reason=why,updated_at=clock_timestamp() where id=r.id; continue;
   end if;
   insert into public.team_operations(team_id,actor_id,kind,state,stage,source_material_id,idempotency_key,request_nonce)
   values(r.team_id,r.actor_id,'trash','running','queued',r.material_id,'task-cleanup:'||r.id::text,'task-cleanup:'||r.id::text) returning id into op;
   update private.task_attachment_cleanup set state='claimed',operation_id=op where id=r.id;
  else op:=r.operation_id; end if;
  -- 057 T031: an R2 file has no Drive copy to trash; it goes to the space's trash right here.
  if exists(select 1 from public.team_materials m where m.id=r.material_id and m.connection_id is null) then
   update public.team_materials set lifecycle='trashed',trashed_at=clock_timestamp() where id=r.material_id and lifecycle='active';
   update public.team_operations set state='succeeded',stage='completed',progress=100,error_code=null,retryable=false,finished_at=clock_timestamp(),updated_at=clock_timestamp() where id=op;
   update private.task_attachment_cleanup set state='trashed',reason=null,lease_until=null,updated_at=clock_timestamp() where id=r.id;
   perform private.space_content_changed(r.team_id,null,true);
   continue;
  end if;
  select connection.* into c from public.team_drive_connections connection join public.team_materials m on m.connection_id=connection.id where m.id=r.material_id;
  if c.state<>'connected' then continue; end if;
  update private.task_attachment_cleanup set lease_until=clock_timestamp()+interval '60 seconds',attempts=attempts+1,updated_at=clock_timestamp() where id=r.id;
  plans:=plans||jsonb_build_array(jsonb_build_object('id',r.id,'operationId',op,'fileId',u.drive_file_id,'parentId',u.parent_folder_id,'credentialId',c.credential_id,'rootId',c.root_folder_id));
 end loop;
 return plans;
end $$;
