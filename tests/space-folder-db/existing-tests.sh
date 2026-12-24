#!/usr/bin/env bash
# The database tests that were here before the folder, in one of three modes: `before` in a database
# without its migrations (the workflow takes the files away), `after` in one with them, `opened` with every
# R2 space opened as a folder from its first moment. Each mode has a database of its own, and verdict.mjs
# compares them: the same files must fail in all three (some may fail for reasons of their own; `before`
# says which). Only the files that know about R2 spaces: all 235 of them do not fit into the time of the job.
#   existing-tests.sh <file from `supabase status -o env`> <mode> <file for the result>
set -uo pipefail
url="$(sed -n 's/^DB_URL="\(.*\)"$/\1/p' "$1")"
mode="$2"
log="${RUNNER_TEMP:?}/pgtap-$mode.log"
files="$(grep -lE "'r2'|space_object" supabase/tests/database/*.sql)"

# `before` with the folder in it, or another mode without it, would compare a thing with itself.
folder="$(psql "$url" -v ON_ERROR_STOP=1 -Atc "select
  (select count(*) from pg_catalog.pg_class c where c.relname like 'space\_folder%' and c.relkind = 'r'),
  (select count(*) from pg_catalog.pg_trigger t where t.tgname like 'space\_folder%'),
  (select count(*) from pg_catalog.pg_proc p where p.proname ~ '^(service_)?space_folder')")" || exit 1
echo "$mode: tables | triggers | functions of the folder in this database: $folder"
if [ "$mode" = before ]; then
  [ "$folder" = '0|0|0' ] || exit 1
else
  [[ "|$folder|" != *'|0|'* ]] || exit 1
fi
case "$mode" in
  before | after) ;;
  opened)
    psql "$url" -v ON_ERROR_STOP=1 -q <<'SQL' || exit 1
create function private.space_folder_test_open() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into private.space_folder_streams (team_id, opened_at) values (new.id, now());
  return null;
end $$;
create trigger space_folder_test_open after insert on public.teams
  for each row when (new.storage_backend = 'r2') execute function private.space_folder_test_open();
SQL
    ;;
  *)
    echo "No mode \"$mode\"; there are before, after, opened" >&2
    exit 2
    ;;
esac

npx supabase test db $files > "$log" 2>&1
grep -q '^Files=' "$log" || { tail -20 "$log"; exit 1; }
# What must be the same in every mode: how much was run, and one line per file that did not pass, without
# counts that depend on the clock.
{
  grep -oE '^Files=[0-9]+, Tests=[0-9]+' "$log"
  grep -E '\(Wstat: ' "$log" | sed -E 's/ +\(Wstat.*//; s#.*/##' | sort -u
} > "$3"
echo "$mode: $(grep -E '^Files=' "$log")"
cat "$3"
# Why each of them failed: its first error, and where the runner stopped counting.
for name in $(tail -n +2 "$3"); do
  echo "$mode: $name"
  grep -m1 -E "$name:[0-9]+: ERROR" "$log" | sed 's#.*/##'
  grep -A6 -E "$name \.+" "$log" | head -7
done
exit 0
