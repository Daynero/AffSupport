-- The trash of an R2 space can keep a deleted thing for one day (owner, 2026-12-28); until now it was
-- seven.
--
-- Laid, it changes nothing for anybody: the moment the one day counts from is still 'infinity', so
-- everything keeps seven days. The database is one for the preview and for production, and the web
-- people have promises seven days until the new one is promoted. The moment is written then, by
-- supabase/switch/20270421100000_the_trash_keeps_a_day_on.sql, and what was deleted before it keeps
-- the seven days it was promised.
--
-- Everything that asks how long the trash keeps asks private.space_trash_until (20270411110000):
-- the sweeper, and the date the trash shows (20270420100000). A Drive space's bin is Google's.
begin;
set local lock_timeout = '1900ms';

do $install$
begin
  -- Laid a second time, it keeps the moment it has.
  if to_regprocedure('private.space_trash_day_since()') is null then
    create function private.space_trash_day_since() returns timestamptz
      language sql immutable set search_path = '' as $since$ select 'infinity'::timestamptz $since$;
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
