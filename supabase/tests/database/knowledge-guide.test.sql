begin;
select plan(74);

-- 20270129400000 (+ 20270202100000 catalog-content, 20270202300000 without catalog-sheet): video hints. Places are a closed list, people read only videos that have an id and
-- their own marks, marks follow the video version, and the admin RPCs are admin only.

insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('09400000-0000-4000-8000-000000000001','authenticated','authenticated','guide-admin@test.invalid','{}','{}'),
 ('09400000-0000-4000-8000-000000000002','authenticated','authenticated','guide-a@test.invalid','{}','{}'),
 ('09400000-0000-4000-8000-000000000003','authenticated','authenticated','guide-b@test.invalid','{}','{}');
insert into public.admin_users(user_id) values ('09400000-0000-4000-8000-000000000001');

create function pg_temp.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', p_user::text, true), set_config('request.jwt.claims',
    jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true) $$;
grant execute on all functions in schema pg_temp to authenticated, anon;

select is((select count(*)::int from public.knowledge_places), 37, 'the closed list has 37 places');
select is((select array_agg(place) from public.knowledge_places where place in ('catalog-content','catalog-sheet')),
  array['catalog-content'], '«Змінити вміст» joined the list and «Редагувати таблицю» left it');
select ok((select bool_and(prosecdef) and bool_and(proconfig = array['search_path=""']) from pg_proc
  where oid in ('public.knowledge_guide_state()'::regprocedure,
    'public.knowledge_guide_mark(text,integer,text)'::regprocedure,
    'public.set_knowledge_guides_enabled(boolean)'::regprocedure,
    'public.admin_set_knowledge_video(text,text,integer)'::regprocedure,
    'public.admin_list_knowledge_videos()'::regprocedure)), 'all five are definer with an empty search_path');
select ok(not has_function_privilege('anon','public.knowledge_guide_state()','execute')
  and not has_function_privilege('anon','public.knowledge_guide_mark(text,integer,text)','execute')
  and not has_function_privilege('anon','public.admin_set_knowledge_video(text,text,integer)','execute'), 'anon calls none');
select ok(has_function_privilege('authenticated','public.knowledge_guide_state()','execute'), 'signed-in people read the state');
select ok(not has_table_privilege('authenticated','public.knowledge_videos','insert')
  and not has_table_privilege('authenticated','public.knowledge_guide_progress','insert')
  and not has_table_privilege('anon','public.knowledge_videos','select'), 'no direct writes, no anon reads');

-- Admin.
select pg_temp.as_user('09400000-0000-4000-8000-000000000002');
select throws_ok($$select public.admin_set_knowledge_video('explorer','M7lc1UVf-VE',60)$$, '42501', null, 'a plain person cannot set a video');
select throws_ok($$select * from public.admin_list_knowledge_videos()$$, '42501', null, 'a plain person cannot list');
select pg_temp.as_user('09400000-0000-4000-8000-000000000001');
select is(public.admin_set_knowledge_video('explorer','M7lc1UVf-VE',60) ->> 'version', '1', 'the first video is version 1');
select is(public.admin_set_knowledge_video('explorer','M7lc1UVf-VE',75) ->> 'version', '1', 'same id, new length: same version');
select is(public.admin_set_knowledge_video('tasks','abcdefghijk',30) ->> 'version', '1', 'a second place');
select throws_ok($$select public.admin_set_knowledge_video('nowhere','M7lc1UVf-VE',60)$$, '22023', null, 'an unknown place is refused');
select throws_ok($$select public.admin_set_knowledge_video('explorer','short',60)$$, '22023', null, 'a bad id is refused');
select throws_ok($$select public.admin_set_knowledge_video('explorer','M7lc1UVf-VE',901)$$, '22023', null, 'a length over 900 is refused');
select is((select count(*)::int from public.admin_list_knowledge_videos()), 37, 'the admin list has every place');
select is((select updated_by_email from public.admin_list_knowledge_videos() where place = 'explorer'),
  'guide-admin@test.invalid', 'the list names who changed it');

