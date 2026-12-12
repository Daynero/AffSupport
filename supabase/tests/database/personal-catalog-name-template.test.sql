begin;
select plan(23);

-- 20261231960000: a member's own catalog name template, checked like the space's.
select ok(not has_function_privilege('authenticated',
  'private.personal_catalog_name_template(jsonb)', 'execute'),
  'the template check is not callable by end users');
select ok(not has_function_privilege('anon',
  'private.personal_catalog_name_template(jsonb)', 'execute'),
  'the template check is not callable anonymously');
select ok(not has_function_privilege('anon',
    'public.service_accept_launch_generation_before_video(uuid,uuid,uuid,text,text,text,jsonb,jsonb,jsonb)', 'execute')
  and not has_function_privilege('authenticated',
    'public.service_accept_launch_generation_before_video(uuid,uuid,uuid,text,text,text,jsonb,jsonb,jsonb)', 'execute'),
  'the replaced launch admission keeps its service-only grants');
select ok(not has_function_privilege('anon',
    'public.service_admit_quick_catalogs(uuid,uuid,uuid,jsonb)', 'execute')
  and not has_function_privilege('authenticated',
    'public.service_admit_quick_catalogs(uuid,uuid,uuid,jsonb)', 'execute'),
  'the patched quick catalog admission keeps its service-only grants');
select is(private.personal_catalog_name_template(null), null::jsonb,
  'no own template leaves the space''s');
select is(private.personal_catalog_name_template(
  '[{"kind":"text","text":"MY_"},{"kind":"field","field":"creative"},{"kind":"field","field":"date","format":"DD/MM"}]'),
  '[{"kind":"text","text":"MY_"},{"kind":"field","field":"creative"},{"kind":"field","field":"date","format":"DD/MM"}]'::jsonb,
  'a catalog template is accepted as sent');
select throws_ok($$select private.personal_catalog_name_template('[{"kind":"field","field":"budget"}]')$$,
  '22023', 'INVALID_INPUT', 'a campaign field is refused');
select throws_ok($$select private.personal_catalog_name_template('[]')$$,
  '22023', 'INVALID_INPUT', 'an empty template is refused');
select throws_ok($$select private.personal_catalog_name_template('null')$$,
  '22023', 'INVALID_INPUT', 'a JSON null is refused');
