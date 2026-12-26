#!/bin/bash
# У хмарі: порядок бети (міграції порції 4 поверх порції 3), накат, відкат, повтор; порівняння з чистою базою.
set -uo pipefail
cd "$GITHUB_WORKSPACE"; T=.github/beta-batch; O=/tmp/o; M=supabase/migrations; mkdir -p $O /tmp/held; bad=0; export PGPASSWORD=postgres
db() { docker ps -qf name=supabase_db; }
q() { docker exec -i "$(db)" psql -X -qAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d postgres "$@"; }
snap() { docker exec -e PGPASSWORD=postgres "$(db)" pg_dump -h 127.0.0.1 -U supabase_admin -d postgres --schema-only -n public -n private | grep -vE '^(--|\\(un)?restrict|$)' > $O/$1.sql; q -c "select jobname,schedule,command from cron.job order by 1" >> $O/$1.sql; q -c "select version from supabase_migrations.schema_migrations order by 1" >> $O/$1.sql; }
same() { if diff <(python3 $T/norm.py < $O/$1.sql) <(python3 $T/norm.py < $O/$2.sql) > $O/$1-$2.diff; then echo "OK $3"; else echo "НЕ OK $3"; head -60 $O/$1-$2.diff; bad=1; fi; }
run() { echo "== $1"; q -1 > $O/run.log 2>&1 && echo OK || { echo "НЕ OK"; grep -v NOTICE $O/run.log | tail -8; bad=1; }; }
nocommit() { sed -E '/^[[:space:]]*(begin|commit);[[:space:]]*$/Id' "$1"; }
up() { local f; f=$(ls /tmp/held/$1_*.sql); nocommit "$f"; echo "insert into supabase_migrations.schema_migrations(version,name) values ('$1','$(basename "$f" .sql | cut -c16-)');"; }
mv $M/20270404100000_*.sql /tmp/held/; mv $M/20270328120000_*.sql /tmp/held/ 2>/dev/null; ls /tmp/held
npx supabase db start || exit 1
# Восьма міграція папки вже на базі бети: накочена після порції 3, раніше за оплати.
ls /tmp/held/20270328120000_* >/dev/null 2>&1 && run "20270328120000" < <(up 20270328120000)
snap before
run "20270404100000" < <(up 20270404100000); snap after
run "відкат" < <(nocommit supabase/rollback/20270404_one_sum_for_the_months_of_a_deal.sql; echo "delete from supabase_migrations.schema_migrations where version='20270404100000';"); snap back; same before back "після відкату база як була"
run "повтор" < <(up 20270404100000); snap again; same after again "повторний накат той самий"
mv /tmp/held/*.sql $M/; npx supabase db reset > $O/reset.log 2>&1 || { tail -5 $O/reset.log; bad=1; }
snap clean; same clean after "порядок бети дає те саме, що чиста база"
exit $bad
