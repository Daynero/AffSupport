#!/usr/bin/env bash
# The database tests that were here before the folder, in one of three modes: `before` with its triggers
# off, `after` with them on, `opened` with every R2 space opened as a folder from its first moment. Each
# mode has a database of its own, and verdict.mjs compares them: the same files must fail in all three
# (some may fail for reasons of their own; `before` says which). Only the files that know about R2 spaces:
# all 235 of them do not fit into the time of the job.
#   existing-tests.sh <file from `supabase status -o env`> <mode> <file for the result>
set -uo pipefail
url="$(sed -n 's/^DB_URL="\(.*\)"$/\1/p' "$1")"
mode="$2"
log="${RUNNER_TEMP:?}/pgtap-$mode.log"
triggers="space_folder_track_insert:team_materials space_folder_track_update:team_materials
  space_folder_track_delete:team_materials space_folder_member_rights:team_members
  space_folder_team_rights:teams space_folder_profile_rights:profiles"
files="$(grep -lE "'r2'|space_object" supabase/tests/database/*.sql)"

case "$mode" in
  before)
    for pair in $triggers; do
      psql "$url" -v ON_ERROR_STOP=1 -qc "alter table public.${pair#*:} disable trigger ${pair%%:*}" || exit 1
    done
    ;;
  after) ;;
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
# Why each of them failed, to compare by eye when the lists differ.
for name in $(tail -n +2 "$3"); do
  grep -m1 -A6 "$name" "$log"
done
exit 0
