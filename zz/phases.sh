q() { docker exec -i "$c" psql -v ON_ERROR_STOP=1 -qAt -F ' | ' -U postgres -d postgres; }
cold() { # phase first — three files, each after a restart with an empty page cache
  for i in 0 1 2; do
    q <<< "checkpoint" ; docker restart "$c" > /dev/null; sync; echo 3 | sudo tee /proc/sys/vm/drop_caches > /dev/null
    until docker exec "$c" pg_isready -q -U postgres; do sleep 0.5; done; sleep 2
    q <<< "select public.zz_go('$1 cold', $(($2+i)), $(($2+i)))" > /dev/null
  done; }
warm() { # phase first last
  q <<S
select public.zz_go('$1 first', $2, $2+2);
set pg_stat_statements.track='all'; select extensions.pg_stat_statements_reset() is not null;
create temp table b as select relid, seq_scan from pg_stat_all_tables;
select public.zz_go('$1', $2+3, $3);
select 'TOP $1', round(total_exec_time::numeric/($3-$2-2),3)||' ms/file', round((shared_blks_hit+shared_blks_read)/($3-$2-2)) blocks, round(calls::numeric/($3-$2-2),1) calls, left(regexp_replace(query,'\s+',' ','g'),150)
 from extensions.pg_stat_statements where not toplevel and query not like '%zz_%' order by total_exec_time desc limit 30;
select 'CHECKS $1', round(sum(total_exec_time)::numeric/($3-$2-2),2)||' ms/file in key checks', round(sum(shared_blks_hit+shared_blks_read)/($3-$2-2)) blocks from extensions.pg_stat_statements where query ~ '^(SELECT 1 FROM ONLY|DELETE FROM ONLY|UPDATE ONLY)';
S
}
cold now 1; warm now 4 26
echo "select 'BUILD', indexrelid::regclass from pg_index where false;
do \$\$ declare f record; i int:=0; t timestamptz; begin for f in select * from public.zz_fks where not covered loop i:=i+1; t:=clock_timestamp();
  execute format('create index zz_all_%s on %s (%s) where %s is not null', i, f.conrelid::regclass, split_part(f.cols,',',1), split_part(f.cols,',',1));
  raise notice 'BUILD % (%) % ms', f.conrelid::regclass, f.cols, round(extract(epoch from clock_timestamp()-t)*1000,1); end loop; end \$\$; analyze;
select 'SIZE all', count(*), pg_size_pretty(sum(pg_relation_size(oid))) from pg_class where relname like 'zz\_all%';" | q
cold all 27; warm all 30 52
echo "do \$\$ declare f record; begin for f in select i.indexrelid::regclass r from pg_index i join pg_class c on c.oid=i.indexrelid where c.relname like 'zz\_all%' or (c.relname like '%\_ix' and pg_get_expr(i.indpred,i.indrelid) like '%IS NOT NULL)') loop execute 'drop index '||f.r; end loop; end \$\$;" | q
cold old 53; warm old 56 78
echo "select 'TOOK', phase, count(*), round(avg(ms),1) avg, round(percentile_cont(0.5) within group (order by ms)::numeric,1) median, round(max(ms),1) max, string_agg(distinct deleted,',') from public.zz_took group by phase order by min(n);" | q
