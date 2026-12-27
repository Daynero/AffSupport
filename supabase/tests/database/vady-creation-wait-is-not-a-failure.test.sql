begin;
select plan(3);

-- Vady 2026-12-13 (b83e5bc4, 20270102110000): a creation waiting for its re-stitched video stands
-- `interrupted` with no code. It is a failure only when it has stood so for over an hour; one that
-- ended with a code is a failure at once.
insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
 ('c1213000-0000-4000-8000-000000000001','authenticated','authenticated','vady-wait@test.invalid','{}','{}');
insert into public.storage_r2_pilots(user_id,max_space_bytes) values ('c1213000-0000-4000-8000-000000000001',50000000);
insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values
 ('c1213000-0000-4000-8000-000000000011','Vady waits','c1213000-0000-4000-8000-000000000001','r2',true);

insert into private.catalog_generation_intents(id,team_id,video_material_id,actor_id,request_key,request_digest,request_payload,variant,state,checkpoint,created_at,updated_at)
select ('c1213000-0000-4000-8000-0000000003'||lpad(n::text,2,'0'))::uuid,'c1213000-0000-4000-8000-000000000011',
  gen_random_uuid(),'c1213000-0000-4000-8000-000000000001','w'||n,'d','{}',n,'interrupted',
  case n when 3 then '{"videoPreparationPending":false,"safeErrorCode":"DRIVE_UNAVAILABLE"}'::jsonb
         else '{"videoPreparationPending":true,"safeErrorCode":null}'::jsonb end,
  case n when 2 then now() - interval '2 hours' else now() end, now()
from generate_series(1,3) n;

create function pg_temp.ids(p_cause text) returns text language sql as $$
  select coalesce(string_agg(right(id, 2), ',' order by id), '-')
  from private.vady_check_catalog_creation_failed() c,
       lateral jsonb_array_elements_text(c.evidence->'ids') as id
  where c.team_id = 'c1213000-0000-4000-8000-000000000011' and c.cause_key = p_cause $$;

select is(pg_temp.ids('generation_interrupted:none'), '02', 'only the wait that is over an hour old is reported');
select is(pg_temp.ids('generation_interrupted:drive_unavailable'), '03', 'a coded interruption is reported at once');
select is((select count(*)::integer from private.vady_check_catalog_creation_failed()
           where team_id = 'c1213000-0000-4000-8000-000000000011'), 2, 'nothing else is reported for the space');

select * from finish();
rollback;
