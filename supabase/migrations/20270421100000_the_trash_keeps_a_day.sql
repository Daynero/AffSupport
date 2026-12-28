-- The trash of an R2 space keeps a deleted thing for one day (owner, 2026-12-28); until now it was seven.
--
-- What was deleted before this moment keeps its seven days: the page it was deleted on said seven.
-- The moment is written into a function of its own, as private.space_trash_repaired_at() is.
--
-- Goes out together with the web that says «1 day», not before it: the older web counts seven days by
-- itself. Everything that asks how long the trash keeps asks private.space_trash_until (20270411110000):
-- the sweeper, and the date the trash shows (20270420100000). A Drive space's bin is Google's.
begin;
set local lock_timeout = '1900ms';

do $install$
begin
  -- Laid a second time, it keeps the first moment.
  if to_regprocedure('private.space_trash_day_since()') is null then
    execute format(
      'create function private.space_trash_day_since() returns timestamptz
         language sql immutable set search_path = '''' as %L',
      format('select %L::timestamptz', clock_timestamp()));
  end if;
end;
$install$;
revoke all on function private.space_trash_day_since() from public, anon, authenticated, service_role;

create or replace function private.space_trash_until(p_trashed_at timestamptz) returns timestamptz
language sql stable as $$
  select p_trashed_at + case when p_trashed_at < private.space_trash_day_since()
    then interval '7 days' else interval '1 day' end
$$;
revoke all on function private.space_trash_until(timestamptz) from public, anon, authenticated, service_role;

commit;
