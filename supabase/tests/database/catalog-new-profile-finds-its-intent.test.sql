begin;
select plan(12);

-- 20270311130000: a new catalog's profile takes the number of videos from the intent that made it.
-- The intent is found by index, and it is the same intent the coalesce of 20261207172000 found.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c3113000-0000-4000-8000-000000000001','authenticated','authenticated','intent-by-index@test.invalid','{}','{}');
insert into public.admin_users(user_id) values('c3113000-0000-4000-8000-000000000001');
insert into public.teams(id,name,owner_id) values
 ('c3113000-0000-4000-8000-000000000011','Intent by index','c3113000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('c3113000-0000-4000-8000-000000000011','c3113000-0000-4000-8000-000000000001','admin') on conflict do nothing;
insert into private.google_drive_credentials(id,connected_by,google_permission_id,google_account_email,vault_secret_id,scope) values
 ('c3113000-0000-4000-8000-000000000021','c3113000-0000-4000-8000-000000000001','intent-by-index','intent-by-index@test.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file');
insert into public.team_drive_connections(id,team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state,connected_at) values
 ('c3113000-0000-4000-8000-000000000031','c3113000-0000-4000-8000-000000000011','c3113000-0000-4000-8000-000000000021','intent-root','Root','my_drive','connected',now());
create temp table made(name text primary key, sheet uuid, videos integer) on commit drop;

-- One intent; 'ME' in a checkpoint or a result stands for the catalog being made.
create function pg_temp.intent(p_video uuid,p_sheet uuid,p_variant integer,p_checkpoint text,p_result text,p_videos integer,p_at timestamptz,p_state text default 'registered')
returns void language sql as $$
 insert into private.catalog_generation_intents(team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state,checkpoint,result,updated_at)
 values('c3113000-0000-4000-8000-000000000011',p_video,'c3113000-0000-4000-8000-000000000001',gen_random_uuid()::text,md5(random()::text),
  jsonb_build_object('catalogVideoProtocolVersion',1,'videoVariationCount',p_videos),p_variant,p_state,
  replace(p_checkpoint,'ME',p_sheet::text)::jsonb,replace(p_result,'ME',p_sheet::text)::jsonb,p_at) $$;
-- Makes a catalog after its intents and keeps what its profile says.
create function pg_temp.make(p_name text,p_checkpoint text,p_result text,p_older_checkpoint text default null,p_state text default 'registered')
returns integer language plpgsql as $$
declare video uuid:=gen_random_uuid();sheet uuid:=gen_random_uuid();n integer;
begin
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,checksum,lifecycle) values
  (video,'c3113000-0000-4000-8000-000000000011','c3113000-0000-4000-8000-000000000031','v-'||p_name,p_name||'.mp4','file','video','video/mp4','1','0123456789abcdef0123456789abcdef','active');
 insert into public.team_materials(id,team_id,connection_id,drive_file_id,name,kind,category,mime_type,drive_version,companion_of,companion_kind,lifecycle) values
  (sheet,'c3113000-0000-4000-8000-000000000011','c3113000-0000-4000-8000-000000000031','s-'||p_name,p_name,'file','other','application/vnd.google-apps.spreadsheet','1',video,'product_catalog','active');
 perform pg_temp.intent(video,sheet,1,p_checkpoint,p_result,3,now(),p_state);
 if p_older_checkpoint is not null then perform pg_temp.intent(video,sheet,2,p_older_checkpoint,null,4,now()-interval '1 hour'); end if;
 insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
  values(sheet,'c3113000-0000-4000-8000-000000000011',video,'https://offer.example.invalid/',5,'https://docs.google.com/spreadsheets/d/'||p_name||'/edit','https://drive.google.com/file/d/v-'||p_name||'/view','{}');
 select video_variant_count into n from public.team_catalog_update_profiles where catalog_material_id=sheet;
 insert into made values(p_name,sheet,n);
 return n;
end $$;

select is(pg_temp.make('checkpoint-only','{"materialId":"ME"}',null),3,'the checkpoint names the catalog');
select is(pg_temp.make('result-only','{}','{"catalog":{"materialId":"ME"}}'),3,'an empty checkpoint: the result names it');
select is(pg_temp.make('no-key','{"stage":"rows"}','{"catalog":{"materialId":"ME"}}'),3,'a checkpoint without the key: the result names it');
select is(pg_temp.make('null-key','{"materialId":null}','{"catalog":{"materialId":"ME"}}'),3,'a null key in the checkpoint: the result names it');
select is(pg_temp.make('both','{"materialId":"ME"}','{"catalog":{"materialId":"ME"}}'),3,'both name it');
select is(pg_temp.make('neither','{}',null),1,'neither names it: the default stays');
select is(pg_temp.make('checkpoint-wins','{"materialId":"c3113000-0000-4000-8000-0000000000ff"}','{"catalog":{"materialId":"ME"}}'),1,
 'the checkpoint names another catalog: the result is not asked, as before');
select is(pg_temp.make('newest','{"materialId":"ME"}',null,'{"materialId":"ME"}'),3,'of two intents the newest counts');
select is(pg_temp.make('unfinished','{"materialId":"ME"}',null,null,'finalized'),1,'an intent not registered is not asked');

-- Every catalog against every intent, the old condition and the new one: the same pairs.
select is_empty($$
 with pairs as (select m.name,i.id,
   coalesce(coalesce(i.checkpoint->>'materialId',i.result#>>'{catalog,materialId}')=m.sheet::text,false) as before,
   coalesce(i.checkpoint->>'materialId'=m.sheet::text or(i.checkpoint->>'materialId' is null and i.result#>>'{catalog,materialId}'=m.sheet::text),false) as after
  from made m cross join private.catalog_generation_intents i)
 select name,id from pairs where before is distinct from after $$,'the new condition finds exactly the rows the old one found');
select cmp_ok((select count(*)::integer from made m join private.catalog_generation_intents i
  on coalesce(i.checkpoint->>'materialId',i.result#>>'{catalog,materialId}')=m.sheet::text),'>=',7,'and there were rows to find');

-- The function's own query, with its values put in, in a space with 2 000 catalogs behind it:
-- it does not read through them.
insert into private.catalog_generation_intents(team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state,checkpoint)
select 'c3113000-0000-4000-8000-000000000011',gen_random_uuid(),'c3113000-0000-4000-8000-000000000001','filler-'||n,md5(n::text),
 '{"catalogVideoProtocolVersion":1,"videoVariationCount":2}',1,'registered',jsonb_build_object('materialId',gen_random_uuid())
from generate_series(1,2000) n;
analyze private.catalog_generation_intents;
create function pg_temp.plan_of() returns text language plpgsql as $$
declare q text;line text;whole text:='';one uuid:=(select sheet from made where name='both');
begin
 select substring(prosrc from '(select \(i\..*?limit 1)') into q from pg_proc where oid='private.seed_new_catalog_profile_variant_count()'::regprocedure;
 q:=replace(replace(replace(replace(q,'into accepted',''),'new.catalog_material_id',quote_literal(one)||'::uuid'),'new.team_id','''c3113000-0000-4000-8000-000000000011''::uuid'),'v_material',quote_literal(one));
 for line in execute 'explain (costs off) '||q loop whole:=whole||line||E'\n';end loop;
 return whole;
end $$;
select ok(p ~ 'catalog_generation_intents_checkpoint_material_idx' and p ~ 'catalog_generation_intents_result_material_idx'
  and p !~ '(Seq|Index) Scan (on|using [a-z_]+ on) catalog_generation_intents','both indexes answer it') from pg_temp.plan_of() p;

select * from finish();
rollback;
