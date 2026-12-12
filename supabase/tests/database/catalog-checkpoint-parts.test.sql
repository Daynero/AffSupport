begin;
select plan(16);

-- 20261228900000: a catalog being made keeps its sheet, recipe, pictures and texts beside its
-- checkpoint, written once, so every other checkpoint write stays small.
select has_table('private', 'catalog_generation_intent_parts', 'the parts have their own table');
select ok(exists(select 1 from pg_trigger where tgrelid = 'private.catalog_generation_intent_parts'::regclass
                   and tgname = 'task_cleanup_reference_fence'), 'the parts keep the attachment cleanup fence');
select ok(private.task_cleanup_coverage_verified(), 'attachment cleanup still covers every table');

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c0289000-0000-4000-8000-000000000001','authenticated','authenticated','parts-owner@test.invalid','{}','{}');
insert into public.admin_users(user_id) values('c0289000-0000-4000-8000-000000000001');
insert into public.teams(id,name,owner_id) values
 ('c0289000-0000-4000-8000-000000000011','Checkpoint parts','c0289000-0000-4000-8000-000000000001');
insert into public.team_members(team_id,user_id,base_role) values
 ('c0289000-0000-4000-8000-000000000011','c0289000-0000-4000-8000-000000000001','admin') on conflict do nothing;

-- Two intents with a live lease: one begun now, one begun before the migration (its big keys
-- inside the checkpoint).
set local session_replication_role = replica;
insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,
  request_payload,variant,state,checkpoint,lease_owner,lease_expires_at,fence) values
 ('c0289000-0000-4000-8000-000000000101','c0289000-0000-4000-8000-000000000011',gen_random_uuid(),
  'c0289000-0000-4000-8000-000000000001','product-catalog:parts-new',repeat('a',64),'{}',1,'planning','{}',
  'c0289000-0000-4000-8000-000000000201',clock_timestamp()+interval '1 hour',7),
 ('c0289000-0000-4000-8000-000000000102','c0289000-0000-4000-8000-000000000011',gen_random_uuid(),
  'c0289000-0000-4000-8000-000000000001','product-catalog:parts-old',repeat('b',64),'{}',1,'planning',
  '{"rowRecipe":[{"n":1}],"images":[{"driveFileId":"old"}],"step":"old"}',
  'c0289000-0000-4000-8000-000000000201',clock_timestamp()+interval '1 hour',7);
set local session_replication_role = origin;

create function pg_temp.write(p_intent uuid, p_patch jsonb, p_owner uuid default 'c0289000-0000-4000-8000-000000000201')
returns void language sql as $$
  select public.service_checkpoint_catalog_intent('c0289000-0000-4000-8000-000000000011', p_intent,
    'c0289000-0000-4000-8000-000000000001', p_owner, '7', 'planning', p_patch)
$$;
create function pg_temp.stored(p_intent uuid) returns jsonb language sql as $$
  select checkpoint from private.catalog_generation_intents where id = p_intent
$$;
create function pg_temp.parts(p_intent uuid) returns text[] language sql as $$
  select coalesce(array_agg(part order by part), '{}') from private.catalog_generation_intent_parts where intent_id = p_intent
$$;

-- A new intent: the sheet goes beside the checkpoint, the small key into it.
select pg_temp.write('c0289000-0000-4000-8000-000000000101', '{"sheetRows":[["h1"],["h2"],["ID-1"]],"step":"a"}');
select is(pg_temp.parts('c0289000-0000-4000-8000-000000000101'), array['sheetRows'], 'the sheet is written beside the checkpoint');
select is(pg_temp.stored('c0289000-0000-4000-8000-000000000101'), '{"step":"a"}'::jsonb, 'the checkpoint keeps only small state');
select is(private.catalog_intent_full_checkpoint('c0289000-0000-4000-8000-000000000101',
            pg_temp.stored('c0289000-0000-4000-8000-000000000101')),
  '{"step":"a","sheetRows":[["h1"],["h2"],["ID-1"]]}'::jsonb, 'read whole, the checkpoint is what was written');
select pg_temp.write('c0289000-0000-4000-8000-000000000101', '{"step":"b"}');
select is(private.catalog_intent_part('c0289000-0000-4000-8000-000000000101',
            pg_temp.stored('c0289000-0000-4000-8000-000000000101'), 'sheetRows'),
  '[["h1"],["h2"],["ID-1"]]'::jsonb, 'a small write leaves the sheet where it is');
select is(pg_temp.stored('c0289000-0000-4000-8000-000000000101'), '{"step":"b"}'::jsonb, 'and changes only the small state');

-- An intent begun before: read as it is, its keys moved out by its first write.
select is(private.catalog_intent_part('c0289000-0000-4000-8000-000000000102',
            pg_temp.stored('c0289000-0000-4000-8000-000000000102'), 'rowRecipe'),
  '[{"n":1}]'::jsonb, 'an intent begun before is read from its own checkpoint');
select pg_temp.write('c0289000-0000-4000-8000-000000000102', '{"images":[{"driveFileId":"new"}],"step":"next"}');
select is(pg_temp.parts('c0289000-0000-4000-8000-000000000102'), array['images','rowRecipe'],
  'its first write moves its big keys out');
select is(pg_temp.stored('c0289000-0000-4000-8000-000000000102'), '{"step":"next"}'::jsonb,
  'and leaves its checkpoint small');
select is(private.catalog_intent_full_checkpoint('c0289000-0000-4000-8000-000000000102',
            pg_temp.stored('c0289000-0000-4000-8000-000000000102')),
  '{"step":"next","rowRecipe":[{"n":1}],"images":[{"driveFileId":"new"}]}'::jsonb,
  'the newer value wins and the moved one is kept');

-- A refused write writes nothing beside the checkpoint either.
select throws_ok(
  $$select pg_temp.write('c0289000-0000-4000-8000-000000000101', '{"texts":[{"title":"x"}]}', gen_random_uuid())$$,
  '55000', 'LEASE_MISMATCH', 'a write without the lease is refused');
select is(pg_temp.parts('c0289000-0000-4000-8000-000000000101'), array['sheetRows'], 'and leaves no part behind');

-- No function reads the four keys from a checkpoint directly any more, and the Edge Function is
-- handed the checkpoint whole.
select is((select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public','private') and p.prokind = 'f'
    and pg_get_functiondef(p.oid) ~ '[a-z_]+\.checkpoint\s*->\s*''(sheetRows|rowRecipe|images|texts)'''), 0,
  'every reader goes through catalog_intent_part');
select ok((select prosrc from pg_proc where oid = 'private.catalog_image_begin_intent_legacy(uuid,uuid,uuid,text,jsonb,uuid)'::regprocedure)
  ~ 'catalog_intent_full_checkpoint', 'the Edge Function reads the checkpoint with its parts');

select * from finish();
rollback;