select throws_ok($$select private.personal_catalog_name_template(
  (select jsonb_agg(jsonb_build_object('kind','text','text',repeat('x',200))) from generate_series(1,60)))$$,
  '22023', 'INVALID_INPUT', 'a template past 8 KiB is refused');

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data)
values ('c0796000-0000-4000-8000-000000000001','authenticated','authenticated','own-template@test.invalid','{}','{}'),
  ('c0796000-0000-4000-8000-000000000007','authenticated','authenticated','own-template-editor@test.invalid','{}','{}'),
  ('c0796000-0000-4000-8000-000000000008','authenticated','authenticated','own-template-stranger@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes)
values ('c0796000-0000-4000-8000-000000000001',1000000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot)
values ('c0796000-0000-4000-8000-000000000002','Own templates','c0796000-0000-4000-8000-000000000001','r2',true);
insert into public.team_members(team_id,user_id,base_role)
values ('c0796000-0000-4000-8000-000000000002','c0796000-0000-4000-8000-000000000001','admin')
on conflict do nothing;
insert into public.team_members(team_id,user_id,base_role)
values ('c0796000-0000-4000-8000-000000000002','c0796000-0000-4000-8000-000000000007','editor');
insert into private.launch_name_templates(team_id,catalog) values (
  'c0796000-0000-4000-8000-000000000002','[{"kind":"text","text":"space"}]');

-- Launches: an unusable own template is refused before anything is admitted; a usable one goes on
-- to the space's template version check, the next step of an admission.
select throws_ok($$select public.service_accept_launch_generation_before_video(
  'c0796000-0000-4000-8000-000000000002','c0796000-0000-4000-8000-000000000006',
  'c0796000-0000-4000-8000-000000000001','1','own-template-admit','digest','{}','{}',
  '{"nameTemplateVersion":"1","catalogNameTemplate":[{"kind":"field","field":"budget"}]}')$$,
  '22023','INVALID_INPUT','an unusable own template refuses the launch before admission');
select throws_ok($$select public.service_accept_launch_generation_before_video(
  'c0796000-0000-4000-8000-000000000002','c0796000-0000-4000-8000-000000000006',
  'c0796000-0000-4000-8000-000000000001','1','own-template-admit','digest','{}','{}',
  '{"nameTemplateVersion":"2","catalogNameTemplate":[{"kind":"text","text":"MY_"}]}')$$,
  'PT409','LAUNCH_VERSION_CONFLICT','a usable own template proceeds to the space''s version check');

-- Quick catalogs: the own template is frozen into each row in place of the space's.
create function pg_temp.admit_as(p_actor uuid, p_key uuid, p_template jsonb) returns jsonb language sql as $$
  select public.service_admit_quick_catalogs(
    'c0796000-0000-4000-8000-000000000002', p_actor, p_key,
    jsonb_build_array(
      jsonb_build_object('teamId','c0796000-0000-4000-8000-000000000002',
        'sourceLink','https://example.invalid/','productCount',1)
      || case when p_template is null then '{}'::jsonb
              else jsonb_build_object('catalogNameTemplate', p_template) end))
$$;
create function pg_temp.admit(p_key uuid, p_template jsonb) returns jsonb language sql as $$
  select pg_temp.admit_as('c0796000-0000-4000-8000-000000000001', p_key, p_template)
$$;
-- Reads the frozen name of an admitted batch. A function call and a read of the rows it wrote
-- cannot share one statement (the read keeps the older snapshot), so the helper reads in its own.
create function pg_temp.frozen(p_actor uuid, p_key uuid, p_template jsonb) returns text language plpgsql as $$
declare receipt jsonb;
begin
  receipt := pg_temp.admit_as(p_actor, p_key, p_template);
  return (select request#>>'{nameSnapshot,catalog,0,text}' from private.quick_catalog_rows
    where attempt_id = (receipt->>'id')::uuid);
end $$;
select is(pg_temp.frozen('c0796000-0000-4000-8000-000000000001','c0796000-0000-4000-8000-000000000003','[{"kind":"text","text":"MY_"},{"kind":"field","field":"creative"}]'),
  'MY_', 'a batch with an own template is named by it');
create function pg_temp.frozen_has_own_key() returns boolean language plpgsql as $$
declare receipt jsonb;
begin
  receipt := pg_temp.admit('c0796000-0000-4000-8000-000000000003',
    '[{"kind":"text","text":"MY_"},{"kind":"field","field":"creative"}]');
  return exists (select 1 from private.quick_catalog_rows
    where attempt_id = (receipt->>'id')::uuid and request ? 'catalogNameTemplate');
end $$;
select ok(not pg_temp.frozen_has_own_key(), 'the own template is kept only in the frozen name snapshot');
select is(pg_temp.admit('c0796000-0000-4000-8000-000000000003',
    '[{"kind":"text","text":"MY_"},{"kind":"field","field":"creative"}]'),
  pg_temp.admit('c0796000-0000-4000-8000-000000000003',
    '[{"kind":"text","text":"MY_"},{"kind":"field","field":"creative"}]'),
  'a replay with the same template returns the same receipt');
select throws_ok($$select pg_temp.admit('c0796000-0000-4000-8000-000000000003',
    '[{"kind":"text","text":"OTHER_"}]')$$,
  'PT409','REQUEST_REUSE_CONFLICT','a retry cannot swap the template of an admitted batch');
select is(pg_temp.frozen('c0796000-0000-4000-8000-000000000001','c0796000-0000-4000-8000-000000000004',null),
  'space', 'a batch without one is named by the space''s template, as before');
select throws_ok($$select pg_temp.admit('c0796000-0000-4000-8000-000000000005',
    '[{"kind":"field","field":"budget"}]')$$,
  '22023','INVALID_INPUT','an unusable own template is refused with the batch');


-- Isolation: a member's own template names only their own requests. Another member's batch with
-- the same attempt key is a separate attempt named by their template, and one without a template
-- is named by the space's; the first member's frozen rows do not change.
select is(pg_temp.frozen('c0796000-0000-4000-8000-000000000007','c0796000-0000-4000-8000-000000000003','[{"kind":"text","text":"EDITOR_"}]'),
  'EDITOR_', 'another member''s batch with the same key is theirs, named by their own template');
select is(pg_temp.frozen('c0796000-0000-4000-8000-000000000001','c0796000-0000-4000-8000-000000000003','[{"kind":"text","text":"MY_"},{"kind":"field","field":"creative"}]'),
  'MY_', 'the first member''s frozen rows keep their own template');
select is(pg_temp.frozen('c0796000-0000-4000-8000-000000000007','c0796000-0000-4000-8000-000000000009',null),
  'space', 'another member''s batch without one is named by the space''s, not a colleague''s');

-- Someone outside the space is refused before their template is looked at.
select throws_ok($$select pg_temp.admit_as('c0796000-0000-4000-8000-000000000008',
    'c0796000-0000-4000-8000-00000000000a', '[{"kind":"text","text":"MY_"}]')$$,
  '42501','PERMISSION_DENIED','a stranger''s quick catalog batch is refused');
select throws_ok($$select public.service_accept_launch_generation_before_video(
  'c0796000-0000-4000-8000-000000000002','c0796000-0000-4000-8000-000000000006',
  'c0796000-0000-4000-8000-000000000008','1','own-template-stranger','digest','{}','{}',
  '{"nameTemplateVersion":"1","catalogNameTemplate":[{"kind":"text","text":"MY_"}]}')$$,
  '42501','PERMISSION_DENIED','a stranger''s launch is refused');

select * from finish();
rollback;
