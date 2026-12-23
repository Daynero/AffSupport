#!/usr/bin/env bash
# Temporary: why the old database tests took twice as long when every R2 space was open as a folder.
# The base itself counts the time of every statement, those inside functions too; the order is turned.
set -uo pipefail
out="${RUNNER_TEMP:?}"
url="$(sed -n 's/^DB_URL="\(.*\)"$/\1/p' "$1")"
admin="${url/postgres:postgres@/supabase_admin:postgres@}"
files="$(grep -lE "'r2'|space_object" supabase/tests/database/*.sql)"
psql "$admin" -q -c 'create extension if not exists pg_stat_statements with schema extensions' \
  -c "alter system set pg_stat_statements.track = 'all'" -c 'select pg_reload_conf()' || exit 1
round() {
  psql "$admin" -qXAt -c 'select extensions.pg_stat_statements_reset()' > /dev/null
  npx supabase test db $files > "$out/pgtap-$1.log" 2>&1
  echo "$1: $(grep -E '^Files=' "$out/pgtap-$1.log")"
  psql "$admin" -qXAt -F ' | ' -c "
    select 'top $1', round(sum(total_exec_time)), sum(calls), round(max(max_exec_time)),
      left(regexp_replace(query, '\s+', ' ', 'g'), 230)
    from extensions.pg_stat_statements group by 5 order by sum(total_exec_time) desc limit 14"
  psql "$admin" -qXAt -F ' | ' -c "
    select 'journal $1', round(sum(total_exec_time)), sum(calls), round(max(max_exec_time)),
      left(regexp_replace(query, '\s+', ' ', 'g'), 170)
    from extensions.pg_stat_statements where query like '%space_folder%'
    group by 5 order by sum(total_exec_time) desc limit 8"
}
switch() {
  if [ "$1" = open ]; then
    psql "$url" -q <<'SQL'
create function private.space_folder_test_open() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into private.space_folder_streams (team_id, opened_at) values (new.id, now());
  return null;
end $$;
create trigger space_folder_test_open after insert on public.teams
  for each row when (new.storage_backend = 'r2') execute function private.space_folder_test_open();
SQL
  else
    psql "$url" -qc 'drop trigger space_folder_test_open on public.teams; drop function private.space_folder_test_open()'
  fi
}
switch open || exit 1
round opened
switch close || exit 1
round closed
switch open || exit 1
round opened-again
