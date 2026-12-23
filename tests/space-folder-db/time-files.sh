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
psql "$url" -c "select team_id, count(*), count(*) filter (where seq is null) as dirty from private.space_folder_entries group by 1 order by 2 desc limit 8" \
  -c "select relname, n_live_tup, n_dead_tup, last_autoanalyze, last_autovacuum from pg_stat_user_tables where relname like 'space_folder%' or relname = 'team_materials'"
worst="$(join "$out/time-closed" "$out/time-opened" | awk '{print $3-$2, $1}' | sort -rn | head -3 | cut -d' ' -f2)"
for name in $worst; do
  psql "$url" -qXAt -c "load 'auto_explain'" -c "set auto_explain.log_nested_statements = on" \
    -c "set auto_explain.log_analyze = on" -c "set auto_explain.log_min_duration = 2" \
    -c "set client_min_messages = log" -f "supabase/tests/database/$name" > "$out/plans-$name.log" 2>&1
  echo "journal statements over 2 ms in $name:"
  node -e '
    const text = require("fs").readFileSync(process.argv[1], "utf8");
    const seen = new Map();
    for (const part of text.split(/LOG: +duration: /).slice(1)) {
      const ms = Number.parseFloat(part);
      const query = (/Query Text: ([\s\S]*?)\n[^\n]*\(cost=/.exec(part)?.[1] ?? "").replace(/\s+/g, " ").trim();
      const plan = part.slice(part.indexOf("(cost=") - 60).split("\n").slice(0, 14).join("\n");
      const one = seen.get(query) ?? { times: 0, total: 0, most: 0 };
      one.times += 1; one.total += ms;
      if (ms > one.most) { one.most = ms; one.plan = plan; }
      seen.set(query, one);
    }
    const top = [...seen].filter(([query]) => /space_folder/.test(query)).sort((a, b) => b[1].total - a[1].total);
    for (const [query, one] of top.slice(0, 6))
      console.log(`${one.times} times, ${Math.round(one.total)} ms in all, ${one.most} at most: ${query.slice(0, 220)}\n${one.plan}`);
  ' "$out/plans-$name.log"
done
psql "$url" -qc 'drop trigger space_folder_test_open on public.teams; drop function private.space_folder_test_open()'
