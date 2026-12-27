-- Undo of 20270408100000_task_files_are_searched_for_in_portions.sql: `psql -v ON_ERROR_STOP=1`.
-- The bodies are those of the day before it. Files the search let go stay in the trash for their days;
-- those it cleared and nobody took yet wait again. The old search does not see the Studio's projects.
begin;
do $cron$
begin
  if exists (select 1 from pg_catalog.pg_namespace where nspname = 'cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'soty-task-cleanup-search';
  end if;
end;
$cron$;
drop view public.analytics_task_cleanup_search;
drop procedure private.run_task_cleanup_search();
do $fences$
declare t text;
begin
  foreach t in array array['private.studio_projects', 'private.assistant_messages', 'private.assistant_url_slots',
    'private.process_upload_ownership', 'private.workspace_pause_items'] loop
    execute format('drop trigger task_cleanup_reference_fence on %s', t);
  end loop;
end;
$fences$;
-- A montage names these, and only the search would bring them back. After the fences: no montage is being saved now.
do $late$
begin
  perform private.task_cleanup_return_file(id) from private.task_attachment_cleanup where state = 'trashed' and reason = 'cleanup_pending';
  if exists (select 1 from private.task_attachment_cleanup where state = 'trashed' and reason = 'cleanup_pending') then
    raise exception 'files that montages name are still in the trash: run this again';
  end if;
end;
$late$;

CREATE OR REPLACE FUNCTION private.task_cleanup_reference_tables()
 RETURNS TABLE(schema_name text, table_name text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select n.nspname::text,c.relname::text from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
 where n.nspname in ('public','private') and c.relkind='r' and (c.relname like 'team_%' or c.relname like 'launch_%' or c.relname like 'catalog_%'
 or exists(select 1 from pg_catalog.pg_constraint f where f.conrelid=c.oid and f.contype='f' and f.confrelid='public.team_materials'::regclass)
 or exists(select 1 from pg_catalog.pg_attribute a where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped and a.atttypid in ('json'::regtype,'jsonb'::regtype)))
 and not ((c.relname in ('team_recovery_enrollments','team_recovery_delegations','team_recovery_credentials','team_recovery_claim_receipts','team_recovery_rate_buckets')
   or (n.nspname='private' and c.relname='team_recovery_retirement_attempts' and not exists(
     select 1 from pg_catalog.pg_attribute a where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
     and (a.attname::text,a.atttypid) not in (values
       ('actor_id','uuid'::regtype),('attempt_id','uuid'::regtype),('installation_id','uuid'::regtype),
       ('retired_count','int4'::regtype),('confirmed_at','timestamptz'::regtype))))
   or (n.nspname='private' and c.relname='team_recovery_retirement_rates' and not exists(
     select 1 from pg_catalog.pg_attribute a where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
     and (a.attname::text,a.atttypid) not in (values
       ('actor_id','uuid'::regtype),('window_start','timestamptz'::regtype),('attempts','int4'::regtype)))))
   and not exists(select 1 from pg_catalog.pg_constraint f where f.conrelid=c.oid and f.contype='f' and f.confrelid='public.team_materials'::regclass)
   and not exists(select 1 from pg_catalog.pg_attribute a where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped and a.atttypid in ('json'::regtype,'jsonb'::regtype)))
 and c.relname not in ('team_catalog_events','team_audit_events','team_bulk_trash_groups','team_bulk_trash_items','task_attachment_cleanup','task_owned_uploads')

$function$;


-- private.guard_task_cleanup_reference();

CREATE OR REPLACE FUNCTION private.task_cleanup_coverage_verified()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select not exists(select 1 from private.task_cleanup_reference_tables() t where not exists(
 select 1 from pg_catalog.pg_trigger tr join pg_catalog.pg_class c on c.oid=tr.tgrelid join pg_catalog.pg_namespace n on n.oid=c.relnamespace
 where n.nspname=t.schema_name and c.relname=t.table_name and tr.tgname='task_cleanup_reference_fence' and tr.tgenabled<>'D'))
$function$;


-- private.task_cleanup_receipt(uuid);

CREATE OR REPLACE FUNCTION private.task_cleanup_has_reference(p_material uuid, p_drive text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  t record; used boolean; own text; born timestamptz; skipped text;
begin
  -- Any missing fence is a coverage gap; retain rather than guess after a schema change.
  if not private.task_cleanup_coverage_verified() then return true; end if;
  select u.upload_operation_id::text into own from private.task_owned_uploads u where u.material_id = p_material;
  -- A week to spare: the Drive id is older than the row that names it.
  select m.created_at - interval '7 days' into born from public.team_materials m where m.id = p_material;

  for t in
    select r.schema_name, r.table_name, c.cells, c.known
    from private.task_cleanup_reference_tables() r
    cross join lateral (
      select string_agg(format('x.%I', a.attname), ',' order by a.attnum) filter (
          where a.attname not in ('team_id', 'actor_id')
          and (r.schema_name, r.table_name, a.attname) not in (('private', 'catalog_generation_intent_parts', 'value'), ('private', 'catalog_generation_intents', 'checkpoint'),
            ('private', 'catalog_image_selections', 'images'), ('public', 'team_product_catalogs', 'settings_snapshot'))) as cells,
        string_agg(a.attname || ':' || format_type(a.atttypid, null), ',' order by a.attname::text collate "C") as known
      from pg_catalog.pg_attribute a
      where a.attrelid = format('%I.%I', r.schema_name, r.table_name)::regclass and a.attnum > 0 and not a.attisdropped
    ) c
    where r.table_name not in ('team_operations', 'team_transfer_grants')
  loop
    -- Ids of jobs, pictures and publications, and codes of the server.
    if t.schema_name = 'private' and t.table_name = 'catalog_image_journal' and t.known = 'actor_id:uuid,code:text,entry_id:uuid,job_id:uuid,occurred_at:timestamp with time zone,'
      || 'publication_id:uuid,received_at:timestamp with time zone,seq:bigint,stage:text,team_id:uuid' then continue; end if;
    -- publication_id has a foreign key; row_identity is «create|growth|refresh:<number>».
    if t.schema_name = 'private' and t.table_name = 'catalog_image_uses' and t.known = 'catalog_attempt_id:uuid,created_at:timestamp with time zone,publication_id:uuid,'
      || 'row_identity:text,state:text,team_id:uuid' then
      if exists (select 1 from private.catalog_image_uses x where x.catalog_attempt_id = p_material) then return true; end if;
      continue;
    end if;
    skipped := case t.table_name
      when 'team_materials' then 'x.id <> $1'
      -- The upload that brought the file. An R2 file has no such operation: every intent counts.
      when 'team_operation_intents' then 'x.operation_id::text is distinct from $3'
      when 'space_uploads' then 'not (x.result_material_id = $1 and x.parent_material_id is distinct from $1)'
      when 'analytics_events' then '($4 is null or x.created_at >= $4)'
      when 'agent_journal_records' then '($4 is null or x.received_at >= $4)'
      else 'true' end;
    execute format('select exists (select 1 from (select row(%s)::text as cells from %I.%I x where %s offset 0) x '
      'where position($1::text in x.cells) > 0 or position($2 in x.cells) > 0)', t.cells, t.schema_name, t.table_name, skipped)
      into used using p_material, p_drive, own, born;
    if used then return true; end if;
  end loop;

  -- Whole catalogs, the smallest table first. `offset 0`: a value is unpacked and written out once.
  if exists (select 1 from (select x.images::text as cells from private.catalog_image_selections x offset 0) x
      where position(p_material::text in x.cells) > 0 or position(p_drive in x.cells) > 0)
    or exists (select 1 from (select x.settings_snapshot::text as cells from public.team_product_catalogs x offset 0) x
      where position(p_material::text in x.cells) > 0 or position(p_drive in x.cells) > 0)
    or exists (select 1 from (select x.checkpoint::text as cells from private.catalog_generation_intents x offset 0) x
      where position(p_material::text in x.cells) > 0 or position(p_drive in x.cells) > 0)
    or exists (select 1 from (select x.value::text as cells from private.catalog_generation_intent_parts x offset 0) x
      where position(p_material::text in x.cells) > 0 or position(p_drive in x.cells) > 0)
  then return true; end if;

  return exists (select 1 from private.team_transfer_grants g where g.material_id = p_material and g.revoked_at is null and g.expires_at > clock_timestamp()
      and not exists (select 1 from private.task_owned_uploads u where u.material_id = p_material and u.upload_operation_id = g.operation_id and g.purpose = 'finalize'))
    or exists (select 1 from public.team_operations o where o.state in ('pending', 'running')
      and not exists (select 1 from private.task_attachment_cleanup c where c.operation_id = o.id and c.state = 'claimed')
      and (o.source_material_id = p_material or o.destination_folder_id = p_material or o.result_material_id = p_material));
end $function$;


-- private.migrate_material_marks();

CREATE OR REPLACE FUNCTION private.guard_task_cleanup_reference()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare candidate record; payload text:=(to_jsonb(new)-'team_id'-'actor_id')::text;
begin
 if tg_table_name='team_materials' then payload:=(to_jsonb(new)-'id'-'team_id'-'actor_id'-'drive_file_id')::text; end if;
 -- Lock all matches in deterministic order, including waiting candidates: a reference
 -- racing the claim either commits first and is detected, or meets the durable fence.
 for candidate in select c.id,c.material_id,c.operation_id,u.upload_operation_id,u.drive_file_id from private.task_attachment_cleanup c join private.task_owned_uploads u on u.material_id=c.material_id where c.state in ('waiting','claimed') and
 (position(c.material_id::text in payload)>0 or position(u.drive_file_id in payload)>0) order by c.material_id loop
  perform 1 from public.team_materials where id=candidate.material_id for update;
  if tg_table_name='team_operations' and candidate.operation_id::text=to_jsonb(new)->>'id'
    and to_jsonb(new)->>'source_material_id'=candidate.material_id::text
    and to_jsonb(new)->>'destination_folder_id' is null and to_jsonb(new)->>'result_material_id' is null then continue; end if;
  if tg_table_name='team_transfer_grants' then
    if (to_jsonb(new)->>'revoked_at') is not null or (to_jsonb(new)->>'expires_at')::timestamptz<=clock_timestamp()
      or (to_jsonb(new)->>'purpose'='finalize' and to_jsonb(new)->>'operation_id'=candidate.upload_operation_id::text) then continue; end if;
  end if;
  if exists(select 1 from private.task_attachment_cleanup where id=candidate.id and state='claimed') then raise exception 'WRONG_STATE' using errcode='55000'; end if;
 end loop;
 return new;
end $function$;


-- undo_task_material_detach(uuid,uuid);

CREATE OR REPLACE FUNCTION public.service_claim_task_cleanup(p_limit integer DEFAULT 3)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$;


-- service_settle_task_cleanup(uuid,text);

CREATE OR REPLACE FUNCTION public.service_authorize_task_cleanup(p_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select exists(select 1 from private.task_attachment_cleanup c
 join private.task_owned_uploads u on u.material_id=c.material_id
 join public.team_materials m on m.id=c.material_id and m.team_id=c.team_id
 where c.id=p_id and c.state='claimed' and private.task_cleanup_coverage_verified()
 and not private.task_cleanup_has_reference(c.material_id,u.drive_file_id) and private.can(c.team_id,'delete',c.actor_id)
 and m.lifecycle='active' and m.drive_file_id=u.drive_file_id and m.parent_folder_id=u.parent_folder_id)
$function$;


-- private.invoke_catalog_updater_worker();

CREATE OR REPLACE FUNCTION private.invoke_catalog_updater_worker()
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  endpoint text;
  worker_secret text;
  request_id bigint;
  recovery_due boolean := private.launch_catalog_recovery_due();
  process_work_due boolean := private.process_output_cleanup_due();
  launch_work_due boolean := private.catalog_text_schedule_due() or private.launch_settlement_due() or private.launch_cleanup_due() or recovery_due or process_work_due or exists(select 1 from private.task_attachment_cleanup where state in ('waiting','claimed') and not_before<=clock_timestamp() and (lease_until is null or lease_until<=clock_timestamp()));
  recovery_endpoint text;
begin
  -- 20270220110000: unused re-stitched copies are swept by the job soty-restitch-copies-retirement.

  if not exists (
    select 1 from public.team_catalog_updater_items as item
    where item.update_interval is not null and item.next_run_at <= clock_timestamp()
      and item.round_due_at is null and not item.reconciliation_required
  ) and not exists (
    select 1 from public.team_catalog_updater_items as item
    where item.round_due_at is not null and item.next_attempt_at <= clock_timestamp()
      and not item.reconciliation_required
      and (item.lease_expires_at is null or item.lease_expires_at <= clock_timestamp())
  ) and not exists (
    select 1 from private.catalog_update_reconciliations as pending
    where pending.next_check_at <= clock_timestamp()
  ) and not exists (
    select 1 from public.team_catalog_restitch_copies as copy
    where copy.role = 'retired' and copy.next_delete_at <= clock_timestamp()
  ) and not launch_work_due and not private.catalog_publication_work_due(false) then
    return null;
  end if;

  if (select count(*) from public.team_catalog_updater_items
      where lease_expires_at > clock_timestamp()
        -- 20261231930000: a round waiting for its videos is not a worker at work.
        and coalesce(lease_owner, '') not like 'catalog-variants:%') >= 12
      and not launch_work_due then
    return null;
  end if;

  select private.catalog_updater_endpoint(secret.decrypted_secret) into endpoint
  from vault.decrypted_secrets as secret where secret.name = 'wishly_catalog_sync_url'
  order by secret.created_at desc limit 1;
  select secret.decrypted_secret into worker_secret
  from vault.decrypted_secrets as secret where secret.name = 'wishly_catalog_sync_secret'
  order by secret.created_at desc limit 1;
  if endpoint is null or worker_secret is null or char_length(worker_secret) < 32 then
    return null;
  end if;

  if recovery_due then
    recovery_endpoint := regexp_replace(endpoint, '/catalog-updater$', '/drive-ops/launches/recover');
    if recovery_endpoint <> endpoint then
      perform net.http_post(
        url := recovery_endpoint,
        headers := pg_catalog.jsonb_build_object('content-type', 'application/json',
          'x-catalog-sync-secret', worker_secret),
        body := '{}'::jsonb, timeout_milliseconds := 60000
      );
    end if;
  end if;

  select net.http_post(
    url := endpoint,
    headers := pg_catalog.jsonb_build_object('content-type', 'application/json',
      'x-catalog-sync-secret', worker_secret),
    body := '{"scheduled":true}'::jsonb, timeout_milliseconds := 60000
  ) into request_id;
  return request_id;
end;
$function$;


-- private.task_cleanup_has_reference(uuid,text);

revoke all on function private.task_cleanup_has_reference(uuid, text) from public, anon, authenticated, service_role;

drop function private.task_cleanup_search_step(timestamptz);
drop function private.task_cleanup_named_in(text, text, bigint, bigint, uuid[], text[], text[], text[], timestamptz[]);
drop function private.task_cleanup_named_now(uuid);
drop function private.task_cleanup_return_file(uuid);
drop function private.task_cleanup_coverage();
drop function private.task_cleanup_uncovered_tables();
drop function private.task_cleanup_inventory();
drop function private.task_cleanup_exempt_tables();
drop table private.task_cleanup_passes;
drop index private.task_cleanup_gone;
alter table private.task_attachment_cleanup
  drop column noticed_xid, drop column search_after, drop column pass_id, drop column cleared_pass;
commit;
