begin;
select plan(49);

-- 080 (20261226860000): an operator copies a Drive space into a new R2 space. The fixture is a
-- small Drive space with folders, a Google doc, a trashed file, «Soty Cache» with one file a
-- task uses and one it does not, the same bytes twice in one folder, a task with tags, an RK and
-- attachments, social accounts (one archived, one with a 2FA seed), money, an offer, a buyer,
-- a launch (finished and in-flight generations), a rank and restitch defaults. The copy goes
-- domain by domain; the files go through the ordinary upload path as the script drives it.
-- The old space is never written.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('08000000-0000-4000-8000-000000000001','authenticated','authenticated','copy-owner@test.invalid','{}','{}'),
 ('08000000-0000-4000-8000-000000000002','authenticated','authenticated','copy-member@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('08000000-0000-4000-8000-000000000001',100000);

-- The old (Drive) space.
insert into public.teams(id,name,owner_id) values ('08000000-0000-4000-8000-000000000010','Goor','08000000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('08000000-0000-4000-8000-000000000010','08000000-0000-4000-8000-000000000001','admin'),
 ('08000000-0000-4000-8000-000000000010','08000000-0000-4000-8000-000000000002','editor');
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope)
 values ('08000000-0000-4000-8000-000000000020','08000000-0000-4000-8000-000000000001','copy-owner','copy-owner@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at)
 values ('08000000-0000-4000-8000-000000000030','08000000-0000-4000-8000-000000000010','08000000-0000-4000-8000-000000000020','root','Goor','my_drive','connected',now());

create function pg_temp.src() returns uuid language sql as $$ select '08000000-0000-4000-8000-000000000010'::uuid $$;
create function pg_temp.conn() returns uuid language sql as $$ select '08000000-0000-4000-8000-000000000030'::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select '08000000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.m(p integer) returns uuid language sql as $$ select ('08000000-0000-4000-8000-0000000001' || lpad(p::text, 2, '0'))::uuid $$;

insert into public.team_materials(id,team_id,connection_id,drive_file_id,parent_folder_id,name,kind,category,mime_type,size_bytes,checksum,lifecycle,trashed_at,tags,created_at) values
 (pg_temp.m(1),pg_temp.src(),pg_temp.conn(),'d-folder','root','Creatives','folder',null,'application/vnd.google-apps.folder',null,null,'active',null,'{blue}','2026-01-01'),
 (pg_temp.m(2),pg_temp.src(),pg_temp.conn(),'d-video','d-folder','clip/one.mp4','file','video','video/mp4',100,repeat('1',32),'active',null,'{hot,ua}','2026-01-02'),
 (pg_temp.m(3),pg_temp.src(),pg_temp.conn(),'d-image','root','start.png','file','image','image/png',50,repeat('2',32),'active',null,'{}','2026-01-03'),
 (pg_temp.m(4),pg_temp.src(),pg_temp.conn(),'d-doc','root','Notes','file','other','application/vnd.google-apps.document',null,null,'active',null,'{}','2026-01-04'),
 (pg_temp.m(5),pg_temp.src(),pg_temp.conn(),'d-old','root','old.mp4','file','video','video/mp4',10,repeat('3',32),'trashed',now(),'{}','2026-01-05'),
 (pg_temp.m(6),pg_temp.src(),pg_temp.conn(),'d-cache','root','Soty Cache','folder',null,'application/vnd.google-apps.folder',null,null,'active',null,'{}','2026-01-06'),
 (pg_temp.m(7),pg_temp.src(),pg_temp.conn(),'d-cache-ta','d-cache','Task attachments','folder',null,'application/vnd.google-apps.folder',null,null,'active',null,'{}','2026-01-07'),
 (pg_temp.m(8),pg_temp.src(),pg_temp.conn(),'d-cache-a','d-cache-ta','shot.png','file','image','image/png',30,repeat('4',32),'active',null,'{}','2026-01-08'),
 (pg_temp.m(9),pg_temp.src(),pg_temp.conn(),'d-cache-b','d-cache','thumb.jpg','file','image','image/jpeg',20,repeat('5',32),'active',null,'{}','2026-01-09'),
 (pg_temp.m(10),pg_temp.src(),pg_temp.conn(),'d-video-2','d-folder','one copy.mp4','file','video','video/mp4',100,repeat('1',32),'active',null,'{}','2026-01-10');

-- Accounts, money, tags, a task, a launch.
insert into public.team_labels(id,team_id,created_by,name,color,scope) values
 ('08000000-0000-4000-8000-000000000201',pg_temp.src(),pg_temp.owner(),'Urgent','red','task'),
 ('08000000-0000-4000-8000-000000000202',pg_temp.src(),pg_temp.owner(),'Farm','green','agent');
insert into public.team_accounts(id,team_id,created_by,name,created_at) values
 ('08000000-0000-4000-8000-000000000301',pg_temp.src(),pg_temp.owner(),'Social one','2026-02-01'),
 ('08000000-0000-4000-8000-000000000302',pg_temp.src(),pg_temp.owner(),'Social two','2026-02-02');
insert into public.team_account_agents(id,team_id,account_id,created_by,agent_id,created_at,starts_on) values
 ('08000000-0000-4000-8000-000000000311',pg_temp.src(),'08000000-0000-4000-8000-000000000301',pg_temp.owner(),'RK-1','2026-02-03','2026-02-01'),
 ('08000000-0000-4000-8000-000000000312',pg_temp.src(),'08000000-0000-4000-8000-000000000302',pg_temp.owner(),'RK-2','2026-02-04','2026-02-01');
insert into private.team_account_two_factor(account_id,vault_secret_id)
 select '08000000-0000-4000-8000-000000000301', vault.create_secret('JBSWY3DPEHPK3PXP','space-copy-test-2fa','test');
insert into public.team_agent_finance_values(team_id,agent_row_id,placement_id,account_id,entry_date,metric,amount_cents)
 select pg_temp.src(),'08000000-0000-4000-8000-000000000311',p.id,'08000000-0000-4000-8000-000000000301','2026-02-10','spend',12345
 from public.team_agent_placements p where p.agent_row_id='08000000-0000-4000-8000-000000000311';
insert into public.team_agent_labels(team_id,agent_row_id,label_id,attached_by) values
 (pg_temp.src(),'08000000-0000-4000-8000-000000000311','08000000-0000-4000-8000-000000000202',pg_temp.owner());
insert into public.team_tasks(id,team_id,created_by,title,status,created_at) values
 ('08000000-0000-4000-8000-000000000401',pg_temp.src(),pg_temp.owner(),'Launch the clip','in_progress','2026-03-01');
insert into public.team_task_label_links(team_id,task_id,label_id,attached_by) values
 (pg_temp.src(),'08000000-0000-4000-8000-000000000401','08000000-0000-4000-8000-000000000201',pg_temp.owner());
insert into public.team_task_agents(team_id,task_id,agent_row_id,attached_by) values
 (pg_temp.src(),'08000000-0000-4000-8000-000000000401','08000000-0000-4000-8000-000000000311',pg_temp.owner());
insert into public.team_task_attachments(team_id,task_id,material_id,position,attached_by) values
 (pg_temp.src(),'08000000-0000-4000-8000-000000000401',pg_temp.m(2),1,pg_temp.owner()),
 (pg_temp.src(),'08000000-0000-4000-8000-000000000401',pg_temp.m(8),2,pg_temp.owner()),
 (pg_temp.src(),'08000000-0000-4000-8000-000000000401',pg_temp.m(4),3,pg_temp.owner());
insert into public.team_agent_runs(team_id,agent_row_id,created_by,note) values
 (pg_temp.src(),'08000000-0000-4000-8000-000000000311',pg_temp.owner(),'first run');
insert into public.team_launch_offers(id,team_id,name,normalized_key,created_by) values
 ('08000000-0000-4000-8000-000000000501',pg_temp.src(),'Offer','offer',pg_temp.owner());
insert into public.team_launch_buyers(id,team_id,value,normalized_key,created_by) values
 ('08000000-0000-4000-8000-000000000502',pg_temp.src(),'Buyer','buyer',pg_temp.owner());
insert into public.team_launch_defaults(team_id,config,updated_by) values
 (pg_temp.src(),jsonb_build_object('buyerId','08000000-0000-4000-8000-000000000502','campaignCount',2),pg_temp.owner());
update public.team_launch_buyers set archived_at = now() where id = '08000000-0000-4000-8000-000000000502';
insert into public.team_launches(id,team_id,created_by,draft_config) values
 ('08000000-0000-4000-8000-000000000601',pg_temp.src(),pg_temp.owner(),jsonb_build_object(
   'method','catalog','materialId',pg_temp.m(2),'offerId','08000000-0000-4000-8000-000000000501',
   'buyerId','08000000-0000-4000-8000-000000000502','agentRowId','08000000-0000-4000-8000-000000000311',
   'creatives',jsonb_build_array(jsonb_build_object('materialId',pg_temp.m(3))),
   'ownerId',pg_temp.owner()));
insert into public.team_launch_revisions(id,team_id,launch_id,revision_no,result_kind,config,sources,original_url,generated_url,sub_values,created_by) values
 ('08000000-0000-4000-8000-000000000611',pg_temp.src(),'08000000-0000-4000-8000-000000000601',1,'generated',
  jsonb_build_object('method','catalog','materialId',pg_temp.m(2)),
  jsonb_build_object('agentRowId','08000000-0000-4000-8000-000000000311','materialId',pg_temp.m(2)),
  'https://offer.test/','https://offer.test/?s=1','{}',pg_temp.owner());
update public.team_launches set active_revision_id = '08000000-0000-4000-8000-000000000611' where id = '08000000-0000-4000-8000-000000000601';
insert into public.team_launch_generations(id,team_id,launch_id,revision_id,actor_id,request_key,request_digest,input_version,state,stage) values
 ('08000000-0000-4000-8000-000000000621',pg_temp.src(),'08000000-0000-4000-8000-000000000601','08000000-0000-4000-8000-000000000611',pg_temp.owner(),'copy-test-done','d','1','succeeded','done'),
 ('08000000-0000-4000-8000-000000000622',pg_temp.src(),'08000000-0000-4000-8000-000000000601','08000000-0000-4000-8000-000000000611',pg_temp.owner(),'copy-test-live','d','1','running','catalog');
insert into public.team_task_launches(team_id,task_id,launch_id,attached_by) values
 (pg_temp.src(),'08000000-0000-4000-8000-000000000401','08000000-0000-4000-8000-000000000601',pg_temp.owner());
insert into public.team_creative_ranks(team_id,material_id,launch_count,rank_credit,last_launched_at) values (pg_temp.src(),pg_temp.m(2),3,3,now());
insert into public.team_creative_launch_events(team_id,material_id,source_kind,source_id,occurred_at,counted) values
 (pg_temp.src(),pg_temp.m(2),'launch','08000000-0000-4000-8000-000000000601',now(),true);
insert into public.team_restitch_defaults(team_id,start_image_ids,configured) values (pg_temp.src(),array[pg_temp.m(3),pg_temp.m(4)],true);
-- What happened later in the old space: an RK and a social account archived.
update public.team_account_agents set archived_at = '2026-04-01' where id = '08000000-0000-4000-8000-000000000311';
update public.team_accounts set archived_at = '2026-04-02' where id = '08000000-0000-4000-8000-000000000302';

create temporary table seen(label text, value jsonb);
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.run() returns uuid language sql as $$ select (pg_temp.v('run')->>'runId')::uuid $$;
create function pg_temp.tgt() returns uuid language sql as $$ select (pg_temp.v('run')->>'targetTeamId')::uuid $$;
create function pg_temp.new_of(p_old uuid) returns uuid language sql as $$ select private.space_copy_new_id(pg_temp.run(),'material',p_old) $$;
create function pg_temp.source_digest() returns text language sql as $$
  select md5(string_agg(x, '|' order by x)) from (
    select to_jsonb(m)::text as x from public.team_materials m where m.team_id = pg_temp.src()
    union all select to_jsonb(t)::text from public.team_tasks t where t.team_id = pg_temp.src()
    union all select to_jsonb(l)::text from public.team_launches l where l.team_id = pg_temp.src()
    union all select to_jsonb(a)::text from public.team_accounts a where a.team_id = pg_temp.src()
    union all select to_jsonb(g)::text from public.team_account_agents g where g.team_id = pg_temp.src()
    union all select to_jsonb(p)::text from public.team_agent_placements p where p.team_id = pg_temp.src()
    union all select to_jsonb(s)::text from public.teams s where s.id = pg_temp.src()) all_rows $$;
insert into seen values ('digest', to_jsonb(pg_temp.source_digest()));

-- 1. Plan and estimate ---------------------------------------------------------------------
create temporary table plan as select * from private.space_copy_material_plan(pg_temp.src(), pg_temp.conn());
select is((select action || ':' || coalesce(reason,'') from plan where material_id = pg_temp.m(4)), 'skip:google_native', 'a Google doc is skipped');
select is((select action || ':' || coalesce(reason,'') from plan where material_id = pg_temp.m(5)), 'skip:trashed', 'a trashed file is skipped');
select is((select action || ':' || coalesce(reason,'') from plan where material_id = pg_temp.m(9)), 'skip:soty_cache', 'a «Soty Cache» file nothing uses is skipped');
select is((select action || ':' || parent_material_id::text from plan where material_id = pg_temp.m(8)), 'copy:' || pg_temp.m(6)::text,
  'a «Soty Cache» file a task uses is copied, into the folder the cache becomes');
select is((select action || ':' || name from plan where material_id = pg_temp.m(6)), 'drop:Task attachments', '«Soty Cache» becomes «Task attachments»');
select is((select name from plan where material_id = pg_temp.m(2)), 'clip' || chr(8725) || 'one.mp4', 'a «/» in a Drive name becomes a division slash');
select is((select (public.service_space_copy_estimate(pg_temp.src()) ->> 'copyBytes')), '280', 'the estimate counts the bytes it copies');
select ok((public.service_space_copy_estimate(pg_temp.src()) -> 'ownerPilot' ->> 'fits')::boolean, 'and says they fit');
select is((public.service_space_copy_estimate(pg_temp.src()) -> 'membersNotPilots' -> 0 ->> 'userId'), '08000000-0000-4000-8000-000000000002',
  'and names the member who is not an R2 pilot');

-- 2. Begin ---------------------------------------------------------------------------------
insert into seen values ('run', public.service_space_copy_begin(pg_temp.src(), pg_temp.owner(), 'Goor (R2)', 'space-copy-test-0001'));
select is((select storage_backend from public.teams where id = pg_temp.tgt()), 'r2', 'the target is a new R2 space');
select is((public.service_space_copy_begin(pg_temp.src(), pg_temp.owner(), 'Goor (R2)', 'space-copy-test-0001') ->> 'runId')::uuid, pg_temp.run(),
  'the same key returns the same run');
select throws_ok($$ select public.service_space_copy_begin(pg_temp.tgt(), pg_temp.owner(), 'Again', 'space-copy-test-0002') $$,
  '55000', 'STORAGE_BACKEND_MISMATCH', 'an R2 space is never a source');
select throws_ok($$ select public.service_space_copy_domain(pg_temp.run(), 'accounts') $$, '55000', 'WRONG_STATE',
  'a domain waits for its prerequisites');

-- 3. Metadata before the files -------------------------------------------------------------
insert into seen values ('dry', public.service_space_copy_domain(pg_temp.run(), 'members', true));
select is(pg_temp.v('dry') ->> 'state', 'dry_run', 'a dry run answers what it would do');
select is((select count(*)::integer from public.team_members where team_id = pg_temp.tgt()), 1, 'and leaves nothing behind');
insert into seen select 'domain', public.service_space_copy_domain(pg_temp.run(), d) from unnest(array['members','labels','folders','accounts','tasks','launch_setup']) with ordinality u(d, n) order by n;
select is(public.service_space_copy_domain(pg_temp.run(), 'members') ->> 'state', 'already', 'a domain runs once');
select is((select base_role from public.team_members where team_id = pg_temp.tgt() and user_id = '08000000-0000-4000-8000-000000000002'), 'editor',
  'members come with their role');
select is((select parent_folder_id from public.team_materials where id = pg_temp.new_of(pg_temp.m(1))),
  (select storage_root_material_id::text from public.teams where id = pg_temp.tgt()), 'a top-level folder lands at the new root');
select is((select name from public.team_materials where id = pg_temp.new_of(pg_temp.m(6))), 'Task attachments', 'the cache folder is «Task attachments»');
select is((select count(*)::integer from public.team_agent_placements where team_id = pg_temp.tgt()), 2, 'placements are the copied ones, not doubled');
select is((select sum(amount_cents)::bigint from public.team_agent_finance_values where team_id = pg_temp.tgt()), 12345::bigint, 'money is copied');
select is((select ds.decrypted_secret from private.team_account_two_factor tf
           join vault.decrypted_secrets ds on ds.id = tf.vault_secret_id
           where tf.account_id = private.space_copy_new_id(pg_temp.run(), 'account', '08000000-0000-4000-8000-000000000301')),
  'JBSWY3DPEHPK3PXP', 'a 2FA seed is copied into a secret of its own');
select is((select account_name_snapshot from public.team_task_agents where team_id = pg_temp.tgt()), 'Social one', 'an RK tag keeps its account name');
select is((select config ->> 'buyerId' from public.team_launch_defaults where team_id = pg_temp.tgt()),
  private.space_copy_new_id(pg_temp.run(), 'buyer', '08000000-0000-4000-8000-000000000502')::text, 'defaults name the copied buyer');
select ok((select archived_at is not null from public.team_launch_buyers where id = private.space_copy_new_id(pg_temp.run(), 'buyer', '08000000-0000-4000-8000-000000000502')),
  'an archived buyer is archived in the copy');

-- 4. Files through the upload path (as scripts/space-copy.mjs drives it) -------------------
create function pg_temp.copy_file(p_old uuid, p_content text) returns jsonb language plpgsql as $$
declare v_row jsonb; v_begin jsonb; v_admit jsonb; v_upload uuid; v_material uuid;
begin
  select f into v_row from jsonb_array_elements(public.service_space_copy_files(pg_temp.run(), null, 100)) f
   where f ->> 'materialId' = p_old::text;
  v_begin := public.service_space_copy_file_begin(pg_temp.run(), p_old, false);
  v_admit := public.service_admit_space_upload(pg_temp.owner(), jsonb_build_object(
    'teamId', pg_temp.tgt(), 'parentMaterialId', v_row ->> 'targetParentId', 'name', v_row ->> 'name',
    'contentType', v_row ->> 'contentType', 'bytes', v_row ->> 'bytes', 'contentId', p_content, 'sha256', null,
    'ingress', 'explorer', 'idempotencyKey', 'space-copy:' || pg_temp.run() || ':' || p_old || ':' || (v_begin ->> 'attempt'),
    'category', v_row ->> 'category', 'classificationSource', 'mime', 'fileExtension', v_row ->> 'fileExtension'));
  if v_admit ->> 'kind' = 'exists' then
    v_material := (v_admit ->> 'materialId')::uuid;
  else
    v_upload := (v_admit ->> 'uploadId')::uuid;
    perform public.service_attach_space_upload(v_upload, pg_temp.owner(), 'r2-upload-' || v_upload::text);
    perform public.service_mark_space_upload_completing(v_upload, pg_temp.tgt(), pg_temp.owner(), p_content, repeat('e',32) || '-1');
    v_material := (public.service_complete_space_upload(v_upload, pg_temp.tgt(), pg_temp.owner(),
      jsonb_build_object('category', v_row ->> 'category', 'classificationSource', 'mime', 'fileExtension', v_row ->> 'fileExtension')) ->> 'id')::uuid;
  end if;
  return public.service_space_copy_bind_file(pg_temp.run(), p_old, v_material, jsonb_build_object('md5', v_row ->> 'md5'));
end $$;
select is(jsonb_array_length(public.service_space_copy_files(pg_temp.run(), null, 100)), 4, 'four files are owed');
select throws_ok($$ select public.service_space_copy_domain(pg_temp.run(), 'attachments') $$, '55000', 'WRONG_STATE', 'links wait for the files');
insert into seen values ('file', pg_temp.copy_file(pg_temp.m(2), repeat('a',64)));
insert into seen values ('file', pg_temp.copy_file(pg_temp.m(3), repeat('b',64)));
insert into seen values ('file', pg_temp.copy_file(pg_temp.m(8), repeat('c',64)));
select throws_ok($$ select public.service_space_copy_finish_files(pg_temp.run()) $$, '55000', 'WRONG_STATE', 'the files are not done while one is owed');
insert into seen values ('file', pg_temp.copy_file(pg_temp.m(10), repeat('a',64)));
select isnt(pg_temp.new_of(pg_temp.m(10)), pg_temp.new_of(pg_temp.m(2)), 'the same bytes twice in one folder stay two files');
select is((select space_object_id from public.team_materials where id = pg_temp.new_of(pg_temp.m(10))),
  (select space_object_id from public.team_materials where id = pg_temp.new_of(pg_temp.m(2))), 'on one object');
select is((select name || ' ' || array_to_string(tags, ',') || ' ' || created_at::date::text from public.team_materials where id = pg_temp.new_of(pg_temp.m(2))),
  'clip' || chr(8725) || 'one.mp4 hot,ua 2026-01-02', 'a copied file keeps its name, tags and time');
select is((select parent_folder_id from public.team_materials where id = pg_temp.new_of(pg_temp.m(2))), pg_temp.new_of(pg_temp.m(1))::text,
  'and its folder');
select is(public.service_space_copy_bind_file(pg_temp.run(), pg_temp.m(2), pg_temp.new_of(pg_temp.m(2)), '{"md5":"11111111111111111111111111111111"}') ->> 'state',
  'already', 'binding again changes nothing');
select ok(exists (select 1 from public.space_derivative_jobs j join public.team_materials m on m.space_object_id = j.object_id
                  where m.id = pg_temp.new_of(pg_temp.m(2))), 'a copied video waits for its poster from an agent');
select is((public.service_space_copy_finish_files(pg_temp.run()) ->> 'copied')::integer, 4, 'then the files are done');

-- 5. Metadata after the files --------------------------------------------------------------
insert into seen select 'domain', public.service_space_copy_domain(pg_temp.run(), d) from unnest(array['attachments','launches','ranks','restitch','finalize']) with ordinality u(d, n) order by n;
select is((select count(*)::integer from public.team_task_attachments where team_id = pg_temp.tgt()), 2,
  'attachments point at the copied files (the Google doc is not one)');
select ok(exists (select 1 from public.space_object_refs r join public.team_task_attachments a on a.id = r.owner_id
                  where a.team_id = pg_temp.tgt() and r.owner_kind = 'task_attachment'), 'and count in the space''s storage');
select is((select draft_config from public.team_launches where team_id = pg_temp.tgt()),
  jsonb_build_object('method','catalog','materialId',pg_temp.new_of(pg_temp.m(2)),
    'offerId',private.space_copy_new_id(pg_temp.run(),'offer','08000000-0000-4000-8000-000000000501'),
    'buyerId',private.space_copy_new_id(pg_temp.run(),'buyer','08000000-0000-4000-8000-000000000502'),
    'agentRowId',private.space_copy_new_id(pg_temp.run(),'agent','08000000-0000-4000-8000-000000000311'),
    'creatives',jsonb_build_array(jsonb_build_object('materialId',pg_temp.new_of(pg_temp.m(3)))),
    'ownerId',pg_temp.owner()),
  'a launch draft names the copied file, offer, buyer and RK; a person stays the same person');
select is((select active_revision_id from public.team_launches where team_id = pg_temp.tgt()),
  private.space_copy_new_id(pg_temp.run(),'revision','08000000-0000-4000-8000-000000000611'), 'its active revision is the copied one');
select is((select string_agg(state, ',') from public.team_launch_generations where team_id = pg_temp.tgt()), 'succeeded',
  'only a finished generation is copied');
select is((select count(*)::integer from private.launch_catalog_name_reservations where team_id = pg_temp.tgt()), 0,
  'and it holds no catalog name');
select is((select launch_count from public.team_creative_ranks where team_id = pg_temp.tgt() and material_id = pg_temp.new_of(pg_temp.m(2))), 3,
  'a rank is copied as it was');
select is((select start_image_ids from public.team_restitch_defaults where team_id = pg_temp.tgt()), array[pg_temp.new_of(pg_temp.m(3))],
  'restitch defaults name the copied picture and drop what was not copied');
select ok((select archived_at = '2026-04-01'::timestamptz from public.team_account_agents
           where id = private.space_copy_new_id(pg_temp.run(),'agent','08000000-0000-4000-8000-000000000311')),
  'an RK archived in the old space is archived in the copy, at the end');
select ok((select archived_at is not null from public.team_accounts
           where id = private.space_copy_new_id(pg_temp.run(),'account','08000000-0000-4000-8000-000000000302')),
  'so is a social account');

-- 6. The old space, the fence, the grants --------------------------------------------------
select is(pg_temp.source_digest(), pg_temp.v('digest') #>> '{}', 'the old space is exactly as it was');
select ok(private.task_cleanup_coverage_verified(), 'the attachment cleanup fence still covers every table');
select ok(not has_function_privilege('authenticated', 'public.service_space_copy_begin(uuid,uuid,text,text)', 'execute')
       and not has_function_privilege('authenticated', 'public.service_space_copy_drive_credential(uuid)', 'execute'),
  'nobody but the service role may copy a space or read its credential');
select is(public.service_space_copy_drive_credential(pg_temp.run()) ->> 'credentialId', '08000000-0000-4000-8000-000000000020',
  'the space-copy function gets the old connection''s credential');

select * from finish();
rollback;
