begin;
select plan(21);
select ok(not has_table_privilege('authenticated', 'private.launch_name_templates', 'select,insert,update,delete'),
  'template storage is private');
select ok(not has_function_privilege('anon', 'public.get_launch_name_templates(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.get_launch_name_templates(uuid)', 'execute'),
  'the settings projection requires an authenticated caller');
select ok(not has_function_privilege('anon', 'public.set_launch_name_templates(uuid,text,text,jsonb,jsonb)', 'execute'),
  'the settings writer is unavailable to anonymous callers');
select ok(private.launch_name_template_valid(null, array['date']), 'SQL null selects the default template');
select ok(private.launch_name_template_valid(
  '[{"kind":"field","field":"date","format":"DD/MM"},{"kind":"text","text":"  "}]', array['date']),
  'date formatting and literal whitespace are accepted');
select ok(not private.launch_name_template_valid(
  '[{"kind":"field","field":"offer","format":"usd"}]', array['offer']),
  'formats are restricted to their associated field');
select ok(not private.launch_name_template_valid(
  '[{"kind":"field","field":"offer"}]', array['creative']),
  'a field must be in the palette for this template');
select throws_ok(
  $$select public.set_launch_name_templates('c0790000-0000-4000-8000-000000000001', null, 'name-templates', null, null)$$,
  '42501', 'PERMISSION_DENIED', 'a missing team membership cannot change templates');
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0790000-0000-4000-8000-000000000002','authenticated','authenticated','079-owner@test.invalid','{}','{}'),
 ('c0790000-0000-4000-8000-000000000003','authenticated','authenticated','079-viewer@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes)
values ('c0790000-0000-4000-8000-000000000002',1000000000),
       ('c0790000-0000-4000-8000-000000000003',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot)
values ('c0790000-0000-4000-8000-000000000001','Launch templates',
  'c0790000-0000-4000-8000-000000000002','r2',true);
insert into public.team_members(team_id,user_id,base_role) values
 ('c0790000-0000-4000-8000-000000000001','c0790000-0000-4000-8000-000000000002','admin'),
 ('c0790000-0000-4000-8000-000000000001','c0790000-0000-4000-8000-000000000003','viewer')
on conflict do nothing;

set local role authenticated;
set local "request.jwt.claim.sub" = 'c0790000-0000-4000-8000-000000000002';
select is(public.get_launch_name_templates('c0790000-0000-4000-8000-000000000001'), null::jsonb,
  'an unconfigured team uses the default');
select is(public.set_launch_name_templates('c0790000-0000-4000-8000-000000000001',null,'template-create',
  '[{"kind":"text","text":"  Intro  "},{"kind":"field","field":"catalogMarker"}]',null), '{"version":"1"}'::jsonb,
  'owner sets the campaign format with a catalog marker');
select is(public.set_launch_name_templates('c0790000-0000-4000-8000-000000000001',null,'template-create',
  '[{"kind":"text","text":"  Intro  "},{"kind":"field","field":"catalogMarker"}]',null), '{"version":"1"}'::jsonb,
  'retry returns the accepted version even when the expected version is now stale');
select throws_ok(
  $$select public.set_launch_name_templates('c0790000-0000-4000-8000-000000000001',null,'template-stale',null,null)$$,
  '40001','LAUNCH_VERSION_CONFLICT','a new request cannot overwrite the current version');
set local "request.jwt.claim.sub" = 'c0790000-0000-4000-8000-000000000003';
select is(public.get_launch_name_templates('c0790000-0000-4000-8000-000000000001')->'campaign',
  '[{"kind":"text","text":"  Intro  "},{"kind":"field","field":"catalogMarker"}]'::jsonb,'viewer reads the saved literal text and catalog marker');
select throws_ok(
  $$select public.set_launch_name_templates('c0790000-0000-4000-8000-000000000001','1','template-viewer',null,null)$$,
  '42501','PERMISSION_DENIED','viewer cannot edit the template');
reset role;
set local "request.jwt.claim.sub" = '';
select ok(not has_function_privilege('authenticated',
  'public.service_launch_name_template_context(uuid,uuid,uuid)', 'execute'),
  'the generation context requires service authority');
select is(public.service_launch_name_template_context(
  'c0790000-0000-4000-8000-000000000001','c0790000-0000-4000-8000-000000000002')->>'version',
  '1', 'admission can resolve the current version');
select throws_ok($$select public.service_accept_launch_generation_before_video(
  'c0790000-0000-4000-8000-000000000001','c0790000-0000-4000-8000-000000000006',
  'c0790000-0000-4000-8000-000000000002','1','template-admit','digest','{}','{}',
  '{"nameTemplateVersion":null}')$$,
  '40001','LAUNCH_VERSION_CONFLICT','stale template fails before generation is admitted');
select throws_ok($$select public.service_accept_launch_generation_before_video(
  'c0790000-0000-4000-8000-000000000001','c0790000-0000-4000-8000-000000000006',
  'c0790000-0000-4000-8000-000000000002','1','template-admit','digest','{}','{}',
  '{"nameTemplateVersion":"1"}')$$,
  'P0002','NOT_FOUND','a current template proceeds to the normal launch lookup');
select ok(not has_function_privilege('authenticated',
  'public.service_bind_launch_campaign_names(uuid,uuid,uuid,text,text,text,jsonb)', 'execute')
  and has_function_privilege('service_role',
  'public.service_bind_launch_campaign_names(uuid,uuid,uuid,text,text,text,jsonb)', 'execute'),
  'only the service can bind authoritative campaign names');
select ok(not has_function_privilege('authenticated',
  'public.service_launch_bound_catalog_name(uuid,uuid,uuid)', 'execute'),
  'the generation name projection is service-only');
select is(public.service_launch_bound_catalog_name(
  'c0790000-0000-4000-8000-000000000001','c0790000-0000-4000-8000-000000000006',
  'c0790000-0000-4000-8000-000000000002'),null::text,
  'an absent generation produces no catalog name');
select * from finish();
rollback;
