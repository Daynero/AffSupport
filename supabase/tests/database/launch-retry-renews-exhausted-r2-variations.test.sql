begin;
select plan(13);

-- 20270106100000: «Повторити» on a stopped R2 Launch gives the variations that used up their
-- three attempts a new request and a fresh budget, so the computer is handed work again.
-- Production 2026-12-16: a full disk spent every attempt of two variations in forty seconds,
-- and every later retry stopped the generation in a second without queueing anything.
--
-- The setup is the one of launch-space-catalog-variants.test.sql (a Launch, its R2 sets).

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('05791050-0000-4000-8000-000000000001','authenticated','authenticated','launch-variants-owner@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('05791050-0000-4000-8000-000000000001',50000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('05791050-0000-4000-8000-000000000011','Launch variants R2','05791050-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('05791050-0000-4000-8000-000000000011','05791050-0000-4000-8000-000000000001','admin')
 on conflict do nothing;
insert into public.team_materials(id,team_id,name,kind) values
 ('05791050-0000-4000-8000-000000000101','05791050-0000-4000-8000-000000000011','Launch variants R2','folder');
update public.teams set storage_root_material_id='05791050-0000-4000-8000-000000000101'
 where id='05791050-0000-4000-8000-000000000011';
insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state)
select ('05791050-0000-4000-8000-0000000002'||lpad(n::text,2,'0'))::uuid,'05791050-0000-4000-8000-000000000011',repeat(n::text,64),
  1000*n,'video/mp4','t/05791050-0000-4000-8000-000000000011/o/'||repeat(n::text,64),'committed'
from generate_series(1,6) n;
-- 1..3 are the creatives, 4..6 the variations' outputs.
insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id,size_bytes)
select ('05791050-0000-4000-8000-0000000001'||lpad((10+n)::text,2,'0'))::uuid,'05791050-0000-4000-8000-000000000011',
  '05791050-0000-4000-8000-000000000101','video-'||n||'.mp4','file','video','video/mp4',
  ('05791050-0000-4000-8000-0000000002'||lpad(n::text,2,'0'))::uuid,1000*n
from generate_series(1,6) n;
update private.catalog_video_r2_config set enabled=true, public_origin='https://videos.test', policy_confirmed_at=now();
insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash) values
 ('05791050-0000-4000-8000-000000000011','05791050-0000-4000-8000-000000000001','05791050-0000-4000-8000-000000000901',sha256('launch-variants'::bytea));

create temporary table seen(label text, value jsonb);
create function pg_temp.v(p_label text) returns jsonb language sql as $$ select value from seen where label=p_label order by ctid desc limit 1 $$;
create function pg_temp.team() returns uuid language sql as $$ select '05791050-0000-4000-8000-000000000011'::uuid $$;
create function pg_temp.owner() returns uuid language sql as $$ select '05791050-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.video(n int) returns uuid language sql as $$ select ('05791050-0000-4000-8000-0000000001'||lpad((10+n)::text,2,'0'))::uuid $$;
create function pg_temp.id(p_kind int, n int) returns uuid language sql as $$ select ('05791050-0000-4000-8000-00000000'||p_kind::text||lpad(n::text,3,'0'))::uuid $$;

-- The stubs: the Launch's own admission answers the generation this test made for the key.
create or replace function public.service_accept_launch_generation_before_video(p_team uuid,p_launch uuid,p_actor uuid,p_expected_version text,p_key text,p_digest text,p_config jsonb,p_sources jsonb,p_preview jsonb)
returns jsonb language sql as $$
  select jsonb_build_object('id',g.id,'fence',g.fence::text) from public.team_launch_generations g where g.team_id=p_team and g.request_key=p_key $$;
create or replace function private.freeze_launch_catalog_resources(p_team uuid,p_generation uuid,p_actor uuid) returns jsonb language sql as $$ select '{}'::jsonb $$;

-- A Launch and its generation n, made by hand.
create function pg_temp.generation(n int, p_count int default 2) returns uuid language plpgsql as $$
begin
  insert into public.team_launches(id,team_id,created_by,draft_config) values (pg_temp.id(3,n),pg_temp.team(),pg_temp.owner(),'{}');
  insert into public.team_launch_revisions(id,team_id,launch_id,revision_no,result_kind,config,sources,original_url,generated_url,sub_values,created_by)
  values (pg_temp.id(4,n),pg_temp.team(),pg_temp.id(3,n),1,'generated',jsonb_build_object('catalog',jsonb_build_object('productCount',p_count)),'{"materialType":"video"}','https://offer.test/','https://offer.test/?s=1','{}',pg_temp.owner());
  insert into public.team_launch_generations(id,team_id,launch_id,revision_id,actor_id,request_key,request_digest,input_version,state)
  values (pg_temp.id(5,n),pg_temp.team(),pg_temp.id(3,n),pg_temp.id(4,n),pg_temp.owner(),'launch-key-'||n,'digest','v1','accepted');
  return pg_temp.id(5,n);
