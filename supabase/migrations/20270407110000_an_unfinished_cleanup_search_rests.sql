-- A search for references that ran out of time rests before it is tried again.
--
-- `service_claim_task_cleanup` looks for whatever still names a task's file. On a large database that
-- takes longer than the API lets a call run: the call was canceled and rolled back whole, nothing said
-- that it had been tried, and the next minute began the same search from the start. It went on for as
-- long as one file waited. The files were safe; the database read the same tables every minute.
--
-- Now a canceled search leaves its trace: the waiting files that are due get a lease of six hours, and
-- the worker is not woken for them until it ends (it already looks at `lease_until`). Their state does
-- not change: a person may still attach, rename or detach them, and nothing goes to the trash unasked.
-- What the call settled before the cancel is kept; a call that settled a file gives no rest, the next
-- minute goes on from there. `updated_at` stays, so a file that waits too long is still seen as such. The rest of the body is 20270312100000's, unchanged.
--
-- Forward-only: one function. No row changes when it is applied. Reverse step in ROLLBACK.md.

set local lock_timeout = '1950ms';

create or replace function public.service_claim_task_cleanup(p_limit integer default 3) returns jsonb
language plpgsql security definer set search_path='' as $$
declare r private.task_attachment_cleanup%rowtype; u private.task_owned_uploads%rowtype; c public.team_drive_connections%rowtype; op uuid; why text; plans jsonb:='[]'; settled boolean:=false;
begin
 if p_limit not between 1 and 3 then raise exception 'INVALID_INPUT'; end if;
 for r in select * from private.task_attachment_cleanup where state in ('waiting','claimed') and not_before<=clock_timestamp() and (lease_until is null or lease_until<=clock_timestamp()) order by not_before limit p_limit loop
  perform 1 from public.team_materials where id=r.material_id for update;
  select * into r from private.task_attachment_cleanup where id=r.id and state in ('waiting','claimed') and (lease_until is null or lease_until<=clock_timestamp()) for update skip locked;
  if not found then continue; end if;
  select * into u from private.task_owned_uploads where material_id=r.material_id;
  if r.state='waiting' then
   begin
    why:=case when u.material_id is null then 'cleanup_unverified' when not private.can(r.team_id,'delete',r.actor_id) then 'cleanup_forbidden' when not private.task_cleanup_coverage_verified() then 'cleanup_unverified' when private.task_cleanup_has_reference(r.material_id,u.drive_file_id) then 'cleanup_referenced'
     -- Moved out of the folder it was uploaded into: somebody keeps it there (R2; Drive checks it in service_authorize_task_cleanup).
     when exists(select 1 from public.team_materials m where m.id=r.material_id and m.connection_id is null and m.parent_folder_id is distinct from u.parent_folder_id) then 'cleanup_referenced'
     else null end;
   exception when query_canceled then
    -- The search ran out of its caller's time; the files stay. After a file that was settled, what is
    -- left of the time says nothing. Otherwise one search does not fit: it reads much the same tables
    -- for any file, so none that is due is asked again before the rest is over.
    if not settled then
     update private.task_attachment_cleanup w set lease_until=clock_timestamp()+interval '6 hours',attempts=w.attempts+1
      where w.id in (select q.id from private.task_attachment_cleanup q where q.state='waiting' and q.not_before<=clock_timestamp()
       and (q.lease_until is null or q.lease_until<=clock_timestamp()) for update skip locked);
    end if;
    return plans;
   end;
   settled:=true;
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
