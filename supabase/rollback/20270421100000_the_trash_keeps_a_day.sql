-- Takes 20270421100000 back: the trash keeps everything for seven days again, also what was deleted
-- while it kept one. What was erased meanwhile is not put back.
--   psql -v ON_ERROR_STOP=1 -f supabase/rollback/20270421100000_the_trash_keeps_a_day.sql
begin;
set local lock_timeout = '1900ms';
create or replace function private.space_trash_until(p_trashed_at timestamptz) returns timestamptz
language sql stable as $$ select p_trashed_at + interval '7 days' $$;
drop function if exists private.space_trash_day_since();
commit;
