update cron.job set active=false; select pg_sleep(5);
-- Tables whose rows go when a material goes, and every table that references one of them.
create table public.zz_gone as with recursive gone as (
  select unnest(array['public.team_materials','public.space_object_refs']::regclass[])::oid as rel
  union select c.conrelid from gone join pg_constraint c on c.contype='f' and c.confrelid=gone.rel and c.confdeltype='c')
  select rel from gone;
create table public.zz_fks as
  select c.oid, c.conrelid, c.confrelid, c.conname, c.confdeltype,
    (select string_agg(a.attname, ',' order by k.o) from unnest(c.conkey) with ordinality k(n,o) join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.n) as cols,
    exists (select 1 from pg_index i where i.indrelid=c.conrelid and i.indisvalid and (i.indkey[0]=c.conkey[1] or (i.indkey[0]=any(c.conkey) and i.indkey[1]=c.conkey[1]))
      and (i.indpred is null or pg_get_expr(i.indpred,i.indrelid) = '('||(select attname from pg_attribute where attrelid=c.conrelid and attnum=c.conkey[1])||' IS NOT NULL)')) as covered
  from pg_constraint c where c.contype='f' and c.confrelid in (select rel from public.zz_gone);
select 'FK', confrelid::regclass, conrelid::regclass, cols, confdeltype, case when covered then 'indexed' else 'BARE' end from public.zz_fks order by covered, 2, 3;
create temp table mats as select gen_random_uuid() id, g from generate_series(1, 60000 * :times) g;
create function pg_temp.fill(p_rel regclass, p_rows int) returns text language plpgsql as $$
declare c record; cols text:=''; vals text:=''; v text; t0 timestamptz:=clock_timestamp(); n int;
begin
  for c in select conname from pg_constraint where conrelid=p_rel and contype='c' loop
    execute format('alter table %s drop constraint %I', p_rel, c.conname);
  end loop;
  for c in select a.attname, a.attnum, a.atttypid, a.atttypmod, t.typtype, t.typcategory, coalesce(nullif(t.typbasetype,0),t.oid)::regtype::text base,
      format_type(a.atttypid,a.atttypmod) as full,
      exists(select 1 from pg_constraint k where k.conrelid=p_rel and k.contype='f' and k.confrelid='public.team_materials'::regclass and a.attnum=any(k.conkey) and a.atttypid='uuid'::regtype and k.conkey[1]=a.attnum) as mat
    from pg_attribute a join pg_type t on t.oid=a.atttypid
    where a.attrelid=p_rel and a.attnum>0 and not a.attisdropped and a.attgenerated='' and a.attidentity='' loop
    v := case
      when p_rel='public.team_materials'::regclass and c.attname='id' then 'm.id'
      when p_rel='public.team_materials'::regclass and c.attname='lifecycle' then '''active'''
      when p_rel='public.team_materials'::regclass and c.attname='kind' then '''file'''
      when p_rel='public.team_materials'::regclass and c.attname in ('folder_trash_root','companion_of','companion_kind','connection_id') then 'null'
      when c.mat then '(select x.id from mats x where x.g = 1 + (gs.n::bigint * 7919) % (select count(*) from mats))'
      when c.typtype='e' then quote_literal((select enumlabel from pg_enum where enumtypid=c.atttypid order by enumsortorder limit 1))
      when c.typcategory='A' then '''{}'''
      when c.base='uuid' then 'gen_random_uuid()'
      when c.base in ('text','character varying','character','citext','extensions.citext','name') then 'md5(gs.n::text||'||quote_literal(c.attname)||')'
      when c.base in ('jsonb','json') then '''{"filler":"0123456789012345678901234567890123456789"}'''
      when c.base='bytea' then 'decode(md5(gs.n::text)||md5(gs.n::text||''x''),''hex'')'
      when c.base='tsvector' then '''filler''::tsvector'
      when c.base='boolean' then 'false'
      when c.base in ('smallint') then '(gs.n%30000)'
      when c.base in ('integer','bigint','numeric','real','double precision') then 'gs.n'
      when c.base like 'timestamp%' or c.base='date' then 'now() - make_interval(secs => gs.n)'
      else 'null' end;
    cols := cols||','||quote_ident(c.attname);
    vals := vals||',('||v||')::'||c.full;
  end loop;
  execute format('insert into %s (%s) select %s from generate_series(1,%s) gs(n) %s on conflict do nothing', p_rel, substr(cols,2), substr(vals,2),
    p_rows, case when p_rel='public.team_materials'::regclass then 'join mats m on m.g=gs.n' else '' end);
  get diagnostics n = row_count;
  return p_rel||' '||n||' rows '||pg_size_pretty(pg_table_size(p_rel))||' '||round(extract(epoch from clock_timestamp()-t0))||'s';
exception when others then return p_rel||' FAILED '||sqlerrm; end $$;
create index on mats(g);
analyze mats;
set session_replication_role = replica;
select 'FILL', pg_temp.fill(s.rel::regclass, (s.n * case when s.rel = 'public.teams' then 0 else :times end)::int) from public.zz_sizes s where to_regclass(s.rel) is not null and s.rel <> 'public.teams' order by s.rel <> 'public.team_materials';
set session_replication_role = origin;
vacuum analyze;
