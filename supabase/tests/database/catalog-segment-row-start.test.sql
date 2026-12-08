begin;
select plan(13);

-- 20261231730000: a segment of a catalog of several creatives may start past row 399. On production
-- (2026-12-08) a Launch of three videos x 300 products wrote its third segment at row 600 and every
-- generate failed on launch_catalog_video_segments_row_start_check (still «between 0 and 399» after
-- 20261227600000 raised the catalog to 2 500 products). The three segment tables are checked through
-- copies of their own CHECK constraints (no foreign keys), so no Launch or catalog is needed.

create temporary table launch_segments (like private.launch_catalog_video_segments including constraints);
create temporary table target_segments (like private.catalog_publication_target_segments including constraints);
create temporary table updater_segments (like private.catalog_updater_variant_segments including constraints);

-- Each copy keeps only the row columns' checks: the other columns are left null.
create function pg_temp.put(p_table text, p_start int, p_count int) returns void language plpgsql as $$
begin
  execute format('insert into %I(row_start,row_count) values (%s,%s)', p_table, p_start, p_count);
end $$;
do $$ declare t text; c record; begin
  foreach t in array array['launch_segments','target_segments','updater_segments'] loop
    for c in select conname from pg_constraint where conrelid = t::regclass and contype = 'c'
      and pg_get_constraintdef(oid) !~ '\m(row_start|row_count)\M' loop
      execute format('alter table %I drop constraint %I', t, c.conname);
    end loop;
    for c in select a.attname from pg_attribute a where a.attrelid = t::regclass and a.attnum > 0 and not a.attisdropped
      and a.attnotnull and a.attname not in ('row_start','row_count') loop
      execute format('alter table %I alter column %I drop not null', t, c.attname);
    end loop;
  end loop;
end $$;

-- 1. The third of three creatives x 300 (production) and the last of a 2 500-product catalog.
select lives_ok($$select pg_temp.put('launch_segments',600,300)$$, 'a Launch segment starts at row 600');
select lives_ok($$select pg_temp.put('launch_segments',2200,300)$$, 'and at row 2 200');
select lives_ok($$select pg_temp.put('target_segments',600,300)$$, 'a publication target segment starts at row 600');
select lives_ok($$select pg_temp.put('target_segments',2200,300)$$, 'and at row 2 200');
select lives_ok($$select pg_temp.put('updater_segments',600,300)$$, 'an updater variant segment starts at row 600');
select lives_ok($$select pg_temp.put('updater_segments',2200,300)$$, 'and at row 2 200');

-- 2. The catalog's own limit still holds.
select throws_ok($$select pg_temp.put('launch_segments',2400,101)$$, '23514', null, 'a Launch segment ends by row 2 500');
select throws_ok($$select pg_temp.put('target_segments',2500,1)$$, '23514', null, 'a target segment starts before row 2 500');
select throws_ok($$select pg_temp.put('updater_segments',-1,1)$$, '23514', null, 'an updater segment starts at row 0 or later');

-- 3. The constraints themselves (not the copies above): row_start follows 2 500 products in all three tables.
select is(pg_get_constraintdef(c.oid), 'CHECK (((row_start >= 0) AND (row_start <= 2499)))', c.conname || ' allows rows 0..2 499')
from pg_constraint c join pg_class r on r.oid = c.conrelid join pg_namespace n on n.oid = r.relnamespace
where n.nspname = 'private' and c.conname in ('launch_catalog_video_segments_row_start_check', 'catalog_publication_target_segments_row_start_check',
  'catalog_updater_variant_segments_row_start_check')
order by c.conname;
select is((select count(*)::int from pg_constraint c join pg_class r on r.oid = c.conrelid join pg_namespace n on n.oid = r.relnamespace
  where n.nspname in ('public','private') and c.contype = 'c' and pg_get_constraintdef(c.oid) ~ 'row_start[^)]*<= 399'), 0,
  'no segment table still stops at row 399');

select * from finish();
rollback;