end $$;
create function pg_temp.duration() returns jsonb language sql as $$ select '{"finalDurationMode":"custom","customFinalDurationSeconds":2700}'::jsonb $$;
create function pg_temp.settings() returns jsonb language sql as $$
  select private.effective_restitch_defaults_json(pg_temp.team(),pg_temp.owner())||pg_temp.duration() $$;
-- The Launch's config and its video admission: k creatives (videos 1..k), `variants` variations.
create function pg_temp.config(k int, variants int, n int) returns jsonb language sql as $$
  select jsonb_build_object('method','catalog','materialId',pg_temp.video(1),
    'catalog',jsonb_build_object('productCount',n,'restitchEnabled',true,'catalogVideoProtocolVersion',1,
      'videoVariationCount',variants,'videoPublication',jsonb_build_object('mode','immediate'),
      'finalDurationMode','custom','customFinalDurationSeconds',2700))
  || case when k > 1 then jsonb_build_object('creativeKind','video','creatives',
       (select jsonb_agg(jsonb_build_object('materialId',pg_temp.video(o),'alias','c'||o,'copies',2) order by o) from generate_series(1,k) o))
     else '{}'::jsonb end $$;
-- Generation g: rows id(6, 10g+r), requests id(7, 10g+r), sets id(8, 10g+o); each creative 2 rows.
create function pg_temp.video_admission(g int, k int, variants int, p_preferences jsonb default '{}') returns jsonb language plpgsql as $$
declare n int := 2*k; segs jsonb := '[]'; seed text := repeat('a',64); o int; req int := 0; share int; children jsonb; preferences jsonb;
  segment_assignments jsonb := '[]';
begin
  for o in 0 .. k-1 loop
    share := case when k = 1 then variants else (case when o < variants % k then variants / k + 1 else variants / k end) end;
    children := (select jsonb_agg(pg_temp.id(7,10*g+req+i)) from generate_series(0,share-1) i);
    segs := segs || jsonb_build_array(jsonb_build_object('ordinal',o,'materialId',pg_temp.video(o+1),'alias','c'||(o+1),'kind','video',
      'rowStart',2*o,'rowCount',2,'variantCount',share,'setId',pg_temp.id(8,10*g+o),'childRequestIds',children,
      'assignmentSeed',case when k = 1 then seed else encode(sha256(convert_to(seed||':'||o,'UTF8')),'hex') end));
    segment_assignments := segment_assignments || jsonb_build_array((select jsonb_agg(jsonb_build_object('recipeRowId',pg_temp.id(6,10*g+2*o+r),'videoVariantIndex',r % share)) from generate_series(0,1) r));
    req := req + share;
  end loop;
  preferences := jsonb_build_object('catalogVideoProtocolVersion',1,'restitchEnabled',true,'videoVariationCount',variants,
    'videoPublication',jsonb_build_object('mode','immediate'),'restitchDuration',pg_temp.duration())
    || case when k > 1 then jsonb_build_object('creativeKind','video','creatives',
         (select jsonb_agg(jsonb_build_object('materialId',pg_temp.video(q),'alias','c'||q,'copies',2) order by q) from generate_series(1,k) q)) else '{}'::jsonb end
    || p_preferences;
  return jsonb_build_object(
    'plan',jsonb_build_object('preferences',preferences,'acceptedAt',floor(extract(epoch from clock_timestamp())*1000)::bigint,
      'recipeRevision',1,'assignmentSeed',seed,'setId',pg_temp.id(8,10*g),
      'recipeRowIds',(select jsonb_agg(pg_temp.id(6,10*g+r) order by r) from generate_series(0,n-1) r),
      'childRequestIds',(select jsonb_agg(pg_temp.id(7,10*g+i) order by i) from generate_series(0,variants-1) i))
      || case when k > 1 then jsonb_build_object('segments',segs) else '{}'::jsonb end,
    'executorId',null,'settings',pg_temp.settings(),
    'settingsDigest',encode(sha256(convert_to(private.launch_video_settings_json(pg_temp.settings()),'UTF8')),'hex'),
    'assignments',segment_assignments->0)
    || case when k > 1 then jsonb_build_object('segmentAssignments',segment_assignments) else '{}'::jsonb end;
end $$;
create function pg_temp.accept(g int, k int, variants int, p_preferences jsonb default '{}') returns jsonb language sql as $$
  select public.service_accept_launch_catalog_video_generation(pg_temp.team(),pg_temp.id(3,g),pg_temp.owner(),'1','launch-key-'||g,'digest',
    pg_temp.config(k,variants,2*k),
    jsonb_build_object('materialType','video','restitchSettingsVersion',private.launch_restitch_settings_version(pg_temp.team(),pg_temp.owner())),
    '{"advertisingUrl":"https://offer.test/?s=1"}',pg_temp.video_admission(g,k,variants,p_preferences)) $$;
create function pg_temp.intent(g int) returns uuid language sql as $$
  select catalog_intent_id from private.launch_catalog_video_contexts where generation_id=pg_temp.id(5,g) $$;
create function pg_temp.lease(g int) returns text language sql as $$
  update public.team_launch_generations set state='running',lease_owner='owner-'||g,lease_expires_at=clock_timestamp()+interval '5 minutes'
   where id=pg_temp.id(5,g) returning fence::text $$;
