#!/bin/bash
# The erasing next to everyone who writes meanwhile (race-old, race-new) and alone (quiet), on a fresh database.
set -uo pipefail
mkdir -p out hold/new hold/old
mv supabase/migrations/20270309*.sql hold/new/
if [[ "$PART" == race-old ]]; then
  git fetch -q --depth=1 origin "$OLD" || exit 1
  for f in 20270309100000_space_removal_week.sql 20270309110000_space_erasure.sql; do git show "$OLD:supabase/migrations/$f" > hold/old/$f || exit 1; done
fi
C=supabase_db_$(sed -n 's/^project_id *= *"\(.*\)"/\1/p' supabase/config.toml)
npx supabase start -x studio,imgproxy,edge-runtime,logflare,vector,mailpit,postgres-meta,realtime > out/start.log 2>&1 || { tail -40 out/start.log; exit 1; }
q() { docker exec -i "$C" psql -X -U postgres -d postgres -At "$@"; }
qa() { docker exec -i "$C" psql -X -U supabase_admin -d postgres -At "$@"; }
qa -c "update cron.job set active=false" > /dev/null
qa -c "alter system set log_lock_waits=on" -c "alter system set log_line_prefix='%m [%p] %a '" -c "select pg_reload_conf()" > /dev/null
D=hold/new; [[ "$PART" == race-old ]] && D=hold/old
for m in $D/*.sql; do q -v ON_ERROR_STOP=1 < "$m" > out/apply.log 2>&1 || { echo "APPLY FAILED $m"; tail -5 out/apply.log; exit 1; }; done
qa -c "update cron.job set active=false where jobname='soty-space-erasure'" > /dev/null
case $PART in race-old) V="-v files=5000 -v small=1";; race-new) V="-v files=5000 -v small=60";; *) V="-v files=300 -v small=3";; esac
time qa $V < race-fixture.sql > out/fixture.log 2>&1 || { echo "FIXTURE FAILED"; tail -12 out/fixture.log; exit 1; }
qa -c "select s.n, t.storage_backend, (select count(*) from public.team_materials m where m.team_id=t.id) files, (select count(*) from public.space_objects o where o.team_id=t.id) r2_objects, (select count(*) from private.team_recovery_delegations d where d.team_id=t.id) computers from lab.space s join public.teams t on t.id=s.id where n<101 order by n"
OWN1="select lab.as_user(lab.owner(1));"; OWN3="select lab.as_user(lab.owner(3));"
del() { qa -v ON_ERROR_STOP=1 -c "select lab.as_user(lab.who($1)); " -c "select 'deleted $1', ok from public.delete_space(lab.id($1));" -c "select lab.lose($1)" | grep deleted; }
loop() { # name, pause, statements -> a session that repeats them until out/stop is there
  local n=$1 p=$2; shift 2
  ( [[ -n "${FIRST:-}" ]] && echo "$FIRST"; while [[ ! -e out/stop ]]; do printf '%s\n' "$@"; sleep "$p"; done ) \
    | docker exec -i -e PGAPPNAME="lab-$n" "$C" psql -X -U supabase_admin -d postgres -At > "out/loop-$n.log" 2>&1 &
}
sampler() { loop sampler 0.2 "select clock_timestamp()::time(3), w.pid, w.application_name, w.wait_event, left(regexp_replace(w.query,'\s+',' ','g'),90), '<-', h.pid, h.application_name, h.state, left(regexp_replace(h.query,'\s+',' ','g'),90) from pg_stat_activity w, lateral unnest(pg_blocking_pids(w.pid)) b join pg_stat_activity h on h.pid=b where w.wait_event_type='Lock';"; }
finish() {
  touch out/stop; sleep 2; wait
  docker logs "$C" > out/postgres.log 2>&1
  grep -nE "detected deadlock|deadlock detected|Process holding the lock|DETAIL:  Process|CONTEXT:  while (deleting|locking|updating)" out/postgres.log > out/deadlocks.txt
  echo "deadlocks in the server log: $(grep -c 'detected deadlock' out/deadlocks.txt)"
}
failures() { q -c "select 'journal', scope, last_code, attempts, left(last_message,160) from private.settle_row_failures where scope='space_erase'" 2>/dev/null || q -c "select 'journal', to_jsonb(f)::text from private.settle_row_failures f where scope='space_erase'"; }

if [[ "$PART" == race-old ]]; then
  echo "== the trial on the beta: deleting and all turns in one transaction, the minute's sweep beside it"
  qa -c "update private.team_recovery_claim_receipts set created_at=now()-interval '2 hours' where delegation_id in (select id from private.team_recovery_delegations where team_id=lab.id(3))" > /dev/null
  sampler; loop sweep 0.3 "select 'sweep', private.sweep_workspace_recovery();"
  { echo "$OWN3"; echo "begin;"; echo "select 'deleted', ok from public.delete_space(lab.id(3));"; echo "select lab.lose(3);"
    for i in 1 2 3; do echo "select 'turn $i', private.erase_removed_spaces(), clock_timestamp()::time(3);"; done
    echo "select 'journal', to_jsonb(f)::text from private.settle_row_failures f where scope='space_erase';"
    echo "select 'removal', to_jsonb(r)::text from private.space_removals r;"; echo "rollback;"; } | docker exec -i -e PGAPPNAME=lab-trial "$C" psql -X -U supabase_admin -d postgres -At | grep -v '^$' | cut -c1-400
  echo "== as cron: a transaction for each turn"
  del 3
  for i in $(seq 1 6); do docker exec -i -e PGAPPNAME=lab-turns "$C" psql -X -U supabase_admin -d postgres -At -c "select 'turn $i', private.erase_removed_spaces(), clock_timestamp()::time(3)" -c "select 'journal', to_jsonb(f)::text from private.settle_row_failures f where scope='space_erase'" | cut -c1-400; done
  q -c "select 'removal', to_jsonb(r)::text from private.space_removals r"
  finish; cat out/deadlocks.txt | cut -c1-420 | head -40
  exit 0
fi

snapshot() { # directory: every row of every table as JSON, one file a table
  mkdir -p "out/$1"
  qa -c "select format('\copy (select to_jsonb(t) from %I.%I t) to stdout', n.nspname, c.relname)||'|'||n.nspname||'.'||c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind='r' and n.nspname in ('public','private','vault','auth','storage') order by 1" > out/tables.txt
  { while IFS='|' read -r cmd name; do printf '\\echo ===%s\n%s\n' "$name" "$cmd"; done < out/tables.txt; } | qa > "out/$1/all.txt" 2> "out/$1/err.txt"
}
qa -c "select n.nspname||'.'||c.relname, string_agg(a.attname, ',' order by a.attnum) from pg_index i join pg_class c on c.oid=i.indrelid join pg_namespace n on n.oid=c.relnamespace join pg_attribute a on a.attrelid=c.oid and a.attnum=any(i.indkey) where i.indisprimary and n.nspname in ('public','private','vault','auth','storage') group by 1" > out/keys.txt

if [[ "$PART" == quiet ]]; then
  del 1; del 3
  qa -c "select s.n, s.id from lab.space s order by n" > out/spaces.txt
  snapshot was; for n in 1 3 2 4; do qa -c "select 'without a key to space $n before:', lab.keyless_left($n)"; done
  for i in $(seq 1 30); do
    docker exec -i "$C" psql -X -U postgres -d postgres -At -c "call private.run_space_erasure()" > /dev/null 2> out/call.err || { cat out/call.err; }
    left=$(q -c "select count(*) from private.space_removals where erased_at is null"); echo "turn $i: left $left"; [[ $left == 0 ]] && break
  done
  snapshot is; for n in 1 3 2 4; do qa -c "select 'without a key to space $n:', lab.keyless_left($n)"; done; failures; q -c "select 'removal', erased_at is not null, erased_rows, last_refusal from private.space_removals"
  python3 -I compare.py out 1 3; code=$?
  finish; exit $code
fi

echo "== race-new: pg_cron runs the erasing and the sweeps, sessions beside them write"
snapshot was; qa -c "select s.n, s.id from lab.space s order by n" > out/spaces.txt
qa -c "update cron.job set schedule='10 seconds', active=true where command not like '%invoke_%'" > /dev/null
qa -c "select 'jobs', count(*) from cron.job where active"
sampler
loop sweep 0.3 "select 'sweep', private.sweep_workspace_recovery();"
loop claims 0.7 "select count(*) from public.service_claim_catalog_sync_work('lab-worker-1');" "select count(*) from public.service_claim_orphan_cleanups('lab-worker-1');" "select count(*) from public.service_claim_preview_warm(50);" \
  "select count(*) from public.service_claim_launch_cleanup(gen_random_uuid());" "select count(*) from public.service_claim_task_cleanup(3);" "select count(*) from public.service_claim_process_output_cleanup(gen_random_uuid());" \
  "select count(*) from public.service_claim_catalog_publication_jobs(gen_random_uuid());" "select count(*) from public.service_claim_space_catalog_publication_jobs(gen_random_uuid());" "select count(*) from public.service_claim_catalog_updater_items('lab-worker-1');"
loop r2queues 0.5 "select count(*) from public.service_catalog_video_r2_claim('lab-worker-1');" "select count(*) from public.service_catalog_video_r2_claim_retire('lab-worker-1');" "select count(*) from public.service_space_catalog_claim_retire('lab-worker-1');" \
  "select count(*) from public.service_space_catalog_claim_feed_removals('lab-worker-1');" "select count(*) from public.service_claim_space_object_purges('lab-worker-1',5);" "select public.service_expire_space_trash(200);" "select public.service_expire_space_uploads(200);" \
  "select count(*) from public.service_claim_space_uncertain_uploads(50);" "select count(*) from public.service_claim_space_removed_space('lab-worker-1');" "select count(*) from public.service_claim_space_reconciliation('lab-worker-1');"
for n in 1 2 3 4; do loop computer$n 0.3 "select 'computer', lab.computer($n);"; done
loop late1 0.4 "select lab.late(1);"; loop late3 0.4 "select lab.late(3);"
loop tangle1 0.3 "select 'tangle', lab.tangle(1);"; loop tangle3 0.3 "select 'tangle', lab.tangle(3);"
loop hold1 4 "select 'hold', lab.hold(1), clock_timestamp()::time(3);"; loop hold3 4 "select 'hold', lab.hold(3), clock_timestamp()::time(3);"
loop neighbour2 0.5 "select lab.r2_work(2);"; loop neighbour4 0.3 "select lab.drive_work(4);"
FIRST="$OWN3"; loop owner 0.05 "select 'back', lab.return_one();"; FIRST=
sleep 15
del 1; del 3
{ echo "$OWN3"; qa -c "select format('select count(*) from public.delete_space(%L);', id) from lab.space where n>100 order by n"; } | qa > /dev/null
qa -c "update private.space_removals r set removed_at=x.t-interval '7 days', purge_after=x.t from (select id, clock_timestamp()+interval '8 seconds'+(n-100)*interval '1.3 seconds' t from lab.space where n>100) x where x.id=r.team_ref" > /dev/null
start=$(date +%s)
for i in $(seq 1 100); do
  sleep 8; left=$(q -c "select count(*) from private.space_removals where erased_at is null and restored_at is null"); echo "$(( $(date +%s) - start )) s: left $left"
  [[ $left == 0 ]] && break
done
qa -c "update cron.job set active=false" > /dev/null; sleep 12; finish; snapshot is
echo "== the runs of the job"; qa -c "select status, count(*), max(end_time-start_time), min(left(return_message,120)) from cron.job_run_details d join cron.job j using (jobid) where jobname='soty-space-erasure' group by 1"
echo "== other jobs that failed"; qa -c "select jobname, status, count(*), min(left(return_message,160)) from cron.job_run_details d join cron.job j using (jobid) where status='failed' group by 1,2"
failures
qa -c "select 'left behind', count(*) from private.space_removals where erased_at is null and restored_at is null" -c "select 'refused', last_refusal, count(*) from private.space_removals where last_refusal is not null group by 2"
qa -c "select 'came back', b.answer, t.status, r.erased_at is not null as erased, count(*), min((select count(*) from public.team_materials m where m.team_id=s.id)) files_min, min((select count(*) from public.team_operations o where o.team_id=s.id)) work_min from lab.back b join lab.space s on s.n=b.n left join public.teams t on t.id=s.id left join private.space_removals r on r.team_ref=s.id group by 1,2,3,4 order by 5 desc"
for n in 1 3 2 4; do qa -c "select 'without a key to space $n:', lab.keyless_left($n)"; done
qa -c "select 'pictures of launches of space 1', (select count(*) from private.launch_creative_images where team_id=lab.id(1)), 'queued', count(*) from private.catalog_image_purges where scope_id=lab.id(1) and object_key like 'c1/%'"
qa -c "select 'stood aside', count(*) from private.space_removals where held_at is not null"
qa -c "select 'keys left of 1 and 3', count(*) from lab.secret x join vault.secrets v on v.id=x.id where x.n in (1,3)"
for f in out/loop-*.log; do echo "$(basename "$f" .log): $(wc -l < "$f") lines; errors: $(grep -o 'ERROR:.*' "$f" | sed -E 's/[0-9a-f-]{36}/<id>/g' | sort | uniq -c | sort -rn | head -4 | tr '\n' ';' | cut -c1-420)"; done
python3 -I compare.py out 1 3 race; code=$?
echo "== deadlocks with the erasing in them"; grep -E "detected deadlock|deadlock detected" out/deadlocks.txt | cut -c1-200 | head -20
exit $code
