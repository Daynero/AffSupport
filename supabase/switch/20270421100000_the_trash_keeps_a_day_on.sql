-- Not a migration. Run once, right after the web that says «1 day» is promoted to production:
--   psql -v ON_ERROR_STOP=1 -f supabase/switch/20270421100000_the_trash_keeps_a_day_on.sql
-- What is deleted from this moment on stays in the trash for one day; what already lies there keeps
-- its seven. Run a second time, it keeps the first moment. Back: ..._off.sql beside it.
begin;
set local lock_timeout = '1900ms';
do $switch$
begin
  if to_regprocedure('private.space_trash_day_since()') is null then
    raise exception 'TRASH_DAY_NOT_LAID: 20270421100000 comes first' using errcode = '55000';
  end if;
  if private.space_trash_day_since() = 'infinity' then
    execute format(
      'create or replace function private.space_trash_day_since() returns timestamptz
         language sql immutable set search_path = '''' as %L',
      format('select %L::timestamptz', clock_timestamp()));
  end if;
end;
$switch$;
commit;
select private.space_trash_day_since() as one_day_since,
       private.space_trash_until(now()) - now() as deleted_now_stays;