-- State and RLS.
select pg_temp.as_user('09400000-0000-4000-8000-000000000002');
select is(public.knowledge_guide_state() -> 'enabled', 'true'::jsonb, 'hints are on by default');
select is(jsonb_array_length(public.knowledge_guide_state() -> 'videos'), 2, 'two videos');
select is((public.knowledge_guide_state() #> '{videos,0}') - '{id,video_version,title_uk,title_en,total}'::text[],
  '{"place": "explorer", "version": 1, "youtube_id": "M7lc1UVf-VE", "duration_seconds": 75}'::jsonb, 'the video shape the released web reads');

-- Marks.
select is(public.knowledge_guide_mark('explorer', 1, 'completed'), '{"place": "explorer", "opened": true, "completed": true, "dismissed": true, "video_version": 1}'::jsonb, 'completed also opens');
select is(public.knowledge_guide_mark('tasks', 1, 'opened'), '{"place": "tasks", "opened": true, "completed": false, "dismissed": false, "video_version": 1}'::jsonb, 'opened alone');
select is(public.knowledge_guide_mark('tasks', 2, 'opened'), null, 'a version the video does not have does nothing');
select throws_ok($$select public.knowledge_guide_mark('tasks', 1, 'bogus')$$, '22023', null, 'an unknown event is refused');
select is(jsonb_array_length(public.knowledge_guide_state() -> 'progress'), 2, 'the person sees their two rows');

select pg_temp.as_user('09400000-0000-4000-8000-000000000003');
select is(jsonb_array_length(public.knowledge_guide_state() -> 'progress'), 0, 'another person sees none of them');
set local role authenticated;
select is((select count(*)::int from public.knowledge_guide_progress), 0, 'RLS hides other rows');
reset role;

-- A new version resets the marks; an old one does nothing.
select pg_temp.as_user('09400000-0000-4000-8000-000000000001');
select is(public.admin_set_knowledge_video('explorer','ZZZZZZZZZZZ',60) ->> 'version', '2', 'a new id raises the version');
select pg_temp.as_user('09400000-0000-4000-8000-000000000002');
select is(public.knowledge_guide_mark('explorer', 1, 'opened'), null, 'the old version does nothing');
select is(public.knowledge_guide_mark('explorer', 2, 'opened'), '{"place": "explorer", "opened": true, "completed": false, "dismissed": false, "video_version": 2}'::jsonb, 'the new version starts clean');

-- 20270129410000: dismissing one sign.
select is(public.knowledge_guide_mark('explorer', 2, 'dismissed'), '{"place": "explorer", "opened": true, "completed": false, "dismissed": true, "video_version": 2}'::jsonb, 'dismissed hides the sign');
select is((public.knowledge_guide_state() #>> '{progress,0}')::jsonb ->> 'dismissed', 'true', 'the state carries dismissed');
select is(public.knowledge_guide_mark('explorer', 2, 'restored'), '{"place": "explorer", "opened": true, "completed": false, "dismissed": false, "video_version": 2}'::jsonb, 'restored brings it back');
select is(public.knowledge_guide_mark('explorer', 2, 'restored') ->> 'dismissed', 'false', 'restored twice is harmless');
select is(public.knowledge_guide_mark('tasks', 1, 'restored') ->> 'opened', 'true', 'restored keeps opened');
select pg_temp.as_user('09400000-0000-4000-8000-000000000001');
select public.admin_set_knowledge_video('tasks', 'abcdefghijk', 30);
select pg_temp.as_user('09400000-0000-4000-8000-000000000002');
select is(public.knowledge_guide_mark('tasks', 1, 'dismissed'), '{"place": "tasks", "opened": true, "completed": false, "dismissed": true, "video_version": 1}'::jsonb, 'dismissed needs no new open');
select is(public.knowledge_guide_mark('tasks', 1, 'restored') ->> 'dismissed', 'false', 'a dismissed sign is restored');
select is(public.knowledge_guide_mark('tasks', 1, 'completed') ->> 'dismissed', 'true', 'completed also dismisses');
select pg_temp.as_user('09400000-0000-4000-8000-000000000001');
select public.admin_set_knowledge_video('tasks', 'kkkkkkkkkkk', 30);
select pg_temp.as_user('09400000-0000-4000-8000-000000000002');
select is(public.knowledge_guide_mark('tasks', 2, 'dismissed') ->> 'opened', 'false', 'a new version reset everything, dismissed without opened is fine');

-- Off switch and a place without a video.
select is(public.set_knowledge_guides_enabled(false), false, 'hints switched off');
select is(public.knowledge_guide_state() -> 'enabled', 'false'::jsonb, 'state says off');
select pg_temp.as_user('09400000-0000-4000-8000-000000000001');
select public.admin_set_knowledge_video('tasks', null, null);
select pg_temp.as_user('09400000-0000-4000-8000-000000000002');
select is(jsonb_array_length(public.knowledge_guide_state() -> 'videos'), 1, 'a place without an id is not served');

-- 20270325140000: a place holds an ordered list ---------------------------------------------------

select ok((select bool_and(prosecdef) and bool_and(proconfig = array['search_path=""'])
    and not bool_or(has_function_privilege('anon', oid, 'execute')) from pg_proc
  where proname in ('knowledge_guide_list','knowledge_video_watched','admin_list_knowledge_place_videos',
    'admin_save_knowledge_place_video','admin_remove_knowledge_place_video','admin_order_knowledge_place_videos')),
  'the new six are definer with an empty search_path, and closed to anon');
select ok(not has_function_privilege('authenticated','private.save_knowledge_video(integer,text,text,integer,text,text)','execute')
  and not has_function_privilege('authenticated','private.knowledge_watch(uuid,integer,integer)','execute')
  and not has_function_privilege('authenticated','private.knowledge_videos_for(uuid)','execute')
  and not has_table_privilege('authenticated','public.knowledge_video_progress','insert'), 'helpers and marks have no direct way in');

select throws_ok($$select public.admin_save_knowledge_place_video(null,'members','aaaaaaaaaa1',40,null,null)$$, '42501', null, 'a plain person cannot add');
select throws_ok($$select public.admin_remove_knowledge_place_video(1)$$, '42501', null, 'nor remove');
select throws_ok($$select public.admin_order_knowledge_place_videos('members','{}')$$, '42501', null, 'nor order');
select throws_ok($$select * from public.admin_list_knowledge_place_videos()$$, '42501', null, 'nor read the drafts');

create temp table v(name text primary key, id integer);
grant select on v to authenticated;
select pg_temp.as_user('09400000-0000-4000-8000-000000000001');
insert into v values ('one', public.admin_save_knowledge_place_video(null,'members','aaaaaaaaaa1',40,'Запросити людину','Invite a person'));
insert into v values ('two', public.admin_save_knowledge_place_video(null,'members','aaaaaaaaaa2',50,'  ',null));
insert into v values ('draft', public.admin_save_knowledge_place_video(null,'members',null,null,'Прибрати людину',null));
select is((select array_agg(title_uk) from public.admin_list_knowledge_place_videos() where place='members'),
  array['Запросити людину', null, 'Прибрати людину'], 'added in order; a blank title is none; the admin sees the draft');
select throws_ok($$select public.admin_save_knowledge_place_video(null,'members','aaaaaaaaaa1',40,null,null)$$, '22023', 'KNOWLEDGE_VIDEO_REPEATED', 'the same video twice in a place is refused');
select throws_ok($$select public.admin_save_knowledge_place_video(null,'members','aaaaaaaaaa3',null,null,null)$$, '22023', 'INVALID_INPUT', 'a video without a length is refused');
select throws_ok($$select public.admin_save_knowledge_place_video(-1,'members','aaaaaaaaaa3',10,null,null)$$, '22023', 'KNOWLEDGE_VIDEO_GONE', 'a removed video cannot be saved');

select pg_temp.as_user('09400000-0000-4000-8000-000000000003');
select is((select jsonb_agg(e.item ->> 'youtube_id') from jsonb_array_elements(public.knowledge_guide_list()) as e(item) where e.item ->> 'place' = 'members'),
  '["aaaaaaaaaa1", "aaaaaaaaaa2"]'::jsonb, 'people get the list in order, without the draft');
create function pg_temp.members() returns jsonb language sql as $$
  select e.item from jsonb_array_elements(public.knowledge_guide_state() -> 'videos') as e(item) where e.item ->> 'place' = 'members' $$;
select is(pg_temp.members() ->> 'youtube_id', 'aaaaaaaaaa1', 'the pin shows the first');
select is(pg_temp.members() -> 'total', '2'::jsonb, 'and how many there are');
select is(pg_temp.members() -> 'version', '2'::jsonb, 'the version is the place''s: two videos came');

select is((select jsonb_agg(p.item) from jsonb_array_elements(public.knowledge_video_watched((select id from v where name='one'), 1) -> 'progress') as p(item)),
  '[{"place": "members", "opened": true, "completed": false, "dismissed": false, "video_version": 2}]'::jsonb, 'one of two watched: the place is not done');
select is(pg_temp.members() ->> 'youtube_id', 'aaaaaaaaaa2', 'the pin moves to the next');
select is(public.knowledge_video_watched((select id from v where name='one'), 9), null, 'a version the video does not have does nothing');
select is(public.knowledge_video_watched((select id from v where name='draft'), 1), null, 'nor a draft');
select is(public.knowledge_guide_mark('members', 2, 'completed'),
  '{"place": "members", "opened": true, "completed": true, "dismissed": true, "video_version": 2}'::jsonb, 'the released web finishes the last one: the place is done');
select is(pg_temp.members() ->> 'youtube_id', 'aaaaaaaaaa1', 'all watched: the first again');

select pg_temp.as_user('09400000-0000-4000-8000-000000000001');
select throws_ok($$select public.admin_order_knowledge_place_videos('members', (select array_agg(id) from v where name <> 'two'))$$, '22023', 'KNOWLEDGE_ORDER_STALE', 'an order that misses a video is refused');
select throws_ok($$select public.admin_order_knowledge_place_videos('members', (select array_agg(id) || max(id) from v))$$, '22023', 'KNOWLEDGE_ORDER_STALE', 'and one that repeats a video');
select public.admin_order_knowledge_place_videos('members', (select array_agg(id order by name desc) from v));
select is((select array_agg(l.id) from public.admin_list_knowledge_place_videos() l where l.place='members'),
  (select array_agg(id order by name desc) from v), 'the new order holds');
select public.admin_save_knowledge_place_video((select id from v where name='one'),'members','aaaaaaaaaa1',41,'Нова назва',null);
select pg_temp.as_user('09400000-0000-4000-8000-000000000003');
select is(pg_temp.members() -> 'version', '2'::jsonb, 'an order, a title and a length bring no «new»');
select is(pg_temp.members() ->> 'youtube_id', 'aaaaaaaaaa2', 'the first by the new order');

select pg_temp.as_user('09400000-0000-4000-8000-000000000001');
select public.admin_save_knowledge_place_video((select id from v where name='draft'),'members','aaaaaaaaaa4',30,'Прибрати людину',null);
select pg_temp.as_user('09400000-0000-4000-8000-000000000003');
select is(pg_temp.members() ->> 'youtube_id' || (pg_temp.members() ->> 'version'), 'aaaaaaaaaa43', 'a video that came is «new», and it is the one shown');
set local role authenticated;
select is((select count(*)::int from public.knowledge_video_progress), 2, 'a person reads their own watched videos');
reset role;
select pg_temp.as_user('09400000-0000-4000-8000-000000000002');
set local role authenticated;
select is((select count(*)::int from public.knowledge_video_progress p join public.knowledge_videos k on k.id = p.video_id where k.place = 'members'), 0, 'and nobody else''s');
reset role;

select pg_temp.as_user('09400000-0000-4000-8000-000000000001');
select is(public.admin_remove_knowledge_place_video((select id from v where name='two')), true, 'removed');
select is(public.admin_remove_knowledge_place_video((select id from v where name='two')), false, 'removed twice is harmless');
select is((select count(*)::int from public.knowledge_video_progress where video_id = (select id from v where name='two')), 0, 'its marks went with it');
select is(public.admin_set_knowledge_video('members','aaaaaaaaaa5',20) ->> 'youtube_id', 'aaaaaaaaaa5', 'the released admin page changes the first');
select is((select count(*)::int from public.knowledge_videos where place='members'), 2, 'and adds nothing to a place that has videos');

select * from finish();
rollback;
