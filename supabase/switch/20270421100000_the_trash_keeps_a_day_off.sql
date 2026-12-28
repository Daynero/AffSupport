-- Not a migration. Takes ..._on.sql back: everything in the trash has seven days again, also what was
-- deleted while it had one. What was erased meanwhile is not put back.
--   psql -v ON_ERROR_STOP=1 -f supabase/switch/20270421100000_the_trash_keeps_a_day_off.sql
begin;
set local lock_timeout = '1900ms';
create or replace function private.space_trash_day_since() returns timestamptz
  language sql immutable set search_path = '' as $$ select 'infinity'::timestamptz $$;
commit;
select private.space_trash_day_since() as one_day_since,
       private.space_trash_until(now()) - now() as deleted_now_stays;
