#!/usr/bin/env bash
# Temporary: which of the old database tests take longer when every R2 space is open as a folder.
set -uo pipefail
out="${RUNNER_TEMP:?}"
url="$(sed -n 's/^DB_URL="\(.*\)"$/\1/p' "$1")"
files="$(grep -lE "'r2'|space_object" supabase/tests/database/*.sql)"
round() {
  for file in $files; do
    from=$(date +%s%3N)
    psql "$url" -qXAt -f "$file" > "$out/one.log" 2>&1
    grep -q '^ERROR\|: ERROR' "$out/one.log" && echo "  error in $(basename "$file") ($1): $(grep -m1 ERROR "$out/one.log" | cut -c1-160)" >&2
    echo "$(basename "$file") $(($(date +%s%3N) - from))"
  done | sort > "$out/time-$1"
  echo "$1: $(awk '{s+=$2} END {print s}' "$out/time-$1") ms"
}
psql "$url" -qc 'create extension if not exists pgtap with schema extensions'
round closed
round closed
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
round opened
join "$out/time-closed" "$out/time-opened" | awk '{print $3-$2, $2, $3, $1}' | sort -rn | head -12 | sed 's/^/extra, closed, opened: /'
worst="$(join "$out/time-closed" "$out/time-opened" | awk '{print $3-$2, $1}' | sort -rn | head -3 | cut -d' ' -f2)"
for name in $worst; do
  echo "slowest statements of $name:"
  psql "$url" -qXAte -c '\timing on' -f "supabase/tests/database/$name" 2>&1 |
    awk '/^Time: /{print $2, substr(text, 1, 260); text=""; next} {text = text " " $0}' | sort -rn | head -4
done
psql "$url" -qc 'drop trigger space_folder_test_open on public.teams; drop function private.space_folder_test_open()'