create function pg_temp.wait(g int) returns jsonb language sql as $$
  select public.service_wait_launch_catalog_video(pg_temp.team(),pg_temp.id(5,g),pg_temp.owner(),'owner-'||g,pg_temp.lease(g)) $$;

-- Generation 1: variation 0 spent its attempts on a run failure, variation 1 was closed by a
-- verdict on its input. Generation 2: variation 0 is made, variation 1 spent its attempts.
select pg_temp.generation(1);
select pg_temp.accept(1,1,2);
update private.space_catalog_variants set attempt=3 where set_id=pg_temp.id(8,10) and ordinal=0;
update private.space_catalog_variants set attempt=3, failure_code='RESTITCH_SCREEN_UNSUPPORTED' where set_id=pg_temp.id(8,10) and ordinal=1;
select pg_temp.generation(2);
select pg_temp.accept(2,1,2);
update private.space_catalog_variants set output_material_id=pg_temp.video(4) where set_id=pg_temp.id(8,20) and ordinal=0;
update private.space_catalog_variants set attempt=3 where set_id=pg_temp.id(8,20) and ordinal=1;

select is((select x.progress->>'state' from private.launch_space_video_sets(pg_temp.team(),pg_temp.id(5,1)) x), 'unknown',
  'a set with a variation out of attempts reads unknown: the generation could only stop');

-- 1. The explicit retry renews what used its attempts up --------------------------------------
select is(private.renew_exhausted_launch_space_variants(pg_temp.team(),pg_temp.id(5,1)), 1,
  'one variation of generation 1 is renewed');
select is((select jsonb_build_object('attempt',attempt,'state',private.space_catalog_variant_state(v),'plan',plan_request_id,'fresh',request_id<>pg_temp.id(7,10))
  from private.space_catalog_variants v where set_id=pg_temp.id(8,10) and ordinal=0),
  jsonb_build_object('attempt',0,'state','pending','plan',pg_temp.id(7,10),'fresh',true),
  'it is pending again under a new request; the plan keeps the request it was admitted with');
select is((select jsonb_build_object('attempt',attempt,'code',failure_code,'request',request_id)
  from private.space_catalog_variants where set_id=pg_temp.id(8,10) and ordinal=1),
  jsonb_build_object('attempt',3,'code','RESTITCH_SCREEN_UNSUPPORTED','request',pg_temp.id(7,11)),
  'a variation closed by a verdict on its input is left as it is');
select is(private.renew_exhausted_launch_space_variants(pg_temp.team(),pg_temp.id(5,1)), 0,
  'a second retry finds nothing more to renew');

select is(private.renew_exhausted_launch_space_variants(pg_temp.team(),pg_temp.id(5,2)), 1,
  'in generation 2 only the failed variation is renewed');
select is((select array_agg(private.space_catalog_variant_state(v) order by ordinal) from private.space_catalog_variants v where set_id=pg_temp.id(8,20)),
  array['registered','pending'], 'the variation that was made stays made');
select is((select x.progress->>'state' from private.launch_space_video_sets(pg_temp.team(),pg_temp.id(5,2)) x), 'preparing',
  'the set is preparing again, so the generation waits for it instead of stopping');

-- 2. The same plan admitted again still answers its set ----------------------------------------
select is((select array_agg(coalesce(plan_request_id,request_id) order by ordinal) from private.space_catalog_variants where set_id=pg_temp.id(8,20)),
  array[pg_temp.id(7,20),pg_temp.id(7,21)], 'the admitted plan still names the original requests');
select lives_ok($$select pg_temp.accept(2,1,2)$$, 'the generation''s next attempt admits the same set again');

-- 3. A canceled set is never renewed, and only a person's retry renews ------------------------
update private.space_catalog_variant_sets set state='canceled' where id=pg_temp.id(8,10);
update private.space_catalog_variants set attempt=3 where set_id=pg_temp.id(8,10) and ordinal=0;
select is(private.renew_exhausted_launch_space_variants(pg_temp.team(),pg_temp.id(5,1)), 0, 'a canceled set is not renewed');
-- What the owner's computer saw as empty claims for an hour is handed out again.
insert into seen select 'claim', public.service_claim_space_catalog_variant(pg_temp.team(),pg_temp.owner(),sha256('lease-renewed'::bytea),120);
select is(jsonb_build_object('set',pg_temp.v('claim')->>'setId','request',pg_temp.v('claim')->>'requestId','attempt',(pg_temp.v('claim')->>'attempt')::int),
  jsonb_build_object('set',pg_temp.id(8,20)::text,'request',(select request_id::text from private.space_catalog_variants where set_id=pg_temp.id(8,20) and ordinal=1),'attempt',1),
  'the background agent takes the renewed variation under its new request, as its first attempt');
select ok(strpos(pg_get_functiondef('public.retry_launch_generation(uuid,uuid,text)'::regprocedure),
  'perform private.renew_exhausted_launch_space_variants(p_team,g.id);') > 0,
  'retry_launch_generation renews the exhausted variations of its generation');

select * from finish();
rollback;
