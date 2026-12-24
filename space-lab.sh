#!/bin/bash
# The migrations 20270309* on a fresh database: before, after, undone, again.
set -uo pipefail
mkdir -p out hold
mv supabase/migrations/20270309*.sql hold/
C=supabase_db_$(sed -n 's/^project_id *= *"\(.*\)"/\1/p' supabase/config.toml)
npx supabase start -x studio,imgproxy,edge-runtime,logflare,vector,mailpit,postgres-meta,realtime > out/start.log 2>&1 || { tail -40 out/start.log; exit 1; }
q() { docker exec -i "$C" psql -X -U postgres -d postgres -At "$@"; }
qa() { docker exec -i "$C" psql -X -U supabase_admin -d postgres -At "$@"; }
qa -c "update cron.job set active=false" > /dev/null
q -c "create extension if not exists pgtap with schema extensions" > /dev/null
FNS="'public.delete_space(uuid)'::regprocedure,'public.get_space_removal_preview(uuid)'::regprocedure,'public.service_expire_space_trash(integer)'::regprocedure,'private.space_storage_sweeper_has_work()'::regprocedure,'private.guard_restitch_selection_deletion()'::regprocedure,'public.service_claim_catalog_text_schedule(integer)'::regprocedure,'private.catalog_text_schedule_due()'::regprocedure,'public.delete_draft_team(uuid)'::regprocedure"
bodies() { q -c "select p.oid::regprocedure, md5(pg_get_functiondef(p.oid)), p.proacl::text from pg_proc p where p.oid in ($FNS) order by 1"; }
objects() { q -c "select 'f', count(*), md5(string_agg(oid::regprocedure::text, ',' order by oid::regprocedure::text)) from pg_proc where pronamespace in ('public'::regnamespace,'private'::regnamespace) union all select 'r', count(*), md5(string_agg(oid::regclass::text, ',' order by oid::regclass::text)) from pg_class where relkind in ('r','v','i') and relnamespace in ('public'::regnamespace,'private'::regnamespace) union all select 'j', count(*), md5(string_agg(jobname, ',' order by jobname)) from cron.job"; }
tests() { # label
  mkdir -p "out/$1"; : > "out/$1.txt"
  for f in supabase/tests/database/*.test.sql; do
    b=$(basename "$f" .test.sql)
    timeout 180 docker exec -i "$C" psql -X -U supabase_admin -d postgres -At < "$f" > "out/$1/$b.out" 2>&1
    echo "$b ok=$(grep -c '^ok' "out/$1/$b.out") not=$(grep -c '^not ok' "out/$1/$b.out") err=$(grep -c 'ERROR:' "out/$1/$b.out")" >> "out/$1.txt"
  done
  awk '{split($2,a,"=");split($3,b,"=");split($4,c,"=");o+=a[2];n+=b[2];e+=c[2]} END{print "'"$1"': files",NR,"ok",o,"not ok",n,"errors",e}' "out/$1.txt"
}
fail=0
{ bodies; objects; } | tee out/bodies-before.txt
{ echo "set lock_timeout = '5s';"; echo 'begin;'
  echo "select cron.unschedule('soty-space-erasure');"
  echo "drop view public.analytics_space_removals;"
  echo "drop procedure private.run_space_erasure(); drop function private.erase_next_portion(timestamptz); drop function private.erase_removed_space(uuid,timestamptz); drop function private.space_erasure_targets(); drop function private.erase_space_rows(uuid,regclass,text,integer); drop function private.space_keyless_tables();"
  q -c "select pg_get_functiondef(p.oid)||';' from pg_proc p where p.oid in ($FNS)"
  echo "grant execute on function public.delete_draft_team(uuid) to authenticated, service_role;"
  echo "drop function public.restore_space(uuid); drop function private.take_waiting_tariff(uuid,uuid,uuid); drop function public.list_removed_spaces(); drop function private.space_removal_term(); drop table private.space_removals;"
  echo 'commit;'; } > out/undo.sql
if [[ "$PART" == before ]]; then
  rm supabase/tests/database/space-erasure.test.sql
  tests before; awk '{split($3,n,"=");split($4,e,"="); if(n[2]>0||e[2]>0) print}' out/before.txt
  exit 0
fi
apply() { for m in hold/20270309*.sql; do q -v ON_ERROR_STOP=1 < "$m" > "out/apply-$1-$(basename "$m").log" 2>&1 || { echo "APPLY $1 FAILED $m"; tail -5 "out/apply-$1-$(basename "$m").log"; fail=1; }; done; }
time apply first
echo "coverage $(q -c 'select private.task_cleanup_coverage_verified()')"
echo "cron $(q -c "select jobname, schedule, active from cron.job where jobname='soty-space-erasure'")"
qa -c "update cron.job set active=false" > /dev/null
{ bodies; objects; } | tee out/bodies-after.txt
tests after
for f in $(awk '{split($3,n,"=");split($4,e,"="); if(n[2]>0||e[2]>0) print $1}' out/after.txt); do echo "--- $f"; grep -A4 '^not ok\|ERROR:' "out/after/$f.out" | head -12; done
q -v ON_ERROR_STOP=1 < out/undo.sql > out/undo.log 2>&1 || { echo "UNDO FAILED"; tail -5 out/undo.log; fail=1; }
{ bodies; objects; } > out/bodies-undone.txt; diff out/bodies-before.txt out/bodies-undone.txt && echo "undone: all as it was" || fail=1
apply again; { bodies; objects; } > out/bodies-again.txt; diff out/bodies-after.txt out/bodies-again.txt && echo "applied again" || fail=1
exit $fail
