create extension if not exists pg_stat_statements with schema extensions;
set pg_stat_statements.track='all';
set track_functions='all';
select 'BUFFERS', current_setting('shared_buffers');
create temp table took(phase text, k int, ms numeric, answer jsonb);
create function pg_temp.go(p_phase text, p_from int, p_to int) returns void language plpgsql as $$
declare t0 timestamptz; a jsonb; begin
  for i in p_from..p_to loop t0:=clock_timestamp(); a:=pg_temp.empty(array[(select id from mine where n=i)]);
  insert into took values (p_phase,i,extract(epoch from clock_timestamp()-t0)*1000,a); end loop; end $$;
create function pg_temp.top(p_phase text) returns setof text language sql as $$
  select p_phase||' | '||round(total_exec_time::numeric/20,3)||' ms/file | calls/file '||round(calls/20.0,1)||' | blocks/file '||round((shared_blks_hit+shared_blks_read)/20)||' | '||left(regexp_replace(query,'\s+',' ','g'),170)
  from extensions.pg_stat_statements where not toplevel order by total_exec_time desc limit 45 $$;
create temp table scans as select relid, seq_scan, seq_tup_read from pg_stat_all_tables;
select 1 from (select pg_temp.go('warm',1,5)) x;
select extensions.pg_stat_statements_reset() is not null;
select 1 from (select pg_temp.go('now',6,25)) x;
select 'TOP', * from pg_temp.top('now');
select pg_stat_force_next_flush(); select pg_stat_clear_snapshot();
select 'SEQ', s.relid::regclass, s.seq_scan-b.seq_scan, s.seq_tup_read-b.seq_tup_read, s.n_live_tup, pg_size_pretty(pg_table_size(s.relid)) from pg_stat_all_tables s join scans b using(relid) where s.seq_scan>b.seq_scan and s.schemaname in ('public','private') order by 3 desc, 4 desc;
-- Every bare key gets an index: what is there to win at all.
do $$ declare f record; i int:=0; begin for f in select * from public.zz_fks where not covered loop i:=i+1;
  execute format('create index zz_all_%s on %s (%s) where %s is not null', i, f.conrelid::regclass, f.cols, split_part(f.cols,',',1)); end loop; end $$;
analyze;
select 1 from (select pg_temp.go('warm-all',26,30)) x;
select extensions.pg_stat_statements_reset() is not null;
select 1 from (select pg_temp.go('all',31,50)) x;
select 'TOP', * from pg_temp.top('all');
-- As it was before 20270128100000.
do $$ declare f record; begin
 for f in select i.indexrelid::regclass r from pg_index i join pg_class c on c.oid=i.indexrelid where c.relname like '%\_ix' and pg_get_expr(i.indpred,i.indrelid) like '%IS NOT NULL)' loop execute 'drop index '||f.r; end loop;
 for f in select indexrelid::regclass r from pg_index i join pg_class c on c.oid=i.indexrelid where c.relname like 'zz\_all%' loop execute 'drop index '||f.r; end loop; end $$;
select 1 from (select pg_temp.go('warm-old',51,55)) x;
select 1 from (select pg_temp.go('old',56,75)) x;
select 'TOOK', phase, count(*), round(avg(ms),1) avg, round(percentile_cont(0.5) within group (order by ms)::numeric,1) median, round(max(ms),1) max, min(answer->>'deleted') deleted from took group by phase order by min(k);
