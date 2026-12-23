#!/usr/bin/env bash
# The database tests that were here before the folder, three times: with its triggers off, with them on,
# and with every R2 space opened as a folder from its first moment. The same files must fail in all three
# (some may fail for reasons of their own; the first run says which). Only the files that know about R2
# spaces: all 235 of them three times do not fit into the time of the job.
set -uo pipefail
out="${RUNNER_TEMP:?}"
url="$(sed -n 's/^DB_URL="\(.*\)"$/\1/p' "$1")"
triggers="space_folder_track_insert:team_materials space_folder_track_update:team_materials
  space_folder_track_delete:team_materials space_folder_member_rights:team_members
  space_folder_team_rights:teams space_folder_profile_rights:profiles"
files="$(grep -lE "'r2'|space_object" supabase/tests/database/*.sql)"

switch() {
  for pair in $triggers; do
    psql "$url" -qc "alter table public.${pair#*:} $1 trigger ${pair%%:*}" || exit 1
  done
}
run() {
  npx supabase test db $files > "$out/pgtap-$1.log" 2>&1
  # One line per file that did not pass, without counts that depend on the clock.
  grep -E '\(Wstat: ' "$out/pgtap-$1.log" | sed -E 's/ +\(Wstat.*//; s#.*/##' | sort -u > "$out/pgtap-$1.failed"
  echo "$1: $(grep -E '^Files=' "$out/pgtap-$1.log") — $(wc -l < "$out/pgtap-$1.failed") files did not pass: $(tr '\n' ' ' < "$out/pgtap-$1.failed")"
}

switch disable
run before
switch enable
run after
psql "$url" -q <<'SQL' || exit 1
create function private.space_folder_test_open() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into private.space_folder_streams (team_id, opened_at) values (new.id, now());
  return null;
end $$;
create trigger space_folder_test_open after insert on public.teams
  for each row when (new.storage_backend = 'r2') execute function private.space_folder_test_open();
SQL
run opened
psql "$url" -qc 'drop trigger space_folder_test_open on public.teams; drop function private.space_folder_test_open()'

status=0
for mode in after opened; do
  if ! diff "$out/pgtap-before.failed" "$out/pgtap-$mode.failed"; then
    echo "FAIL $mode: the lists differ"
    status=1
    for name in $(comm -13 "$out/pgtap-before.failed" "$out/pgtap-$mode.failed"); do
      grep -n -A6 "$name" "$out/pgtap-$mode.log" | head -20
    done
  fi
done
grep -q '^Files=' "$out/pgtap-before.log" || { tail -20 "$out/pgtap-before.log"; status=1; }
exit $status
